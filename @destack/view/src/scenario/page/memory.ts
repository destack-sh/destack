import { type Environment, MemoryWebSocket, TaskGroup } from "@destack/environment";
import { MemoryNavigation } from "@destack/environment/browser";
import { ViewScreen } from "@destack/package/manifest";
import { AccessContext, Authorization, Caller, type Creation, principal } from "@destack/access";
import { account, claim, space, User, user } from "@destack/account/object";
import { SOURCE_LOCALE } from "@destack/locale";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import { LocalKeyring } from "@destack/identity";
import objectPackage from "@destack/object/package";
import {
    EphemeralStorage,
    implementPackage,
    ObjectPackage,
    ObjectStore,
    type PackageServer,
    RemoteStore,
} from "@destack/object/server";
import { PackageVersion } from "@destack/package";
import settingPackage from "@destack/setting/package";
import { WasmClient } from "@destack/db/browser";
import { BlobStore } from "@destack/db/database";
import { MemoryBlobStorage } from "@destack/resource";
import { SqliteDatabase } from "@destack/db/sqlite";
import { call, CallKey, CallStep, ObjectType, Package, Published } from "@destack/object";
import { ObjectConnection, ObjectRemote, ObjectStoreDescription } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Digest, type JsonValue, nth, present, type schema } from "@destack/schema";
import { type ObjectReference, ReplicaSet, Scope, Subject } from "@destack/sync";
import { DeviceRole } from "../../browser/request.ts";
import { CONTEXT_SCOPES, SCENARIO_ADDRESS, type ViewContext } from "../../declare/context.ts";
import type { View, ViewProperties } from "../../declare/view.ts";
import { ViewError } from "../../error/error.ts";
import { type Component, type JSX, createComponent } from "../../solid/component.ts";
import { Loading } from "../../solid/loading.ts";
import { createMemo, onCleanup } from "../../solid/reactive.ts";
import { useContext } from "solid-js";
import { useEnvironment, type ViewMount } from "../../page/context.ts";
import { useLocale } from "../../page/locale.ts";
import { ViewRoot } from "../../page/mount.ts";
import { ComponentDefaultsContext } from "../../declare/component.ts";
import { IconLibraryContext } from "../../declare/icon.ts";
import { type ActionRegistry, useActions } from "../../page/action.ts";
import type { ActionDeclaration } from "../../palette/declaration.ts";

/** The address of the memory space's packages, which never answer. */
const OFFLINE = { url: "https://memory.invalid", fetch: () => new Promise<Response>(() => {}) };

/** What a memory view renders. */
interface MemoryViewProperties {
    /** The view to render. */
    readonly view: View;
    /** The object types of the packages the view opens, which its scopes' homes serve. */
    readonly objects: readonly ObjectType[];
    /** The calls made in its scopes once they open, each the person's own local change. */
    readonly calls: readonly CallStep[];
    /** The actions its package declares, offered on the types it opens. */
    readonly actions: readonly ActionDeclaration[];
    /** Where the view opens, its root and its default state for what is left out. */
    readonly location: Partial<ViewProperties<schema.Object>>;
    /** Render a part of the view in its place, in the view's world, the whole view when absent. */
    readonly render?: () => JSX.Element;
}

/** Render a view in a memory space, after the calls its scenario makes. */
export function MemoryView(properties: MemoryViewProperties): JSX.Element {
    // open the view at its location in a history of its own, at its root with its defaults by default
    const { view } = properties;
    const location = view.properties.parse({ path: "/", state: {}, ...properties.location });
    const host = useEnvironment();
    const state = view.writeState(view.state.parse(location.state));
    const query = new URLSearchParams(state).toString();

    // open a static view at its path below the origin, as it reads its location, else below its name
    const path = view.render.mode === "static" ? location.path : `/${view.name}${location.path}`;
    const url = new URL(query === "" ? path : `${path}?${query}`, host.navigation.currentEntry.url);
    const environment = { ...host, navigation: new MemoryNavigation(url.href) };

    // open the memory space and load the view's component as the world's work, closing it on unmount
    const actions = useActions();
    const localization = useLocale();
    const components = useContext(ComponentDefaultsContext);
    const icons = useContext(IconLibraryContext);
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const opened = createMemo(() =>
        environment.scheduler.task(() =>
            MemorySpace.mount(properties, actions, environment, closing.signal),
        ),
    );

    return createComponent(Loading, {
        get children() {
            // mount the view as a page does, under its package's telemetry and the frame's locale
            const { component, mount } = opened();

            return createComponent(ViewRoot, {
                package: properties.view.package,
                environment,
                actions,
                localization,
                components,
                icons,
                mount,
                get children() {
                    return properties.render === undefined
                        ? createComponent(component, {})
                        : properties.render();
                },
            });
        },
    });
}

