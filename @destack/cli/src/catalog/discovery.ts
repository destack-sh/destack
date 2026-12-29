import { TERMINAL_SOURCE } from "../terminal/terminal.ts";
import { Account, PlacementEndpoint } from "@destack/account/object";
import {
    CallError,
    type PackageImplementationDescription,
    ObjectType,
    ObjectTypePool,
    type Package,
    PackageMount,
    Casing,
    ObjectTypeEntry,
    StoreDescription,
    ObjectDescription,
    RelationGraph,
} from "@destack/object";
import { graph, type PackageId } from "@destack/package";
import {
    DiscoveryStore,
    ObjectStoreDescription,
    type ObjectStoreReader,
    ObjectConnection,
} from "@destack/object/client";
import { type Environment, FileSystemError, Once, TaskGroup } from "@destack/environment";
import { Identifier, Digest, nth, present, schema, Uuid } from "@destack/schema";
import { type ObjectTypeReference, Scope, type Subject } from "@destack/sync";
import { principal } from "@destack/access";
import type { DeviceClient } from "@destack/object/device";
import { Setting, SETTING_KIND } from "@destack/setting";
import { VIEW_KIND } from "@destack/view/declare";

import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
import type { DiscoveryType } from "./type.ts";
import type { Command } from "../command/command.ts";

/** The separator of a qualified noun: the installation's name, then the noun. */
const QUALIFIER = ":";

/** Load the built-in packages' object types and kernel types needed for a store. */
async function builtInTypes(store: DiscoveryStore): Promise<readonly ObjectType[]> {
    // load only the built-in packages that live in this store
    if (store === "universe") {
        const { default: accountPackage } = await import("@destack/account/package");
        const packages: readonly Package[] = [accountPackage];

        return packages
            .flatMap((handle) => Object.values(handle.objects))
            .filter((type): type is ObjectType => type instanceof ObjectType);
    } else if (store === "device" || store === "machine") {
        const [
            { default: machinePackage },
            { default: updatePackage },
            { default: objectPackage },
        ] = await Promise.all([
            import("@destack/machine/package"),
            import("@destack/update/package"),
            import("@destack/object/package"),
        ]);
        const packages: readonly Package[] = [machinePackage, updatePackage, objectPackage];

        return packages
            .flatMap((handle) => Object.values(handle.objects))
            .filter((type): type is ObjectType => type instanceof ObjectType);
    } else if (store === "registry") {
        const [{ default: objectPackage }, { default: registryPackage }] = await Promise.all([
            import("@destack/object/package"),
            import("@destack/registry/package"),
        ]);
        const packages: readonly Package[] = [objectPackage, registryPackage];

        return packages
            .flatMap((handle) => Object.values(handle.objects))
            .filter((type): type is ObjectType => type instanceof ObjectType);
    }

    // space stores include kernel types and space platform packages
    const [
        { default: settingPackage },
        { default: installationPackage },
        { default: objectPackage },
        { KERNEL_TYPES },
    ] = await Promise.all([
        import("@destack/setting/package"),
        import("@destack/installation/package"),
        import("@destack/object/package"),
        import("@destack/installation/stack"),
    ]);
    const packages: readonly Package[] = [settingPackage, installationPackage, objectPackage];

    return [...packages.flatMap((handle) => Object.values(handle.objects)), ...KERNEL_TYPES].filter(
        (type): type is ObjectType => type instanceof ObjectType,
    );
}

/** Read the package identifier each store describes itself at. */
async function describingPackage(store: DiscoveryStore): Promise<PackageId> {
    if (store === "device" || store === "machine") {
        return (await import("@destack/machine/package")).default.id;
    } else if (store === "universe") {
        return (await import("@destack/account/package")).default.id;
    } else if (store === "registry") {
        return (await import("@destack/registry/package")).default.id;
    } else {
        return (await import("@destack/installation/package")).default.id;
    }
}

/** The directory of the discovery's cache below the device's home. */
const CACHE_DIRECTORY = "discovery";