/** A space in memory: the homes of the scopes a view opens, and the person's replicas of them. */
export class MemorySpace {
    /** The space a view opens in. */
    static readonly space = "space-01996ab0-0000-7000-8000-00000000e001";
    /** The person's home. */
    static readonly #userHome = "space-01996ab0-0000-7000-8000-00000000e002";
    /** The universe's origin, the platform's own. */
    static readonly #universe = "https://destack.app";
    /** The image of the scenario page's build: the SHA-256 digest of no bytes. */
    static readonly #build = Digest.parse(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    /** The space's account. */
    static readonly #account = "account-01996ab0-0000-7000-8000-00000000e003";
    /** The person. */
    static readonly user = "user-01996ab0-0000-7000-8000-00000000e004";
    /** The person's name, after the fixtures' handle. */
    static readonly #name = "Example";
    /** The person's email, the fixtures' owner's. */
    static readonly #email = "example@example.test";
    /** The person's time zone, the fixtures' people's. */
    static readonly #timeZone = "Europe/Zurich";
    /** The installation serving the view. */
    static readonly installation = "installation-01996ab0-0000-7000-8000-00000000e005";
    /** The person's device, which keeps their settings for this device. */
    static readonly #device = "device-01996ab0-0000-7000-8000-00000000e006";

    /** The person, signed up in the universe's home. */
    readonly person: ViewContext["user"];
    /** The person's device, which every replica lives on and which keeps its local objects. */
    readonly device = principal.device.reference(Scope.universe.id, MemorySpace.#device);
    /** The object types of the packages the view opens. */
    readonly objects: readonly ObjectType[];
    /** The universe's home, which homes the person's scope and creates the others. */
    readonly universe: ObjectStore;
    /** The homes of the scopes the view opens, by scope. */
    readonly homes = new Map<string, ObjectStore>();
    /** The person's replicas, by scope. */
    readonly clients = new Map<string, DeviceReplica>();
    /** What the space opened, closed in reverse as it closes. */
    readonly #lifetime: AsyncDisposableStack;

    /** Create a memory space around the universe's home. */
    private constructor(
        person: ViewContext["user"],
        objects: readonly ObjectType[],
        universe: ObjectStore,
        lifetime: AsyncDisposableStack,
    ) {
        // set the person, the types and the universe's home
        this.person = person;
        this.objects = objects;
        this.universe = universe;
        this.#lifetime = lifetime;
    }

    /** Open a memory space with a person's packages and settings until a signal aborts. */
    static async open(
        person: ViewContext["user"],
        objects: readonly ObjectType[],
        environment: Environment,
        signal: AbortSignal,
    ): Promise<MemorySpace> {
        // close what the space opens in reverse once the signal aborts
        const lifetime = MemorySpace.#disposedOn(signal);

        // serve the settings, the claims and the people, then the view's other types the universe holds
        const always = [claim, user];
        const served = MemorySpace.#universal(objects).filter(
            (object) =>
                object.package.id !== settingPackage.id &&
                !always.some((other) => other.same(object)),
        );
        const memory = await MemorySpace.#memory(
            [settingPackage, ...MemorySpace.#packages([...always, ...served])],
            environment,
            lifetime,
        );
        const universe = await ObjectStore.memory(Scope.universe, {
            ...memory,
            directory: { claim },
            policies: [account, space],
            chain: async () => undefined,
            origin: { package: PackageVersion.of(objectPackage) },
            principal: Scope.universe,
            environment,
        });

        // create the person's scope as a person is born, opening it as a browser does on its device
        const created = new MemorySpace(person, objects, universe, lifetime);
        await created.#create(person, User.creation());
        await created.#signUp();
        const own = Object.values(DeviceRole.objects([], ["user"]));
        created.clients.set(person.id, await created.replica(universe, person.id, own));

        return created;
    }