/** The levels each store keeps objects at, the one it reads first for a type of any scope. */
const OWN_LEVELS = {
    device: ["device"],
    machine: ["machine"],
    universe: ["user", "account", Scope.universe.id],
    registry: ["space"],
    space: ["space"],
} as const satisfies Readonly<Record<DiscoveryStore, readonly string[]>>;

/** A store's description as a discovery read it. */
interface DiscoveryRow {
    /** The store. */
    readonly store: DiscoveryStore;
    /** The store's description. */
    readonly description: StoreDescription;
}

/** An object type the discovery lists: its entry, the package serving it and the store. */
export class DiscoveryEntry {
    /** The package listing the type, as its store lists it. */
    readonly package: PackageImplementationDescription;
    /** The store running the installation. */
    readonly store: DiscoveryStore;
    /** The type's entry. */
    readonly entry: ObjectTypeEntry;
    /** The store's description, opened lazily when declaring a type or opening a noun. */
    readonly #description: () => Promise<ObjectStoreDescription>;

    /** Keep a type's entry, its store, and its store description loader. */
    constructor(
        implementation: PackageImplementationDescription,
        store: DiscoveryStore,
        entry: ObjectTypeEntry,
        description: () => Promise<ObjectStoreDescription>,
    ) {
        // keep the entry, where it is listed, and the description declaring its type
        this.package = implementation;
        this.store = store;
        this.entry = entry;
        this.#description = description;
    }

    /** Read the singular word. */
    get name(): string {
        return Casing.kebab(this.entry.type);
    }

    /** Read the plural word, which lists. */
    get plural(): string {
        return Casing.kebab(this.entry.plural);
    }

    /** Read the qualifier: the installation's name, else its package's name without the scope. */
    get qualifier(): string {
        const name = this.package.installation?.name;
        const { packageName } = this.entry;

        return name ?? packageName.slice(packageName.lastIndexOf("/") + 1);
    }

    /** Report whether the noun is of a type. */
    isOf({ packageId, type }: ObjectTypeReference): boolean {
        return this.entry.packageId === packageId && this.entry.type === type;
    }

    /** Read the noun's qualified plural. */
    get word(): string {
        return this.qualify(this.plural);
    }

    /** List the words of the noun: its plural and its singular. */
    get forms(): readonly string[] {
        return [this.plural, this.name];
    }

    /** Report whether a word is the noun's plural, which lists. */
    lists(word: string): boolean {
        return word === this.plural || word === this.qualify(this.plural);
    }

    /** Qualify a word of the noun by its qualifier. */
    qualify(word: string): string {
        return `${this.qualifier}${QUALIFIER}${word}`;
    }

    /** Whether the store keeps the objects at a level of its own, or they live in any scope. */
    get isOwn(): boolean {
        const own: readonly string[] = OWN_LEVELS[this.store];
        const { levels } = this.entry;

        return levels.length === 0 || levels.some((level) => own.includes(level));
    }

    /** Whether the package is an app people open, one with a view. */
    get isApp(): boolean {
        const { kindPackageId, kind } = VIEW_KIND.identity;

        return (this.package.kinds ?? []).some(
            (entry) => entry.kindPackageId === kindPackageId && entry.kind === kind,
        );
    }

    /** Open the noun a word refers to, as its store describes it now. */
    async open(context: CommandContext, word: string = this.word): Promise<DiscoveryType> {
        // find the word's noun again once its store changed, reusing this entry's connection
        const discovery = await context.discovery();
        const current = await discovery.current(this, word, context);

        // declare the type and read its actions, loading the commands' module on first use
        const description = await current.#description();
        const type = await description.type(current.entry);
        const declared = await description.actions(type);
        const presets = [...type.presets.keys()].map((name) => type.setter(name));
        const actions = [...declared, ...presets];
        const opened = await context.module(() => import("./type.ts"));

        // defer relating the type's neighborhood until a command reads relations or rollups
        // NOTE #Incomplete: a value rollup over a type outside the descriptions fails
        const relations = () => new RelationGraph(description.near(type));

        return new opened.DiscoveryType(current, type, actions, relations);
    }

    /** Declare a type the store serves, as its description reads it. */
    async type(reference: ObjectTypeReference): Promise<ObjectType> {
        return await (await this.#description()).type(reference);
    }

    /** Open a client of the type's objects, at the store of an object's scope when given. */
    async client(context: CommandContext, scope?: string): Promise<ObjectConnection> {
        return DiscoveryEntry.connect(
            context,
            this.store,
            this.package,
            await this.#locate(context, scope),
        );
    }

    /** Replicate objects of the type's store until the command ends. */
    async replica<const Objects extends Readonly<Record<string, ObjectType>>>(
        context: CommandContext,
        objects: Objects,
        remote: ObjectConnection,
    ): Promise<DeviceClient<Objects>> {
        // read the device
        const device = await context.device();

        // read the device's caller
        let caller: Subject;
        if (this.store === "device") {
            caller = principal.device.reference(Scope.universe.id, device.id);
        }
        // read the machine's caller
        else if (this.store === "machine") {
            const { machine } = await device.loopback.read();
            caller = principal.machine.reference(Scope.universe.id, machine);
        }
        // read the person's caller
        else {
            caller = (await context.session()).credential.subject;
        }

        // follow the objects until the command ends
        const stack = new AsyncDisposableStack();
        context.defer(() => stack.disposeAsync());

        return await device.replica(objects, remote, caller, stack);
    }

    /** Read the level the type's objects live in at its store, refusing several. */
    get level(): string {
        // take the store's own level among the type's, else the type's one level
        const { levels } = this.entry;
        const own = OWN_LEVELS[this.store];
        const owned = own.find((candidate) => levels.includes(candidate));
        const [level = nth(own, 0), ...others] = owned === undefined ? levels : [owned];
        if (others.length > 0 && level !== Scope.universe.id) {
            throw CliError.of(
                "USAGE_INVALID",
                `noun '${this.plural}' is invalid: lives in '${levels.join("', '")}' scopes, which the terminal does not resolve`,
            );
        }

        return level;
    }

    /** Locate the scope of an owner's objects: its home for space objects, else the owner. */
    home(owner: string): string {
        return this.level === "space" ? Account.home(owner) : owner;
    }

    /** Locate the store of the type's objects, at an object's scope when given. */
    async #locate(context: CommandContext, scope?: string): Promise<string> {
        // read the universe
        const { level } = this;
        if (level === Scope.universe.id) {
            return Scope.universe.id;
        }
        // read the object's home space, else the home of the registry's account
        else if (level === "space" && this.store === "registry") {
            return scope ?? Account.home(await context.account());
        }
        // read the object's space, else the space the command line acts in
        else if (level === "space") {
            return scope ?? (await context.locate()).placement.space;
        }
        // read the object's account, else the account the space belongs to
        else if (level === "account") {
            return scope ?? (await context.account());
        }
        // read the object's person, else the person signed in
        else if (level === "user") {
            return scope ?? (await context.session()).credential.userId;
        }
        // read this computer's device
        else if (level === "device") {
            return (await context.device()).id;
        }
        // read this machine
        else if (level === "machine") {
            const { machine } = await (await context.device()).loopback.read();

            return machine;
        }
        // refuse other scopes
        else {
            throw CliError.of(
                "USAGE_INVALID",
                `noun '${this.plural}' is invalid: lives in '${level}' scopes, which the terminal does not resolve`,
            );
        }
    }