    /** Open a memory space with a view's scopes after its scenario's calls, and load the view. */
    static async mount(
        properties: MemoryViewProperties,
        actions: ActionRegistry,
        environment: Environment,
        signal: AbortSignal,
    ): Promise<{ readonly component: Component; readonly mount: ViewMount }> {
        // place the person in the space, opening no objects until the calls made them
        const { view } = properties;
        const context: ViewContext = {
            installation: MemorySpace.installation,
            space: MemorySpace.space,
            account: MemorySpace.#account,
            address: SCENARIO_ADDRESS,
            home: MemorySpace.#userHome,
            view: view.name,
            objects: {},
            build: MemorySpace.#build,
            base: "",
            universe: MemorySpace.#universe,
            catalogs: [],
            user: principal.user.reference(Scope.universe.id, MemorySpace.user),
            device: MemorySpace.#device,
        };
        const memory = await MemorySpace.open(
            context.user,
            properties.objects,
            environment,
            signal,
        );

        // open each scope the context opens, and make the scenario's calls in them
        for (const name of CONTEXT_SCOPES) {
            const scope = context[name];
            if (scope !== undefined) {
                await memory.scope(scope, name === "account" ? account : space);
            }
        }
        const outputs = new Map<string, JsonValue[]>();
        for (const step of properties.calls) {
            await memory.call(step, outputs);
        }

        // find the objects the location's path opens, in the space's home
        const below = view.properties.parse({ path: "/", state: {}, ...properties.location }).path;
        const objects = await ViewScreen.objects(
            view.screens.map((screen) => screen.describe()),
            below,
            async (type, text) =>
                await present(memory.homes.get(MemorySpace.space), "the space's home").find(
                    type,
                    text,
                ),
        );
        if (objects === null) {
            throw ViewError.of(
                "SCREEN_NOT_FOUND",
                `screen of '${below}' in view '${view.name}' not found`,
            );
        }

        // offer the package's actions and those the view offers until it closes
        for (const declaration of properties.actions) {
            const action = view.action(declaration);
            if (action !== undefined) {
                signal.addEventListener("abort", actions.offer(action), { once: true });
            }
        }
        for (const action of view.offered()) {
            signal.addEventListener("abort", actions.offer(action), { once: true });
        }
        actions.attach(
            {
                open: async (scope, closing) => await memory.reach(scope, closing),
                clients: memory.clients,
                scope: MemorySpace.space,
                installation: MemorySpace.installation,
                person: context.user,
            },
            signal,
        );

        // mount the declared packages offline beside the scopes
        const packages = new Map(view.packages.map((handle) => [handle.id, OFFLINE]));
        const { FALLBACKS } = await import("../../page/fallback.tsx");
        const component = await view.load(FALLBACKS);

        return {
            component,
            mount: {
                describe: async () => await memory.describe(context.space),
                context: { ...context, objects },
                clients: () => memory.clients,
                signal,
                open: async (scope, closing) => await memory.reach(scope, closing),
                packages,
                origin: () => OFFLINE,
                connect: (path, scope) =>
                    ObjectConnection.open({
                        scope,
                        url: ObjectConnection.url(`${OFFLINE.url}${path}`),
                        websocket: (url) =>
                            new MemoryWebSocket(
                                url,
                                () => {},
                                () => {},
                            ),
                        environment,
                    }),
                host: null,
                attach: null,
            },
        };
    }

    /** Open a scope's home and the person's replica, none when the view opens no types in it. */
    async scope(scope: string, lives: ObjectType): Promise<DeviceReplica | undefined> {
        // open nothing for a scope whose type the view opens no types in
        const opened = this.objects.filter((object) => object.livesInType(lives));
        if (opened.length === 0) {
            return undefined;
        }

        // open its home and the person's replica of it
        const home = await this.#home(scope, lives, opened, this.#lifetime);
        const client = await this.replica(home, scope, opened);
        this.homes.set(scope, home);
        this.clients.set(scope, client);

        return client;
    }

    /** Open the person's replica of a scope the view reaches later. */
    async reach(scope: string, closing: AbortSignal): Promise<DeviceReplica> {
        // open the universe's types at its home, else a space's types at a new home
        const reached = MemorySpace.#disposedOn(closing);
        if (scope === Scope.universe.id) {
            const opened = [
                user,
                ...MemorySpace.#universal(this.objects).filter((object) => !object.same(user)),
            ];

            return await this.replica(this.universe, scope, opened, reached);
        }
        // open another space
        else {
            const opened = this.objects.filter((object) => object.livesInType(space));
            const home = await this.#home(scope, space, opened, reached);

            return await this.replica(home, scope, opened, reached);
        }
    }