    /** Connect to a package implementation's store, closed once the command line ran. */
    static async connect(
        context: CommandContext,
        store: DiscoveryStore,
        implementation: Pick<PackageImplementationDescription, "packageId" | "installation">,
        scope?: string,
    ): Promise<ObjectConnection> {
        // resolve the effective scope before keying so describe and call share one WebSocket
        const { packageId } = implementation;
        const name = implementation.installation?.name;
        const device = await context.device();
        const path = PackageMount.path(packageId);
        if (store === "device") {
            const key = `${store}:${packageId}:${name ?? ""}:${scope ?? ""}`;

            return await context.cache.connection(key, context.consent(), async () =>
                device.loopback.connection(path, scope),
            );
        } else if (store === "machine") {
            const { machine } = await device.loopback.read();
            const key = `${store}:${packageId}:${name ?? ""}:${scope ?? machine}`;

            return await context.cache.connection(key, context.consent(), async () =>
                device.loopback.connection(path, scope, machine),
            );
        }

        // connect to the universe, registry or space with the resolved scope as key,
        //  and to the universe for what a space's object has outside it, such as a role on the space
        const handle = { id: packageId };
        const isOutside =
            store === "space" &&
            scope !== undefined &&
            !schema.identifier("space").safeParse(scope).success;
        if (store === "universe" || isOutside) {
            const resolved = scope ?? Scope.universe.id;
            const key = `${store}:${packageId}:${name ?? ""}:${resolved}`;

            return await context.cache.connection(key, context.consent(), async (consent) => {
                const session = await context.session();

                return session.connection(handle, resolved, async () => "universe", consent);
            });
        } else if (store === "registry") {
            const home = schema
                .identifier("space")
                .parse(scope ?? Account.home(await context.account()));
            const key = `${store}:${packageId}:${name ?? ""}:${home}`;

            return await context.cache.connection(key, context.consent(), async (consent) => {
                const session = await context.session();

                return session.connection(
                    handle,
                    home,
                    async () => PlacementEndpoint.host(await context.place(home)),
                    consent,
                );
            });
        }

        // connect to a named installation of the space at its origin, else to the space's own package
        const space = schema.identifier("space").parse(scope ?? (await context.requireSpace()));
        const key = `${store}:${packageId}:${name ?? ""}:${space}`;

        return await context.cache.connection(key, context.consent(), async (consent) => {
            // open the space connection with the person's session
            const session = await context.session();
            const host = async () => PlacementEndpoint.host(await context.place(space), name);

            return session.connection(handle, space, host, consent);
        });
    }
}

/** The source of a discovery's descriptions: the stores, or the last listing. */
type DiscoverySource = "store" | "listing";

/**
 * The nouns and settings the stores of this machine, the universe and the space describe.
 *
 * Words resolve against the last listing.
 * Opening a noun checks its store again.
 * Other stores show changes on an unknown word, on settings, or when a command opens their noun.
 * Root help and completion list the nouns the stores describe now.
 * Until then, a new noun in another store does not make a word ambiguous.
 */
export class Discovery {
    /** The listed types: the machine's, the universe's, then the space's. */
    readonly entries: readonly DiscoveryEntry[];
    /** Each store's description. */
    readonly descriptions: ReadonlyMap<DiscoveryStore, StoreDescription>;
    /** Lazy store description readers, opened only when declaring types or reading settings. */
    readonly #readers: ReadonlyMap<DiscoveryStore, () => Promise<ObjectStoreDescription>>;
    /** Whether each store's listed description is current. */
    readonly #current = new Map<DiscoveryStore, Promise<boolean>>();
    /** Where the descriptions come from. */
    readonly source: DiscoverySource;

    /** Set the entries, the descriptions and their source. */
    constructor(
        entries: readonly DiscoveryEntry[],
        descriptions: ReadonlyMap<DiscoveryStore, StoreDescription>,
        readers: ReadonlyMap<DiscoveryStore, () => Promise<ObjectStoreDescription>>,
        source: DiscoverySource,
    ) {
        // keep the entries, descriptions, lazy readers and source
        this.entries = entries;
        this.descriptions = descriptions;
        this.#readers = readers;
        this.source = source;
    }

    /** Read the stores as the last command listed them, else describe them. */
    static async read(context: CommandContext): Promise<Discovery> {
        // describe the stores once any lacks a listed description
        const keys = await Discovery.#keys(context);
        const listed = await Discovery.#listed(context, keys);
        if (listed.length < keys.size) {
            return await Discovery.describe(context);
        }

        // read types and builds through the cache
        const cache = new DiscoveryCache(await context.home(), context.environment);

        return Discovery.#of(context, cache, listed, "listing");
    }

    /** Describe the device's store, the person's once signed in, and the space's in one. */
    static async describe(context: CommandContext): Promise<Discovery> {
        // describe the stores at once, with each listed digest
        const keys = await Discovery.#keys(context);
        const listed = new Map(
            (await Discovery.#listed(context, keys)).map(({ store, description }) => [
                store,
                description,
            ]),
        );
        const stores = [...keys.keys()];
        const rows = new Map<DiscoveryStore, DiscoveryRow>();
        const describing = new TaskGroup();
        for (const store of stores) {
            describing.run(async () => {
                // describe each store
                const known = listed.get(store) ?? null;
                const description = await Discovery.#describe(context, store, known);
                rows.set(store, { store, description });
            });
        }

        // end every store's describe before a failure closes the command
        await describing.join();
        const described = stores.map((store) => present(rows.get(store), `the row of ${store}`));

        // list the changed descriptions for the next command
        const local = await (await context.device()).local();
        const changed = described.filter(
            ({ store, description }) =>
                !listed.has(store) || listed.get(store)?.digest !== description?.digest,
        );
        await Promise.all(
            changed.map(({ store, description }) =>
                local.discovery.set({ store, key: present(keys.get(store), store), description }),
            ),
        );

        // remove the cached answers no listed description refers to
        const cache = new DiscoveryCache(await context.home(), context.environment);
        await cache.prune(await local.discovery.findMany({}));