    /** Make a scenario's call as the person, at the home of the scope with its type. */
    async call(step: CallStep, outputs: Map<string, JsonValue[]>): Promise<void> {
        // find the home of the scope holding the call's type
        const { type, method } = CallStep.target(step.call);
        const [scope, object] = present(
            [...this.homes.keys()].flatMap((key) => {
                const isHeld = this.clients
                    .get(key)
                    ?.$objects.value.some((each) => each.name === type);
                const found =
                    isHeld === true ? this.objects.find((each) => each.name === type) : undefined;

                return found === undefined ? [] : [[key, found] as const];
            })[0],
            `the scope holding '${type}'`,
        );
        const home = present(this.homes.get(scope), `the home of scope '${scope}'`);

        // call it there as the person, or as the store without one, binding its answer under the step's name
        const input = CallStep.input(step.input, outputs, () => this.person);
        const caller = step.as === undefined ? home.principal : this.person;
        const remote = home.asRemote(Caller.of(caller));
        const answer = await ObjectRemote.run(
            remote,
            object,
            method,
            input,
            scope,
            home.environment,
        );
        if (step.bind !== undefined) {
            outputs.set(step.bind, [
                ...(outputs.get(step.bind) ?? []),
                CallStep.output(object, answer),
            ]);
        }
    }

    /** Open the person's replica of a home's objects in memory. */
    async replica(
        home: ObjectStore,
        scope: string,
        objects: readonly ObjectType[],
        lifetime: AsyncDisposableStack = this.#lifetime,
    ): Promise<DeviceReplica> {
        // keep the replica's database in memory, closed once the replica closes
        const { environment } = home;
        const named = ObjectType.keyed(objects);
        const replicated = await WasmClient.memory(environment);
        const local = new SqliteDatabase(
            replicated,
            DeviceReplica.tables(named),
            "embedded",
            "writer",
            { environment, name: "replica" },
        );
        lifetime.defer(async () => replicated.close());

        // follow the home until the lifetime ends, then close it
        const client = await DeviceReplica.open({
            database: local,
            objects: named,
            scope,
            caller: this.person,
            device: this.device,
            environment,
            remote: home.asRemote(Caller.of(this.person)),
        });
        lifetime.defer(async () => client.$close());
        MemorySpace.#runUntilDisposed(lifetime, (running) => client.$run(running));

        return client;
    }

    /** Describe the types a scope's replica declared so far, as a browser does. */
    async describe(scope: string): Promise<ObjectStoreDescription> {
        const home = present(this.homes.get(scope), `the home of scope '${scope}'`);
        const client = present(this.clients.get(scope), `the replica of scope '${scope}'`);

        return await ObjectStoreDescription.read(
            home.asRemote(Caller.of(this.person)),
            client.$objects.value,
        );
    }

    /** Open the home of a scope born owned by the person, following the universe's home. */
    async #home(
        scope: string,
        lives: ObjectType,
        objects: readonly ObjectType[],
        lifetime: AsyncDisposableStack,
    ): Promise<ObjectStore> {
        // create the scope at the universe's home, owned by the person
        const { environment } = this.universe;
        const reference = lives.reference(Scope.universe.id, scope);
        await this.#create(reference, { owner: this.person });

        // receive the scope at its home, following its chain from the universe's home in process
        const memory = await MemorySpace.#memory(
            MemorySpace.#packages(objects),
            environment,
            lifetime,
        );
        const principalOf = Subject.parse(reference);
        const home = await ObjectStore.memory(reference, {
            ...memory,
            policies: [account, space],
            chain: async () => ({ kind: "home", parent: Scope.universe.id }),
            publisher: () => this.universe.source.publisher(principalOf),
            directory: {
                claim,
                home: RemoteStore.served(this.universe, principalOf, Scope.universe.id),
            },
            origin: { package: PackageVersion.of(objectPackage) },
            principal: principalOf,
            environment,
        });
        const signal = MemorySpace.#runUntilDisposed(lifetime, (running) => home.run(running));

        // wait until the universe's rows arrive, the person's ownership among them
        const head = await this.universe.database.log.position();
        await new ReplicaSet(home.database).wait(Scope.universe.id, head, signal);

        return home;
    }

    /** Create a scope at the universe's home as the universe's principal, with its first access. */
    async #create(reference: ObjectReference, creation: Creation): Promise<void> {
        // NOTE #Architecture: this seeds access rows as the universe directly, as no caller exists yet to call for them
        const { universe } = this;
        await universe.database.commit(async (transaction) => {
            const authorization = new Authorization(
                universe.authorizer,
                transaction,
                () =>
                    AccessContext.of(
                        Caller.of(universe.principal),
                        universe.environment.clock.now(),
                    ),
                universe.environment,
            );
            await authorization.create(reference, creation);
        });
    }

    /** Sign the person up at the universe's home, writing their row. */
    async #signUp(): Promise<void> {
        // write the person's row through the universe's log, as its replicas follow
        const person = {
            id: MemorySpace.user,
            name: MemorySpace.#name,
            email: MemorySpace.#email,
            timeZone: MemorySpace.#timeZone,
            locale: SOURCE_LOCALE,
        };
        const now = this.universe.environment.clock.now();
        await this.universe.database.commit(
            async (transaction) =>
                await User.signUp(transaction, person, MemorySpace.#userHome, now),
        );
    }

    /** Pick the types the universe holds: its own, any-scope ones, and those published to it. */
    static #universal(objects: readonly ObjectType[]): ObjectType[] {
        return objects.filter(
            (object) =>
                object.isGlobal ||
                object.scopes.length === 0 ||
                (Published.is(object) && Published.of(object).to === "universe"),
        );
    }

    /** Group object types into a handle per package declaring them, which a home serves. */
    static #packages(objects: readonly ObjectType[]): ObjectPackage[] {
        const byPackage = Map.groupBy(objects, (object) => object.package.id);

        return [...byPackage.values()].map((types) =>
            Package.of(nth(types, 0).package, { objects: types }),
        );
    }

    /** Open a home's servers, database and event log in memory, closed with its lifetime. */
    static async #memory(
        packages: readonly ObjectPackage[],
        environment: Environment,
        lifetime: AsyncDisposableStack,
    ): Promise<{
        readonly servers: readonly PackageServer[];
        readonly events: EventStore;
        readonly callKey: CallKey;
        readonly ephemeral?: EphemeralStorage;
    }> {
        // serve each package with its build, then migrate the database in memory with the scope types' rows
        const servers = await Promise.all(
            packages.map(async (each): Promise<PackageServer> => ({
                kind: "builtin",
                implementation: implementPackage(each, {}),
                build: await ObjectPackage.build(each, environment.crypto),
            })),
        );
        const declared = ObjectStore.declare(packages, [account.table, space.table]);
        const stored = await WasmClient.memory(environment);
        const database = new SqliteDatabase(stored, declared, "embedded", "writer", {
            environment,
            name: "memory",
        });
        await database.migrate(declared.tables);
        lifetime.defer(async () => stored.close());

        // log its calls and events in memory once per kind, sealing personal values under a new keyring
        const storage = new MemoryBlobStorage(environment.crypto);
        const blobs = new BlobStore({ storage, database, environment });
        const keyring = await LocalKeyring.read(LocalKeyring.generate(environment), environment);
        const kinds = packages
            .flatMap((each) => Object.values(each.objects))
            .filter((type) => type.storage === "events")
            .map((type) => type.eventKind());
        const events = new EventStore({
            blobs,
            kinds: [
                ...new Map([call.eventKind(), ...kinds].map((kind) => [kind.key, kind])).values(),
            ],
            personal: new DatabasePersonalKeyring(database, keyring, environment),
            environment,
        });

        // keep the ephemeral types' rows in a database of their own, as a host does
        const objects = packages.flatMap((each) => Object.values(each.objects));
        const ephemeral = await EphemeralStorage.open(objects, database.tracker, async (tables) => {
            const client = await WasmClient.memory(environment);

            return new SqliteDatabase(client, tables, "embedded", "writer", {
                environment,
                name: "ephemeral",
            });
        });
        if (ephemeral !== undefined) {
            lifetime.use(ephemeral);
        }

        return {
            servers,
            events,
            callKey: (crypto) => CallKey.of(keyring, crypto),
            ...(ephemeral === undefined ? {} : { ephemeral }),
        };
    }

    /** Collect what opens until a signal aborts, disposing it in reverse once it does. */
    static #disposedOn(signal: AbortSignal): AsyncDisposableStack {
        // dispose the latest opened first, reporting a failed disposal
        const lifetime = new AsyncDisposableStack();
        signal.addEventListener("abort", () => void lifetime.disposeAsync().catch(reportError), {
            once: true,
        });

        return lifetime;
    }

    /** Run work until a lifetime disposes it, and answer the work's signal. */
    static #runUntilDisposed(
        lifetime: AsyncDisposableStack,
        run: (signal: AbortSignal) => Promise<void>,
    ): AbortSignal {
        // stop the work first as the lifetime ends, before what it uses closes, its failure reported by then
        const tasks = TaskGroup.detached();
        tasks.run(run);
        lifetime.defer(() => tasks.close().catch(() => undefined));

        return tasks.signal;
    }
}