        return Discovery.#of(context, cache, described, "store");
    }

    /** Find the key of each store the command line reads: the device, the person or the space. */
    static async #keys(context: CommandContext): Promise<ReadonlyMap<DiscoveryStore, string>> {
        // read the device, the person, and the given or switched space
        const device = await context.device();
        const person = await context.me();
        const space =
            person === undefined ? undefined : (context.spaceOption ?? (await context.space()));

        // key the device's stores by the device, the person's by the person, and the space by itself
        const keys = new Map<DiscoveryStore, string>([["device", device.id]]);
        if (person !== undefined) {
            keys.set("machine", device.id).set("universe", person).set("registry", person);
        }
        if (space !== undefined) {
            keys.set("space", space);
        }

        return keys;
    }

    /** Read the listed descriptions of the stores by their keys. */
    static async #listed(
        context: CommandContext,
        keys: ReadonlyMap<DiscoveryStore, string>,
    ): Promise<DiscoveryRow[]> {
        const device = await context.device();
        const rows = await device.discoveries([...keys.values()]);

        return rows.filter(({ store, key }) => keys.get(store) === key);
    }

    /** Build a discovery of the stores' descriptions. */
    static #of(
        context: CommandContext,
        cache: DiscoveryCache,
        described: readonly DiscoveryRow[],
        source: DiscoverySource,
    ): Discovery {
        // defer loading built-in packages and ObjectStoreDescription until a type or setting is read
        const descriptions = new Map<DiscoveryStore, StoreDescription>();
        const readers = new Map<DiscoveryStore, () => Promise<ObjectStoreDescription>>();
        for (const { store, description } of described) {
            descriptions.set(store, description);
            const opened = new Once<ObjectStoreDescription>();
            readers.set(store, () =>
                opened.get(() =>
                    context.cache.description(store, description.digest, async () => {
                        const known = await builtInTypes(store);

                        return new ObjectStoreDescription(
                            description,
                            ObjectTypePool.of(known),
                            cache.store(description, () => Discovery.#connect(context, store)),
                        );
                    }),
                ),
            );
        }

        // list an entry of each type of each store
        const entries = described.flatMap(({ store, description }) => {
            const reader = present(readers.get(store), `the reader of ${store}`);

            return description.packages.flatMap((implementation) =>
                implementation.types.map(
                    (entry) => new DiscoveryEntry(implementation, store, entry, reader),
                ),
            );
        });

        // take each type at its innermost store
        const owned = entries.filter((noun) => noun.isOwn);
        const innermost = owned.filter((noun) => {
            const same = owned.filter(
                (other) =>
                    other.entry.packageId === noun.entry.packageId &&
                    other.entry.type === noun.entry.type,
            );

            return same.every(
                (other) =>
                    DiscoveryStore.options.indexOf(other.store) <=
                    DiscoveryStore.options.indexOf(noun.store),
            );
        });

        return new Discovery(innermost, descriptions, readers, source);
    }

    /** List the settings the stores' installations declare. */
    async settings(): Promise<Setting[]> {
        const descriptions = await Promise.all([...this.#readers.values()].map((read) => read()));
        const declared = await Promise.all(
            descriptions.flatMap((description) =>
                description.packages.map((implementation) =>
                    description.declarations(implementation, SETTING_KIND),
                ),
            ),
        );

        return declared.flat().map((each) => Setting.of(each.description));
    }

    /** Find the noun a word refers to in the stores' current descriptions. */
    async current(
        entry: DiscoveryEntry,
        word: string,
        context: CommandContext,
    ): Promise<DiscoveryEntry> {
        // take the listed noun while its store is current, reading its description meanwhile
        const read = this.entries.includes(entry) ? this.#readers.get(entry.store) : undefined;
        if (read !== undefined) {
            const isCurrent = this.source === "store" || this.#isCurrent(context, entry);
            const [isListed] = await Promise.all([isCurrent, read()]);
            if (isListed) {
                return entry;
            }
        }

        // describe the stores and find the word's noun again
        const found = (await context.discover()).find(word);
        if (found === undefined) {
            throw CliError.of(
                "NOUN_NOT_FOUND",
                `noun '${word}' not found: its store no longer lists it`,
            );
        }

        return found;
    }

    /** Ask a store once whether its listed description is current, reusing the entry's socket. */
    #isCurrent(context: CommandContext, entry: DiscoveryEntry): Promise<boolean> {
        // reuse the store's check across nouns of the same store
        const { store } = entry;
        const asked =
            this.#current.get(store) ??
            (async () => {
                // send the listed digest over the entry's own store connection when possible
                const listed = present(this.descriptions.get(store), `the listed ${store} store`);
                let connection: ObjectConnection;
                try {
                    connection = await entry.client(context);
                } catch (error) {
                    if (CallError.of(error)?.code === "NOT_FOUND") {
                        return false;
                    }
                    throw error;
                }
                const answer = await connection.store.describe({ digest: listed.digest });

                return answer.kind === "current";
            })();
        this.#current.set(store, asked);

        return asked;
    }

    /** Describe a store, or confirm its listed description. */
    static async #describe(
        context: CommandContext,
        store: DiscoveryStore,
        listed: StoreDescription | null,
    ): Promise<StoreDescription> {
        // send the listed digest
        const connection = await Discovery.#connect(context, store);
        const answer = await connection.store.describe(
            listed === null ? {} : { digest: listed.digest },
        );

        return answer.kind === "changed" ? answer.description : present(listed, "the listed store");
    }

    /** Connect to the package a store describes itself at. */
    static async #connect(
        context: CommandContext,
        store: DiscoveryStore,
    ): Promise<ObjectConnection> {
        return await DiscoveryEntry.connect(context, store, {
            packageId: await describingPackage(store),
            installation: null,
        });
    }

    /** Build the command of a word naming a noun: its plural lists, its singular gets and calls. */
    command(word: string): Command | undefined {
        // find the noun, refusing a word several nouns claim
        const entry = this.find(word);

        // leave a word no noun claims to the other commands
        if (entry === undefined) {
            return undefined;
        }
        const words = entry.plural.replaceAll("-", " ");

        // list a noun's objects by its plural, an app's main one for its app
        if (entry.lists(word)) {
            const app = entry.package.installation?.name;
            const isMain = app !== undefined && this.main(app) === entry;

            const { description } = entry.package;
            const contents = description === undefined ? "" : TERMINAL_SOURCE.render(description);

            return {
                description: `List ${words}`,
                ...(isMain ? { app: { name: app, description: contents } } : {}),
                load: async (context) => (await entry.open(context, word)).list(),
            };
        }
        // get, create and call a noun's objects by its singular
        else {
            return {
                description: `Show or change ${words}`,
                load: async (context) => (await entry.open(context, word)).command(),
            };
        }
    }

    /** Find the noun of a word, plural or singular and qualified or alone. */
    find(word: string): DiscoveryEntry | undefined {
        // refuse a word several nouns claim, listing their qualified words in order
        const claimants = this.claimants(word);
        const [only, ...others] = claimants;
        if (others.length > 0) {
            const qualified = claimants
                .map((noun) => noun.qualify(noun.lists(word) ? noun.plural : noun.name))
                .toSorted();
            throw CliError.of(
                "USAGE_INVALID",
                `noun '${word}' is invalid: ambiguous, so use one of '${qualified.join(", ")}'`,
            );
        }

        return only;
    }

    /** List the nouns a word refers to. */
    claimants(word: string): DiscoveryEntry[] {
        // take the one noun of a qualified word
        const qualified = this.entries.find((noun) =>
            noun.forms.some((form) => word === noun.qualify(form)),
        );
        if (qualified !== undefined) {
            return [qualified];
        }

        return this.entries.filter((noun) => noun.forms.includes(word));
    }

    /** Find the main noun of an app: the one with the app's name, else its first people see. */
    main(app: string): DiscoveryEntry | undefined {
        const own = this.entries.filter(
            (noun) =>
                noun.package.installation?.name === app && noun.isApp && noun.entry.isPresentable,
        );

        return own.find((noun) => noun.forms.includes(app)) ?? own[0];
    }

    /** Find the noun of an object type. */
    noun({ packageId, type: name }: ObjectTypeReference): DiscoveryEntry | undefined {
        return this.entries.find((noun) => noun.isOf({ packageId, type: name }));
    }

    /** Find a type's noun at the store of a scope, starting from the noun a command is on. */
    at(scope: string, type: ObjectTypeReference, from: DiscoveryEntry): DiscoveryEntry {
        // read the level of the scope, which each store has its own of
        const level =
            scope === Scope.universe.id
                ? scope
                : Identifier.prefix(schema.anyIdentifier().parse(scope));
        const isAt = ({ store }: DiscoveryEntry) =>
            OWN_LEVELS[store].some((own: string) => own === level);

        // take the command's own store, else the store listing the type at that level
        const found = [from, ...this.entries.filter((noun) => noun.isOf(type))].find(isAt);

        return present(found, `the store of '${type.type}' in '${scope}'`);
    }

    /** Find the noun of an object by its identifier's prefix, the longest prefix first. */
    owner(id: string): DiscoveryEntry | undefined {
        const matching = this.entries.filter((noun) => id.startsWith(`${noun.entry.identity}-`));

        return matching.toSorted(
            (left, right) => right.entry.identity.length - left.entry.identity.length,
        )[0];
    }

    /** Find the noun of an identity, such as machine: the type of that name among several. */
    identity(identity: string): DiscoveryEntry | undefined {
        // take the nouns of the identity, and the type it refers to among several
        const identified = this.entries.filter((noun) => noun.entry.identity === identity);
        const owners = identified.filter((noun) => noun.entry.type === identity);
        const matching = identified.length > 1 && owners.length > 0 ? owners : identified;

        // refuse several types claiming it
        const [only, ...others] = matching;
        if (others.length > 0) {
            const words = matching.map((noun) => noun.qualify(noun.plural));
            throw CliError.of(
                "USAGE_INVALID",
                `'${identity}' is invalid: several nouns list it as '${words.join(", ")}'`,
            );
        }

        return only;
    }

    /** Write a form of a noun, qualified where another noun takes it. */
    word(noun: DiscoveryEntry, form: string): string {
        return this.claimants(form).length === 1 ? form : noun.qualify(form);
    }

    /** List the word listing each noun, qualified where a noun or a command takes its word. */
    plurals(commands: readonly string[]): string[] {
        return this.entries.map((noun) => {
            const isShadowed = noun.forms.some((form) => commands.includes(form));

            return isShadowed ? noun.qualify(noun.plural) : this.word(noun, noun.plural);
        });
    }
}

/** The cached answers of stores, as files below the device's home. */
class DiscoveryCache {
    /** The directory of the cache's files. */
    readonly directory: string;
    /** The file system of the cache. */
    readonly #environment: Environment<"files">;

    /** Place the cache below a device's home. */
    constructor(home: string, environment: Environment<"files">) {
        this.directory = environment.files.join(home, CACHE_DIRECTORY);
        this.#environment = environment;
    }

    /** Remove the files that no listed description refers to. */
    async prune(listed: readonly DiscoveryRow[]): Promise<void> {
        // collect the digests of the descriptions and their builds
        const referenced = new Set<string>(
            listed.flatMap(({ description }) => [
                description.digest,
                ...description.packages.map((implementation) => implementation.build),
            ]),
        );

        // remove the others
        const { files } = this.#environment;
        const entries = await files.readDirectory(this.directory).catch(FileSystemError.absent);
        const unused = (entries ?? []).filter(
            (entry) => !referenced.has(nth(entry.name.split("."), 0)),
        );
        await Promise.all(
            unused.map((entry) =>
                files.remove(files.join(this.directory, entry.name), { force: true }),
            ),
        );
    }

    /** Read a store's types and builds from the cache, else from the store. */
    store(
        described: Pick<StoreDescription, "digest">,
        connect: () => Promise<ObjectConnection>,
    ): ObjectStoreReader {
        // connect once, on the first miss
        let connected: Promise<ObjectConnection> | undefined;
        const remote = () => (connected ??= connect());

        // file types under the store's digest, and builds under the build's digest
        return {
            types: async (types, signal) => {
                // file the answer under the store's and the asked types' digests
                const digest = await Digest.json(types ?? null, this.#environment.crypto);
                const file = `${described.digest}.${digest}.json`;

                return await this.#read(file, schema.array(ObjectDescription), async () => {
                    // read them at the described store, like its description
                    const store = (await remote()).store;
                    const options = signal === undefined ? {} : { signal };
                    const input = types === undefined ? {} : { types: [...types] };
                    const { objects } = await store.types(input, options);

                    return objects.map((object) => ObjectDescription.parse(object));
                });
            },
            declarations: async (build, kind, signal) => {
                const file = `${build}.${kind.kindPackageId}.${kind.kind}.json`;

                return await this.#read(file, schema.array(graph.Declaration), async () => {
                    // read them at the described store, like its description
                    const store = (await remote()).store;
                    const options = signal === undefined ? {} : { signal };

                    return (await store.declarations({ build, ...kind }, options)).declarations;
                });
            },
        };
    }

    /** Read a file of the cache, else fetch and write it. */
    async #read<Value>(
        file: string,
        shape: schema.Schema<Value>,
        answer: () => Promise<Value>,
    ): Promise<Value> {
        // read the file
        const { files } = this.#environment;
        const text = await files
            .readTextFile(files.join(this.directory, file))
            .catch(FileSystemError.absent);
        if (text !== undefined) {
            return shape.parse(JSON.parse(text));
        }

        // fetch it, and write it for the next command
        const answered = await answer();
        await this.#write(file, answered);

        return answered;
    }

    /** Write a file through a temporary file and a rename. */
    async #write(file: string, value: unknown): Promise<void> {
        // pick a temporary path beside the file
        const { files, random } = this.#environment;
        const path = files.join(this.directory, file);
        const written = `${path}.${Uuid.v4(random)}`;

        // write the temporary file, then rename it over the file
        await files.mkdir(this.directory, { recursive: true });
        await files.writeTextFile(written, JSON.stringify(value));
        await files.rename(written, path);
    }
}
