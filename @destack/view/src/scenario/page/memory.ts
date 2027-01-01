import { Failure } from "@destack/error";
import { Reference } from "@destack/scenario";
import { type Environment, TaskGroup } from "@destack/environment";
import { MemoryMachine } from "./machine.ts";
import { MemoryPort } from "./port.ts";
import {
    type BrowserEnvironment,
    MemoryNavigation,
    MemoryStorageArea,
} from "@destack/environment/browser";
import { BuildReader } from "@destack/package/manifest";
import { InstallationOrigin, UniverseOrigin } from "@destack/account/address";
import { AccessContext, Caller, principal } from "@destack/access";
import {
    Account,
    account,
    accreditation,
    claim,
    HOME_INSTALLATION,
    organization,
    Region,
    type RegionDefinition,
    Space,
    space,
    user,
} from "@destack/account/object";
import { type Localization, type LocaleTag } from "@destack/locale";
import type { Display, Theme } from "@destack/theme";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import { LocalKeyring } from "@destack/identity";
import objectPackage from "@destack/object/package";
import objectServer, {
    EphemeralStorage,
    type ServerDefinition,
    defineServer,
    ObjectPackage,
    ObjectStore,
    type PackageSource,
    RemoteStore,
    TrackedHistory,
} from "@destack/object/server";
import {
    type Entitlement,
    accountServer,
    accreditationServer,
    organizationServer,
    spaceServer,
} from "@destack/account/server";
import { OriginPath, PackageId, PackageVersion } from "@destack/package";
import accountPackage from "@destack/account/package";
import settingPackage from "@destack/setting/package";
import { WasmClient } from "@destack/db/browser";
import { AesColumnCipher, BlobStore } from "@destack/db/database";
import { MemoryBlobStorage } from "@destack/resource";
import { SqliteDatabase } from "@destack/db/sqlite";
import {
    call,
    CallKey,
    CallStep,
    Casing,
    EVERY_SCOPE,
    grant,
    Method,
    ObjectError,
    ObjectFile,
    ObjectType,
    Package,
    relationship,
    Published,
} from "@destack/object";
import {
    ObjectConnection,
    ObjectRemote,
    type ObjectReplica,
    ObjectStoreDescription,
} from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { type Call, RequestId } from "@destack/sync";
import { ChannelReplica } from "@destack/object/client/browser";
import { ObjectChannelServer } from "@destack/object/device/browser";
import { DeviceElection } from "@destack/object/client/election";
import { broadcastChannel } from "@destack/db/channel";
import {
    Digest,
    Identifier,
    type JsonObject,
    JsonValue,
    nth,
    present,
    schema,
    type TimeZone,
} from "@destack/schema";
import { type ObjectReference, type ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { DeviceRole } from "../../browser/request.ts";
import type { ScenarioMembership } from "../interaction.ts";
import { CONTEXT_SCOPES, SCENARIO_ADDRESS, ViewContext } from "../../declare/context.ts";
import { type View, type ViewProperties, ViewQuery } from "../../declare/view.ts";
import { type Component, type JSX, createComponent } from "../../solid/component.ts";
import { Loading } from "../../solid/loading.ts";
import {
    createEffect,
    createMemo,
    createSignal,
    onCleanup,
    untrack,
} from "../../solid/reactive.ts";
import { type Accessor, useContext } from "solid-js";
import {
    PackageColorContext,
    useEnvironment,
    ViewHost,
    ViewMount,
    requireBrowser,
} from "../../page/context.ts";
import { useDisplay, useTheme } from "../../page/theme.ts";
import { Language } from "../../page/locale.ts";
import { ViewPerson } from "../../scope/person.ts";
import { ViewRoot } from "../../page/mount.ts";
import { mountPackages, type PagePackage } from "../../page/view.ts";
import { InstallationContext } from "../../frame/shell.tsx";
import type { Endpoint } from "@destack/object/client";
import { IconSpriteContext } from "../../declare/icon.ts";
import { type ActionRegistry, useActions } from "../../page/action.ts";
import type { ActionDeclaration } from "../../palette/declaration.ts";
import { ViewPath } from "@destack/package/manifest";
import { ViewContent } from "../../page/mount.ts";

/** The call that installs an app in the space, after which a machine serves the app's package. */
const INSTALL_CALL = "installation.create";

/** The call that stores a file for a file field, bound with the content. */
const WRITE_CALL = "file.write";

/** The input of the call that stores a file. */
const WriteInput = schema.object({
    /** The name. */
    name: schema.string().min(1),
    /** The media type. */
    type: schema.string().min(1),
    /** The text. */
    text: schema.string(),
});

/** The input of the install call that the space reads. */
const InstallInput = schema.looseObject({ packageId: PackageId });

/** The node name of the person's device in a memory space, which steps take offline. */
const MEMORY_DEVICE = "device";

/** What a memory view renders. */
export interface MemoryViewProperties {
    /** The view to render. */
    readonly view: View;
    /** The object types of the packages the view opens, which its scopes' homes serve. */
    readonly objects: readonly ObjectType[];
    /** The object types of the fixture apps that the calls install, by package. */
    readonly fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>;
    /** Open the builds of the page's image, which the homes read their dependencies from. */
    readonly dependencies: () => Promise<readonly BuildReader[]>;
    /** The calls made in its scopes once they open, each the person's own local change. */
    readonly calls: readonly CallStep[];
    /** The actions its package declares, offered on the types it opens. */
    readonly actions: readonly ActionDeclaration[];
    /** The app the view's package presents, null for a library. */
    readonly package: PagePackage | null;
    /** Where the view opens, its root and its default state for what is left out. */
    readonly location: Partial<ViewProperties<schema.Object>>;
    /** The person's membership in the organization of the space, undefined in their own space. */
    readonly membership: ScenarioMembership | undefined;
    /** Render a part of the view in its place, in the view's world, the whole view when absent. */
    readonly render?: () => JSX.Element;
    /** Take the memory space once it opens, for the steps that cut its link or call in it. */
    readonly opened: (memory: MemorySpace) => void;
    /** Show the theme and display the person sees the view in, on each change. */
    readonly restyle: (theme: Theme, display: Display) => void;
    /** The port to the space of the framing page, or null on a page that homes the space. */
    readonly space: MemoryPort | null;
    /** Localize the view for the person's language and time zone, as a page's host does. */
    readonly localize: (profile: {
        readonly locale: LocaleTag;
        readonly timeZone: TimeZone;
    }) => Localization;
}

/** Render a view in a memory space, after the calls its scenario makes. */
export function MemoryView(properties: MemoryViewProperties): JSX.Element {
    // open the view at its start location in a history and storage of its own
    const { view } = properties;
    const parsed = view.properties.safeParse({
        path: "/",
        query: {},
        state: {},
        ...untrack(() => ({ ...properties.location })),
    });

    // refuse a start location the view does not take
    if (!parsed.success) {
        throw new TypeError(
            `view '${view.name}' cannot open at its start: '${schema.prettifyError(parsed.error)}'`,
        );
    }
    const location = parsed.data;

    // read the start state into the address, under the host's environment
    const host = useEnvironment();
    const state = view.writeState(view.state.parse(location.state));
    const query = new URLSearchParams({ ...ViewQuery.write(location.query), ...state }).toString();

    // open a static view at its path below the origin, as it reads its location, else below its name
    const path =
        view.render.mode === "static"
            ? location.path
            : ViewPath.join(`/${view.name}`, location.path);
    const url = new URL(query === "" ? path : `${path}?${query}`, host.navigation.currentEntry.url);
    const navigation = new MemoryNavigation(url.href);
    const storage = {
        ...host.storage,
        local: new MemoryStorageArea(),
        session: new MemoryStorageArea(),
    };
    const environment = { ...host, navigation, storage };

    // connect to Home where it frames the page, as a framed app does
    const frame = ViewHost.read(new URL(host.navigation.currentEntry.url));

    // count the view's loads, each a new document over the same space
    const [loads, setLoads] = createSignal(0);
    const listening = navigation.onLoad(() => setLoads((count) => count + 1));
    onCleanup(() => listening[Symbol.dispose]());

    // open the memory space once, and mount the view on each load, as the world's work closed on unmount
    const actions = useActions();
    const theme = useTheme();
    const sprite = useContext(IconSpriteContext);
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const started = createMemo(() =>
        environment.scheduler.task(() =>
            MemorySpace.start(properties, environment, closing.signal),
        ),
    );
    const opened = createMemo(() => {
        // mount after the last load, closing the mount of the load before
        loads();
        const memory = started();
        const lifetime = new AbortController();
        onCleanup(() => lifetime.abort());

        return environment.scheduler.task(() =>
            memory.mount(properties, actions, frame, environment, lifetime.signal),
        );
    });

    return createComponent(Loading, {
        fallback: null,
        get children() {
            // mount the view as a page does, under its package's telemetry and the person's language
            const { component, mount, localization } = opened();

            return createComponent(ViewRoot, {
                package: properties.view.package,
                environment,
                actions,
                localization,
                theme: theme(),
                sprite,
                mount,
                releases: () => [],
                get children() {
                    return [
                        createComponent(Presentation, { restyle: properties.restyle }),
                        properties.render === undefined
                            ? createComponent(component, {})
                            : properties.render(),
                    ];
                },
            });
        },
    });
}

/** A page's environment whose session history stays in memory. */
interface MemoryEnvironment extends BrowserEnvironment {
    /** The session history. */
    readonly navigation: MemoryNavigation;
}

/** A serialized home database with the keyring text that derives its keys. */
interface HomeSnapshot {
    /** The serialized SQLite database bytes. */
    readonly bytes: Uint8Array;
    /** The serialized local keyring JSON text. */
    readonly keyringText: string;
}

/** A wire-encoded home snapshot shared across tabs through ScenarioServer. */
const WireHomeSnapshot = schema.object({
    /** Base64-encoded SQLite database bytes. */
    bytes: schema.string(),
    /** Serialized local keyring JSON text. */
    keyringText: schema.string(),
});

/** A wire-encoded post-setup space snapshot shared across tabs through ScenarioServer. */
const WireSpaceSnapshot = schema.object({
    /** The universe home snapshot. */
    universe: WireHomeSnapshot,
    /** Space home snapshots keyed by scope id. */
    homes: schema.record(schema.string(), WireHomeSnapshot),
    /** Bound call outputs recorded during setup. */
    outputs: schema.record(schema.string(), schema.array(schema.json())),
    /** Signed-up people recorded during setup, by handle. */
    people: schema.record(schema.string(), schema.string()),
});

/** Decode one wire-encoded home snapshot back to raw bytes and keyring text. */
function decodeHomeSnapshot(home: schema.Infer<typeof WireHomeSnapshot>): HomeSnapshot {
    return { bytes: Uint8Array.fromBase64(home.bytes), keyringText: home.keyringText };
}

/** Encode one home snapshot to base64 bytes and keyring text for transport. */
function encodeHomeSnapshot(home: HomeSnapshot): schema.Infer<typeof WireHomeSnapshot> {
    return { bytes: home.bytes.toBase64(), keyringText: home.keyringText };
}

/** A captured post-setup state of a memory space's homes, bindings, and people. */
interface SpaceSnapshot {
    /** The universe home's serialized database and keys. */
    readonly universe: HomeSnapshot;
    /** Each distinct space home's serialized database and keys, by scope id. */
    readonly homes: ReadonlyMap<string, HomeSnapshot>;
    /** The bound call outputs recorded during setup. */
    readonly outputs: ReadonlyMap<string, readonly JsonValue[]>;
    /** The signed-up people recorded during setup, by handle. */
    readonly people: ReadonlyMap<string, ViewContext["user"]>;
}

/** A space in memory: the homes of the scopes a view opens, and the person's replicas of them. */
export class MemorySpace {
    /** The space a view opens in. */
    static readonly space = schema
        .identifier("space")
        .parse("space-01996ab0-0000-7000-8000-00000000e001");
    /** Another space of the person's account. */
    static readonly #work = schema
        .identifier("space")
        .parse("space-01996ab0-0000-7000-8000-00000000e007");
    /** The universe's origin. */
    static readonly #universe = "https://destack.app";
    /** The image of the scenario page's build: the SHA-256 digest of no bytes. */
    static readonly #build = Digest.parse(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    /** The person. */
    static readonly user = schema
        .identifier("user")
        .parse("user-01996ab0-0000-7000-8000-00000000e004");
    /** The person's personal account. */
    static readonly #personal = Account.personal(MemorySpace.user);
    /** The person's home space. */
    static readonly #userHome = Account.home(MemorySpace.#personal);
    /** The organization the person is a member of. */
    static readonly #organization = schema
        .identifier("organization")
        .parse("organization-01996ab0-0000-7000-8000-00000000e00b");
    /** The account of the organization. */
    static readonly #shared = schema
        .identifier("account")
        .parse("account-01996ab0-0000-7000-8000-00000000e00a");
    /** The plan of the scenario's accounts, without placements. */
    static readonly #unentitled: Entitlement = {
        decide: async () => ({
            status: "false",
            reason: "Unentitled",
            message: "no plan of a scenario's account grants a placement",
        }),
    };
    /** The person's handle. */
    static readonly #handle = "example";
    /** The region the person signs up in. */
    static readonly #region: RegionDefinition = {
        code: "eu",
        name: "Europe",
        relay: "https://relay.destack.test",
        countries: [],
    };
    /** The universe's address. */
    static readonly #origin = new UniverseOrigin("https://destack.test", {
        home: "destack.test",
        space: "space.destack.test",
        machine: "machine.destack.test",
        site: "site.destack.test",
    });
    /** The person's name, after the fixtures' handle. */
    static readonly #name = "Example";
    /** The step name of the signed-in person. */
    static readonly #owner = "owner";
    /** The time zone of the people and browser, the fixtures' people's. */
    static readonly timeZone = "Europe/Zurich";
    /** The locale of the people and browser, English as written in Switzerland. */
    static readonly locale: LocaleTag = "en-CH";
    /** The installation serving the view. */
    static readonly installation = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-00000000e005");
    /** The person's device, which keeps their settings for this device. */
    static readonly #device = schema
        .identifier("device")
        .parse("device-01996ab0-0000-7000-8000-00000000e006");
    // NOTE #Performance: the page keeps each image until it unloads, as an image is a function of its stamp
    /** The images of migrated databases by stamp, which every space of the page copies. */
    static readonly #images = new Map<string, Promise<Uint8Array>>();
    // NOTE #Performance: package declaration builds depend only on their object types, so reuse them across homes and scenarios
    /** The declaration builds of packages by package id and object type names. */
    static readonly #packageBuilds = new Map<string, Promise<BuildReader>>();
    // NOTE #Performance: scenarios sharing the same starting point restore serialized homes instead of replaying setup calls
    /** Captured post-setup snapshots keyed by opened scopes, object types, and setup calls. */
    static readonly #snapshots = new Map<string, SpaceSnapshot>();
    /** Backing WASM client and keyring text for each home store. */
    static readonly #homeStates = new WeakMap<
        ObjectStore,
        {
            readonly client: WasmClient;
            readonly keyringText: string;
        }
    >();

    /** The account of the space. */
    readonly account: Identifier<"account">;
    /** The person, signed up in the universe's home. */
    readonly person: ViewContext["user"];
    /** The person's device, which every replica lives on and which keeps its local objects. */
    readonly device = principal.device.reference(Scope.universe.id, MemorySpace.#device);
    /** The object types of the packages the view opens. */
    readonly objects: readonly ObjectType[];
    /** The object types of the fixture apps that the calls install, by package. */
    readonly #fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>;
    /** Open the builds of the page's image, which the homes read their dependencies from. */
    readonly #dependencies: () => Promise<readonly BuildReader[]>;
    /** The universe's home, or the port to the framing page that homes the universe. */
    readonly universe: ObjectStore | MemoryPort;
    /** The homes of the scopes the view opens, by scope, empty on a framed page. */
    readonly homes = new Map<string, ObjectStore>();
    /** The environment the replicas run in. */
    readonly #environment: MemoryEnvironment;
    /** The channel the person's device serves its pages on, which its framed pages share. */
    readonly channel: string;
    /** The person's replicas, by scope: the device's own, or a framed page's on the device. */
    readonly clients = new Map<string, ObjectReplica>();
    /** The person's replicas as they open, by scope, each opened once for the page. */
    readonly #replicas = new Map<string, Promise<ObjectReplica>>();
    /** The framed page's election, which waits on the framing page's device, null on that page. */
    readonly #tab: DeviceElection | null;
    /** The connections of the person's replicas to their homes, by scope. */
    readonly #remotes = new Map<string, ObjectConnection>();
    /** The machine serving the homes to the person's device. */
    readonly machine: MemoryMachine;
    /** The answers of the scenario's calls, by the names they bind. */
    readonly outputs = new Map<string, JsonValue[]>();
    /** The scenario's other people by name. */
    readonly #people = new Map<string, ViewContext["user"]>();
    /** What the space opened, closed in reverse as it closes. */
    readonly #lifetime: MemoryLifetime;

    /** Create a memory space around the universe's home, or the port to the framing page. */
    private constructor(
        accountId: Identifier<"account">,
        person: ViewContext["user"],
        objects: readonly ObjectType[],
        fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>,
        dependencies: () => Promise<readonly BuildReader[]>,
        universe: ObjectStore | MemoryPort,
        environment: MemoryEnvironment,
        lifetime: MemoryLifetime,
    ) {
        // set the account, the person, the types, the builds and the universe
        this.account = accountId;
        this.person = person;
        this.objects = objects;
        this.#fixtures = fixtures;
        this.#dependencies = dependencies;
        this.universe = universe;
        this.#environment = environment;
        this.#lifetime = lifetime;

        // open sockets through the port to the framing page, reading through its device as a tab
        if (universe instanceof MemoryPort && universe.channel !== null) {
            this.machine = new MemoryMachine(person, environment, universe);
            this.channel = universe.channel;
            this.#tab = DeviceElection.start(
                this.channel,
                MemorySpace.#build,
                async () => await MemorySpace.#refuse(),
                environment,
            );
            const tab = this.#tab;
            lifetime.resources.defer(async () => await tab.close());
        }
        // open sockets through the port to a framing page on another origin, leading this origin's device
        else if (universe instanceof MemoryPort) {
            this.machine = new MemoryMachine(person, environment, universe);
            this.channel = `memory:${RequestId.create(environment)}`;
            this.#tab = null;
        }
        // serve the universe's home to the person's device, for the universe and the person's scope
        else {
            this.machine = new MemoryMachine(person, environment, null);
            this.machine.serve(universe, [
                Scope.universe.id,
                person.id,
                MemorySpace.#personal,
                MemorySpace.#organization,
                MemorySpace.#shared,
            ]);
            lifetime.resources.defer(async () => this.machine.close());
            this.channel = `memory:${RequestId.create(environment)}`;
            this.#tab = null;
        }
    }

    /** Open a memory space with a person's packages and settings until a signal aborts. */
    static async open(
        membership: ScenarioMembership | undefined,
        person: ViewContext["user"],
        objects: readonly ObjectType[],
        fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>,
        dependencies: () => Promise<readonly BuildReader[]>,
        environment: MemoryEnvironment,
        signal: AbortSignal,
        restored?: HomeSnapshot,
    ): Promise<MemorySpace> {
        // close what the space opens once the signal aborts
        const lifetime = MemoryLifetime.on(signal);

        // open within the lifetime
        return await lifetime.open(async () => {
            // serve the settings, the account package and the view's universe types
            const always = [...Object.values(accountPackage.objects), grant];
            const lives = [
                ...MemorySpace.#universal(objects),
                ...Object.values(DeviceRole.objects(objects, ["account"])),
            ];
            const served = [...new Set(lives)].filter(
                (object) =>
                    object.package.id !== settingPackage.id &&
                    !always.some((other) => other.same(object)),
            );
            const { homeState, ...memory } = await MemorySpace.#memory(
                Scope.universe.id,
                [...always, ...served],
                {},
                dependencies,
                environment,
                lifetime,
                restored,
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
            MemorySpace.#homeStates.set(universe, homeState);

            // sign the person up unless restoring a captured universe, then follow their scope
            const created = new MemorySpace(
                MemorySpace.#accountOf(membership),
                person,
                objects,
                fixtures,
                dependencies,
                universe,
                environment,
                lifetime,
            );
            if (restored === undefined) {
                await MemorySpace.#onboard(universe, membership, person);
            }
            await created.#follow();

            return created;
        });
    }

    /** Join the space of the framing page through a port until a signal aborts. */
    static async join(
        membership: ScenarioMembership | undefined,
        person: ViewContext["user"],
        objects: readonly ObjectType[],
        port: MemoryPort,
        environment: MemoryEnvironment,
        signal: AbortSignal,
    ): Promise<MemorySpace> {
        // open the person's scope as a second page
        const lifetime = MemoryLifetime.on(signal);

        return await lifetime.open(async () => {
            const joined = new MemorySpace(
                MemorySpace.#accountOf(membership),
                person,
                objects,
                new Map(),
                async () => [],
                port,
                environment,
                lifetime,
            );
            await joined.#follow();

            return joined;
        });
    }

    /** Open the person's scope and follow their profile and settings, as a browser does. */
    async #follow(): Promise<void> {
        // open the replica, and wait for the person's profile and settings
        const objects = Object.values(DeviceRole.objects([], ["user", "device"]));
        const replica = await this.#replica(this.person.id, objects);
        await new ViewPerson(this.person.id).follow(replica);
        this.clients.set(this.person.id, replica);

        // serve the framed pages as the device, unless this page is one of them
        if (this.#tab === null) {
            this.#lead();
        }
    }

    /** Serve the person's replicas to the framed pages, as a device worker serves its tabs. */
    #lead(): void {
        // lead the device on its channel, serving each scope's replica on the device
        const election = DeviceElection.start(
            this.channel,
            MemorySpace.#build,
            async () => {
                // read the person's replica and its connection
                const node = await this.#served(this.person.id);
                const remote = present(
                    this.#remotes.get(this.person.id),
                    "the connection of the person's scope",
                );

                // serve it to the framed pages
                const server = new ObjectChannelServer(
                    broadcastChannel(`destack:${this.channel}`, this.#environment),
                    {
                        node,
                        remote: {
                            ...node.$store.asRemote(Caller.of(this.person)),
                            reconnect: () => remote.reconnect(),
                            describe: (scope, signal) => remote.describe(scope, signal),
                            declarations: (scope, build, kind, signal) =>
                                remote.declarations(scope, build, kind, signal),
                            types: (scope, request, signal) => remote.types(scope, request, signal),
                        },
                        replicas: async (scope) => await this.#served(scope),
                        ended: DeviceElection.ended(this.#environment),
                    },
                    this.#environment,
                );

                return () => server.close();
            },
            this.#environment,
        );
        this.#lifetime.resources.defer(async () => await election.close());
    }

    /** Read the device's replica of a scope, opening one a framed page opens first. */
    async #served(scope: string): Promise<DeviceReplica> {
        // open it once, for the device's lifetime, refusing a replica the device does not own
        const replica = await this.open(scope);
        if (!(replica instanceof DeviceReplica)) {
            throw new TypeError(
                `replica of scope '${scope}' is invalid: the device does not own it`,
            );
        }

        return replica;
    }

    /** Refuse to lead a framing page's device from a framed page, which reads through it. */
    static async #refuse(): Promise<() => Promise<void>> {
        throw new TypeError("device is invalid: a framed page reads through its framing page's");
    }

    /** Open a memory space for a view, or join the framing page's, after its scenario's calls. */
    static async start(
        properties: MemoryViewProperties,
        environment: MemoryEnvironment,
        signal: AbortSignal,
    ): Promise<MemorySpace> {
        // check for a captured post-setup snapshot when homing a space without fixture installs
        const person = principal.user.reference(Scope.universe.id, MemorySpace.user);
        const { membership, objects: types, space: joined } = properties;
        const openedScopes = CONTEXT_SCOPES.filter((name) => properties.view.isOpening(name));
        const isSnapshotable =
            joined === null && !properties.calls.some(({ call: each }) => isOwnCall(each));
        const snapshotDigest = isSnapshotable
            ? await Digest.json(
                  {
                      scopes: openedScopes,
                      objects: types.map((object) => `${object.package.id}:${object.name}`),
                      calls: properties.calls,
                      membership: membership ?? null,
                  },
                  environment.crypto,
              )
            : undefined;
        let snapshot =
            snapshotDigest === undefined ? undefined : MemorySpace.#snapshots.get(snapshotDigest);
        if (snapshot === undefined && snapshotDigest !== undefined) {
            snapshot = await MemorySpace.#fetchSnapshot(snapshotDigest, environment);
            if (snapshot !== undefined) {
                MemorySpace.#snapshots.set(snapshotDigest, snapshot);
            }
        }

        // open a new space, restoring a captured universe when available, or join the framing page's
        const memory =
            joined === null
                ? await MemorySpace.open(
                      membership,
                      person,
                      types,
                      properties.fixtures,
                      properties.dependencies,
                      environment,
                      signal,
                      snapshot?.universe,
                  )
                : await MemorySpace.join(membership, person, types, joined, environment, signal);

        // hand the space to the page's steps, which cut its link and make later calls in it
        properties.opened(memory);

        // open each scope of the context, restoring captured home databases when available
        const scopes = {
            space: MemorySpace.space,
            account: memory.account,
            home: MemorySpace.#userHome,
        };
        for (const name of openedScopes) {
            await memory.scope(
                scopes[name],
                name === "account" ? account : space,
                snapshot?.homes.get(scopes[name]),
            );
        }

        // restore captured bindings and people on a hit, else run setup calls and capture a snapshot
        if (snapshot !== undefined) {
            for (const [name, values] of snapshot.outputs) {
                memory.outputs.set(name, [...values]);
            }
            for (const [name, member] of snapshot.people) {
                memory.#people.set(name, member);
            }
        } else if (joined === null) {
            let hasEphemeral = false;
            if (properties.calls.length > 0) {
                try {
                    hasEphemeral = await memory.calls(properties.calls);
                } catch (error) {
                    const failure = Failure.of(error);
                    throw new TypeError(`scenario calls are invalid: ${failure.message}`, {
                        cause: error,
                    });
                }
            }
            if (snapshotDigest !== undefined && !hasEphemeral) {
                const captured = await memory.#capture();
                MemorySpace.#snapshots.set(snapshotDigest, captured);
                await MemorySpace.#storeSnapshot(snapshotDigest, captured, environment);
            }
        }

        return memory;
    }

    /** Compute the ScenarioServer snapshot URL for a digest, absent outside scenario pages. */
    static #snapshotUrl(digest: Digest, environment: BrowserEnvironment): string | undefined {
        const parsed = URL.parse(environment.navigation.currentEntry.url);
        if (parsed === null || parsed.pathname !== OriginPath.scenario) {
            return undefined;
        }

        return `${parsed.origin}${OriginPath.scenario}/snapshot/${digest}`;
    }

    /** Fetch a shared post-setup snapshot from ScenarioServer when another tab has captured it. */
    static async #fetchSnapshot(
        digest: Digest,
        environment: BrowserEnvironment,
    ): Promise<SpaceSnapshot | undefined> {
        // skip outside HTTP scenario pages
        const url = MemorySpace.#snapshotUrl(digest, environment);
        if (url === undefined) {
            return undefined;
        }

        // read and decode a cached snapshot, returning undefined on a miss
        const response = await environment.network.fetch(new Request(url)).catch(() => undefined);
        if (response === undefined || !response.ok) {
            return undefined;
        }
        const wire = WireSpaceSnapshot.parse(await response.json());

        return {
            universe: decodeHomeSnapshot(wire.universe),
            homes: new Map(
                Object.entries(wire.homes).map(([scope, home]) => [
                    scope,
                    decodeHomeSnapshot(home),
                ]),
            ),
            outputs: new Map(Object.entries(wire.outputs)),
            people: new Map(
                Object.entries(wire.people).map(([name, value]) => [
                    name,
                    principal.user.reference(
                        Scope.universe.id,
                        schema.identifier("user").parse(value),
                    ),
                ]),
            ),
        };
    }

    /** Upload a captured post-setup snapshot to ScenarioServer so other tabs can reuse it. */
    static async #storeSnapshot(
        digest: Digest,
        snapshot: SpaceSnapshot,
        environment: BrowserEnvironment,
    ): Promise<void> {
        // skip outside HTTP scenario pages
        const url = MemorySpace.#snapshotUrl(digest, environment);
        if (url === undefined) {
            return;
        }

        // encode and upload the snapshot, ignoring best-effort transport errors
        const body = JSON.stringify({
            universe: encodeHomeSnapshot(snapshot.universe),
            homes: Object.fromEntries(
                [...snapshot.homes].map(([scope, home]) => [scope, encodeHomeSnapshot(home)]),
            ),
            outputs: Object.fromEntries(snapshot.outputs),
            people: Object.fromEntries(
                [...snapshot.people].map(([name, member]) => [name, member.id]),
            ),
        });
        await environment.network
            .fetch(new Request(url, { method: "PUT", body }))
            .catch(() => undefined);
    }

    /** Capture the current homes, bindings, and people so matching scenarios can restore them. */
    async #capture(): Promise<SpaceSnapshot> {
        // serialize the universe home and each distinct space home
        const { universe } = this;
        if (universe instanceof MemoryPort) {
            throw new TypeError("cannot capture a snapshot of a framed memory space");
        }
        const serializeHome = async (store: ObjectStore): Promise<HomeSnapshot> => {
            const state = present(MemorySpace.#homeStates.get(store), "the home's database state");

            return {
                bytes: await state.client.serialize(),
                keyringText: state.keyringText,
            };
        };
        const capturedUniverse = await serializeHome(universe);
        const capturedHomes = new Map<string, HomeSnapshot>();
        for (const [scope, home] of this.homes) {
            if (home !== universe) {
                capturedHomes.set(scope, await serializeHome(home));
            }
        }

        return {
            universe: capturedUniverse,
            homes: capturedHomes,
            outputs: new Map([...this.outputs].map(([name, values]) => [name, [...values]])),
            people: new Map(this.#people),
        };
    }

    /** Mount a view in the space in the person's language and time zone, as a page loads. */
    async mount(
        properties: MemoryViewProperties,
        actions: ActionRegistry,
        host: ViewHost | null,
        environment: BrowserEnvironment,
        signal: AbortSignal,
    ): Promise<{
        readonly component: Component;
        readonly mount: ViewMount;
        readonly localization: Accessor<Localization>;
    }> {
        // localize in the person's profile
        const own = present(this.clients.get(this.person.id), "the person's own scope");
        const id = schema.identifier("user").parse(this.person.id);
        const profile = present(
            await own.$collection(user).findFirst({ scope: EVERY_SCOPE, where: { id } }),
            "the person's profile",
        );
        const [localization, setLocalization] = createSignal(properties.localize(profile));
        const relocalize = async () => {
            for await (const language of Language.follow(own, id, profile, signal)) {
                setLocalization(properties.localize(language));
            }
        };
        relocalize().catch(reportError);

        // place the person in the space
        const { view } = properties;
        const context = MemorySpace.#context(
            view.name,
            this.account,
            profile,
            this.person,
            environment,
        );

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
                open: async (scope) => await this.open(scope),
                clients: this.clients,
                scope: MemorySpace.space,
                installation: MemorySpace.installation,
                person: context.user,
            },
            signal,
        );

        // call and connect at the origin of the page, on the device's link, as a browser does
        const root = new URL(environment.navigation.currentEntry.url).origin;
        const network = this.machine.network(environment.network);
        const origin = (path: string): Endpoint => ({
            url: `${root}${path}`,
            fetch: async (request) => await network.fetch(request),
        });

        // load the view's code, as a browser does before it renders
        await view.preload();
        // present the package as a fresh installation does
        const { package: declared } = properties;
        const presented = () =>
            declared === null
                ? null
                : { title: localization().render(declared.title), icon: { icon: declared.icon } };
        const component = () =>
            createComponent(InstallationContext, {
                value: presented,
                get children() {
                    return createComponent(PackageColorContext, {
                        value: declared?.color ?? null,
                        get children() {
                            return createComponent(ViewContent, { view });
                        },
                    });
                },
            });

        return {
            component,
            localization,
            mount: {
                describe: async (scope = context.space) => await this.describe(scope),
                // confirm nothing, as no person leaves a scenario's page
                consent: () => false,
                authorization: null,
                context,
                clients: () => this.clients,
                relations: view.relations,
                covers: view.covers,
                signal,
                open: async (scope) => await this.open(scope),
                packages: mountPackages(view.packages, context.space, origin),
                origin,
                registerClient: requireBrowser("registerClient"),
                connect: (path, scope) =>
                    ObjectConnection.open({
                        scope,
                        url: ObjectConnection.url(`${root}${path}`),
                        environment,
                    }),
                host,
                attach: null,
            },
        };
    }

    /** Open a scope's home and the person's replica of it. */
    async scope(scope: string, lives: ObjectType, restored?: HomeSnapshot): Promise<ObjectReplica> {
        // open the scope's replica with the types that live in it
        const opened = Object.values(
            DeviceRole.objects(this.objects, [lives.same(space) ? "space" : "account", "device"]),
        );

        // open the home on this page, then the person's replica
        const { universe } = this;
        if (!(universe instanceof MemoryPort)) {
            // home an account at the universe, which stores what lives in it
            if (lives.same(account)) {
                this.homes.set(scope, universe);
            }
            // home a space on a store of its own
            else {
                this.homes.set(
                    scope,
                    await this.#home(universe, scope, opened, this.#lifetime, restored),
                );
            }
        }

        // bind a space as `$space`, so calls can refer to it
        if (lives.same(space)) {
            this.outputs.set("space", [
                {
                    id: scope,
                    scope: Scope.universe.id,
                    reference: space.reference(Scope.universe.id, scope),
                },
            ]);
        }
        const client = await this.#replica(scope, opened);
        this.clients.set(scope, client);

        return client;
    }

    /** Open the person's replica of a scope the view opens later, once per page. */
    async open(scope: string): Promise<ObjectReplica> {
        // open it once, as a device keeps its replicas open while its tabs come and go
        const opening = this.#replicas.get(scope) ?? this.#open(scope);
        this.#replicas.set(scope, opening);

        return await opening;
    }

    /** Open the person's replica of a scope, at its home or a new one on this page. */
    async #open(scope: string): Promise<ObjectReplica> {
        // open the universe's types at its home, else a space's types at a new home
        if (scope === Scope.universe.id) {
            const opened = [
                user,
                ...MemorySpace.#universal(this.objects).filter((object) => !object.same(user)),
            ];

            return await this.#replica(scope, opened, this.#lifetime);
        }
        // open another space at a new home on this page, else a scope the universe serves
        else {
            const opened = Object.values(DeviceRole.objects(this.objects, ["space", "device"]));
            const { universe } = this;
            const isSpace = schema.identifier("space").safeParse(scope).success;
            if (isSpace && !(universe instanceof MemoryPort)) {
                await this.#home(universe, scope, opened, this.#lifetime);
            }

            return await this.#replica(scope, opened, this.#lifetime);
        }
    }

    /** Take the person's device offline, or turn off the machine of a space by its name. */
    async isolate(node: string): Promise<void> {
        this.machine.isolate(node === MEMORY_DEVICE ? undefined : await this.#spaceOf(node));
    }

    /** Bring the person's device back online, or turn on the machine of a space by its name. */
    async rejoin(node: string): Promise<void> {
        this.machine.rejoin(node === MEMORY_DEVICE ? undefined : await this.#spaceOf(node));
    }

    /** Cut the person's device from the home of a space by its name, whose answers wait. */
    async partition(nodes: readonly [string, string]): Promise<void> {
        this.machine.partition(await this.#spaceApart(nodes));
    }

    /** Join the person's device to the home of a space again, or to every home. */
    async heal(nodes: readonly [string, string] | readonly []): Promise<void> {
        this.machine.heal(nodes.length === 0 ? undefined : await this.#spaceApart(nodes));
    }

    /** Go back as the person does with their browser. */
    goBack(): void {
        this.#environment.navigation.goBack();
    }

    /** End the sign-in of the device's person. */
    signOut(node: string): void {
        MemorySpace.#require(node);
        this.machine.signOut();
    }

    /** Make scenario calls at their scopes' homes, reporting ephemeral writes. */
    async calls(steps: readonly CallStep[]): Promise<boolean> {
        // sign up the steps' people
        await this.#join(steps);

        // group consecutive independent mutating calls targeting the same home and caller
        const maxBatch = 64;
        let hasEphemeral = false;
        let index = 0;
        while (index < steps.length) {
            const first = steps[index];
            if (first === undefined) {
                break;
            }
            if (isOwnCall(first.call) || this.#isInternal(first)) {
                await this.call(first);
                index++;
                continue;
            }
            const firstResolved = this.#resolveCall(first);
            if (firstResolved.built.kind !== "mutation") {
                await this.call(first);
                index++;
                continue;
            }

            // gather consecutive mutations sharing the same home, scope, caller and writer with no intra-batch dependency
            const batch = [firstResolved];
            const { writerId } = firstResolved.built;
            if (writerId !== undefined) {
                hasEphemeral = true;
            }
            const boundInBatch = new Set<string>(first.bind === undefined ? [] : [first.bind]);
            const callerKey = Subject.key(firstResolved.caller);
            index++;
            while (index < steps.length && batch.length < maxBatch) {
                const next = steps[index];
                if (
                    next === undefined ||
                    isOwnCall(next.call) ||
                    this.#isInternal(next) ||
                    referencesAny(next.input, boundInBatch)
                ) {
                    break;
                }
                const resolved = this.#resolveCall(next);
                if (
                    resolved.built.kind !== "mutation" ||
                    resolved.home !== firstResolved.home ||
                    resolved.targetScope !== firstResolved.targetScope ||
                    Subject.key(resolved.caller) !== callerKey ||
                    resolved.built.writerId !== writerId
                ) {
                    break;
                }
                batch.push(resolved);
                if (next.bind !== undefined) {
                    boundInBatch.add(next.bind);
                }
                index++;
            }

            // push the whole batch in one mutation transaction and record each bound output
            const remote = firstResolved.home.asRemote(Caller.of(firstResolved.caller));
            const mutationCalls = batch.flatMap((entry) =>
                entry.built.kind === "mutation" ? entry.built.mutation.calls : [],
            );
            const mutation = {
                id: RequestId.create(firstResolved.home.environment),
                calls: mutationCalls,
            };
            const { results } = await ObjectRemote.mutate(
                remote,
                firstResolved.targetScope,
                mutation,
                undefined,
                undefined,
                writerId,
            );
            this.#stay(firstResolved.home, firstResolved.caller, writerId);
            for (let position = 0; position < batch.length; position++) {
                const entry = batch[position];
                if (entry === undefined || entry.step.bind === undefined) {
                    continue;
                }
                const answer = results[position] ?? null;
                this.outputs.set(entry.step.bind, [
                    ...(this.outputs.get(entry.step.bind) ?? []),
                    CallStep.output(entry.object, answer),
                ]);
            }
        }

        return hasEphemeral;
    }

    /** Read who makes a call: a bound space, a person, or the store without either. */
    #caller(step: CallStep, home: ObjectStore): Subject {
        // read a space among the outputs
        if (step.as?.startsWith("$") === true) {
            const { id } = CallStep.input({ id: step.as }, this.outputs, () => null);

            return principal.space.reference(
                Scope.universe.id,
                schema.identifier("space").parse(id),
            );
        }

        return step.as === undefined ? home.principal : this.#principal(step.as);
    }

    /** Read a person's principal by name. */
    #principal(name: string): ViewContext["user"] {
        return name === MemorySpace.#owner
            ? this.person
            : present(this.#people.get(name), `the person '${name}'`);
    }

    /** Sign up each new person the steps refer to. */
    async #join(steps: readonly CallStep[]): Promise<void> {
        // list the new names
        const names = new Set(
            steps.flatMap((step) => [
                ...(step.as === undefined || step.as.startsWith("$") ? [] : [step.as]),
                ...Reference.people(step.input),
            ]),
        );
        const joining = [...names].filter(
            (name) => name !== MemorySpace.#owner && !this.#people.has(name),
        );
        const { universe } = this;
        if (joining.length === 0) {
            return;
        }
        // refuse people on a framed page
        else if (universe instanceof MemoryPort) {
            throw new TypeError(`people '${joining.join("', '")}' are invalid on a framed page`);
        }

        // sign each up in the universe
        for (const name of joining) {
            const id = Identifier.create("user", this.#environment);
            this.#people.set(name, principal.user.reference(Scope.universe.id, id));
            await MemorySpace.#signUp(universe, name, id);
        }
    }

    /** Find the home in the scope of a call, else the first of its type, else the universe's. */
    #holder(type: string, method: string, universe: ObjectStore, input: JsonObject) {
        // find the home in the scope of the call
        const isType = ({ name }: ObjectType) => Casing.camel(name) === type;
        const homes = [...this.homes].flatMap(([scope, home]) => {
            const object = home.objects.find(isType);

            return object === undefined ? [] : [{ scope, object, home }];
        });
        const [first] = homes;
        const field = first?.object.route.field;
        const place =
            first?.object.methods[method]?.locate?.(input) ??
            (field === undefined ? Scope.universe.id : input[field]);
        const found = homes.find(({ scope }) => scope === place);
        if (found !== undefined) {
            return found;
        }
        // find the first home for a call without its scope
        else if (first !== undefined && place === undefined) {
            return first;
        }

        // fall back to the universe's own types and scopes, such as spaces
        const object = present(universe.objects.find(isType), `the scope holding '${type}'`);

        return { scope: Scope.universe.id, object, home: universe };
    }

    /** Resolve one scenario call step to its home, object, caller, and built call or mutation. */
    #resolveCall(step: CallStep) {
        // refuse a call on a framed page, since the framing page makes the calls
        const { universe } = this;
        if (universe instanceof MemoryPort) {
            throw new TypeError(`call '${step.call}' is invalid: the framing page makes the calls`);
        }

        // find the home of the scope holding the call's type, or the universe's
        const { type, method } = CallStep.target(step.call);
        const input = CallStep.input(step.input, this.outputs, (name) => this.#principal(name));
        const { scope, object, home } = this.#holder(type, method, universe, input);
        const caller = this.#caller(step, home);
        const built = object.callFrom(method, input, scope, home.environment);
        const targetScope =
            built.kind === "mutation"
                ? object.readScope(method, nth(built.mutation.calls, 0).input)
                : object.readScope(method, built.call.input);

        return { step, scope, targetScope, object, home, input, caller, built };
    }

    /** Track an ephemeral call's writer until the scenario ends, as its open tab. */
    #stay(home: ObjectStore, caller: Subject, writerId: string | undefined): void {
        // leave a durable call alone
        if (writerId === undefined) {
            return;
        }

        // track the writer at the home for the scenario
        const writer = EphemeralStorage.writerKey(Caller.of(caller), writerId);
        this.#lifetime.resources.defer(home.requireEphemeral().track(writer));
    }

    /** Report whether a step calls an internal method. */
    #isInternal(step: CallStep): boolean {
        const { type, method } = CallStep.target(step.call);
        const declared = [...this.homes.values()]
            .flatMap((home) => home.objects)
            .find(({ name }) => Casing.camel(name) === type)?.methods[method];

        return step.as === undefined && declared !== undefined && !Method.isRouted(declared);
    }

    /** Make a scenario's call at the home of its type's scope, as the person or the store. */
    async call(step: CallStep): Promise<void> {
        // refuse a call on a framed page, since the framing page makes the calls
        const { universe } = this;
        if (universe instanceof MemoryPort) {
            throw new TypeError(`call '${step.call}' is invalid: the framing page makes the calls`);
        }
        await this.#join([step]);

        // serve a fixture app alone in a space that stores no installations
        const { type, method } = CallStep.target(step.call);
        const local = present(this.homes.get(MemorySpace.space), "the space's home");
        const isStored = local.objects.some(({ name }) => Casing.camel(name) === type);
        if (step.call === WRITE_CALL) {
            const { text, ...file } = WriteInput.parse(step.input);
            const content = await ObjectFile.write(new Blob([text]).stream(), file, local);
            this.outputs.set(present(step.bind, "the name that binds a file"), [
                JsonValue.of({ content }),
            ]);

            return;
        }
        if (step.call === INSTALL_CALL && !isStored) {
            const { packageId } = InstallInput.parse(step.input);
            const fixture = present(this.#fixtures.get(packageId), `the app '${packageId}'`);
            await this.#serve(local, fixture);

            return;
        }

        // find the home of the scope holding the call's type, or the universe's
        const { outputs } = this;
        const input = CallStep.input(step.input, outputs, (name) => this.#principal(name));
        const { scope, object, home } = this.#holder(type, method, universe, input);

        // call it there as the person, or as the store without one, binding its answer under the step's name
        const caller = this.#caller(step, home);
        const answer = this.#isInternal(step)
            ? await MemorySpace.#runInternal(home, object, method, input, scope)
            : await this.#runRouted(home, object, method, input, scope, caller);
        if (step.bind !== undefined) {
            outputs.set(step.bind, [
                ...(outputs.get(step.bind) ?? []),
                CallStep.output(object, answer),
            ]);
        }

        // serve the package of an installed fixture app, as a machine does
        const installed =
            step.call === INSTALL_CALL
                ? this.#fixtures.get(InstallInput.parse(input).packageId)
                : undefined;
        if (installed !== undefined) {
            await this.#serve(local, installed);
        }
    }

    /** Run a public method as a caller. */
    async #runRouted(
        home: ObjectStore,
        object: ObjectType,
        method: string,
        input: JsonObject,
        scope: string,
        caller: Subject,
    ): Promise<unknown> {
        // track the writer as an open tab
        const built = object.callFrom(method, input, scope, home.environment);
        this.#stay(home, caller, built.kind === "mutation" ? built.writerId : undefined);

        // call the method over a connection
        const remote = home.asRemote(Caller.of(caller));

        return await ObjectRemote.run(remote, object, method, input, scope, home.environment);
    }

    /** Run an internal method as the server. */
    static async #runInternal(
        home: ObjectStore,
        object: ObjectType,
        method: string,
        input: JsonObject,
        scope: string,
    ): Promise<unknown> {
        // build the call without its scope, which the transaction has
        const { scope: _scope, ...fields } = input;
        const recorded = {
            type: object.typeReference,
            method,
            input: fields,
            release: object.package.version,
            edition: object.inputEdition(method),
        };

        // run the call in a transaction
        const transaction = { id: RequestId.create(home.environment), calls: [recorded] };
        const [answer] = await home.mutate(home.as(object), transaction, { scope });

        return answer;
    }

    /** Add the object types of a package to a running home. */
    async #serve(home: ObjectStore, objects: readonly ObjectType[]): Promise<void> {
        // build the server of the package
        const served = nth(MemorySpace.#packages(objects), 0);
        const server: PackageSource = {
            kind: "builtin",
            implementation: defineServer(served, {}),
            build: await MemorySpace.#packageBuild(served, home.environment.crypto),
            // NOTE #Incomplete: a fixture app runs with its types' build only, since its image lives at its own origin
            dependencies: async () => [],
        };

        // migrate to every served package's tables
        const servers = [...home.servers, server];
        const packages = servers.map((each) => each.implementation.package);
        const declared = MemorySpace.#declare(packages, []);
        await home.database.migrate(declared.tables, { scope: MemorySpace.space });

        // serve the package
        home.apply(servers, home.handlerClients);
    }

    /** Open the person's replica of a scope once, keeping it as the scope's. */
    async #replica(
        scope: string,
        objects: readonly ObjectType[],
        lifetime: MemoryLifetime = this.#lifetime,
    ): Promise<ObjectReplica> {
        // keep it as the scope's replica, unless an open of the scope already waits on it
        const opening = this.#connect(scope, objects, lifetime);
        if (!this.#replicas.has(scope)) {
            this.#replicas.set(scope, opening);
        }

        return await opening;
    }

    /** Connect the person's replica of a scope: on the device, or on the framing page's device. */
    async #connect(
        scope: string,
        objects: readonly ObjectType[],
        lifetime: MemoryLifetime,
    ): Promise<ObjectReplica> {
        // read through the framing page's device as one of its tabs
        const tab = this.#tab;
        if (tab !== null) {
            return await lifetime.open(async () => {
                // open the tab's replica, and connect to the home to describe it
                const client = ChannelReplica.open({
                    actor: undefined,
                    package: objectPackage.id,
                    name: this.channel,
                    objects: ObjectType.keyed(objects),
                    scope,
                    caller: this.person,
                    election: tab,
                    environment: this.#environment,
                });
                await client.$ready;
                this.#remotes.set(scope, this.machine.connect(scope));

                return client;
            });
        }

        // open within the lifetime
        return await lifetime.open(async () => {
            // store the replica's database in memory
            const environment = this.#environment;
            const named = ObjectType.keyed(objects);
            const replicated = await WasmClient.memory(environment);
            const local = new SqliteDatabase(
                replicated,
                DeviceReplica.tables(named),
                "embedded",
                "writer",
                { environment, name: "replica", images: MemorySpace.#images },
            );
            lifetime.resources.defer(async () => replicated.close());

            // follow the home until the lifetime ends, then close it, on the machine's link
            const network = this.machine.network(environment.network);
            const remote = this.machine.connect(scope);
            this.#remotes.set(scope, remote);
            const client = await DeviceReplica.open({
                database: local,
                objects: named,
                scope,
                caller: this.person,
                device: this.device,
                environment: { ...environment, network },
                remote,
            });
            lifetime.resources.defer(async () => client.$close());
            lifetime.run((running) => client.$run(running));

            return client;
        });
    }

    /** Describe the types a scope's replica declared so far, as a browser does. */
    async describe(scope: string): Promise<ObjectStoreDescription> {
        // open a scope that the page has not
        const client = await this.open(scope);
        const remote = present(this.#remotes.get(scope), `the connection of scope '${scope}'`);

        return await ObjectStoreDescription.read(remote, scope, client.$objects.value);
    }

    /** Find an object of a type by its text in the space. */
    async find(type: ObjectTypeReference, text: string): Promise<ObjectReference | undefined> {
        const { universe } = this;

        return universe instanceof MemoryPort
            ? await universe.find(type, text)
            : await present(this.homes.get(MemorySpace.space), "the space's home").find(type, text);
    }

    /** Read a space of the account by its name. */
    async #spaceOf(name: string): Promise<Identifier<"space">> {
        // refuse a framed page, as the framing page homes the universe
        const { universe } = this;
        if (universe instanceof MemoryPort) {
            throw new TypeError(`space '${name}' is invalid: a framed page homes none`);
        }
        const row = await universe.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { scope: this.account, name } });

        return present(row, `the space '${name}'`).id;
    }

    /** Read the space of two nodes, the other of which is the person's device. */
    async #spaceApart(nodes: readonly [string, string]): Promise<Identifier<"space">> {
        const [name, ...others] = nodes.filter((node) => node !== MEMORY_DEVICE);
        if (name === undefined || others.length > 0) {
            throw new TypeError(
                `nodes '${nodes.join(", ")}' are invalid: must be '${MEMORY_DEVICE}' and a space`,
            );
        }

        return await this.#spaceOf(name);
    }

    /** Require the one node of a memory space the person signs out on: their device. */
    static #require(node: string): void {
        if (node !== MEMORY_DEVICE) {
            throw new TypeError(
                `node '${node}' is unknown: a memory space has the person's '${MEMORY_DEVICE}' alone`,
            );
        }
    }

    /** Open a scope's home below its parent. */
    async #home(
        universe: ObjectStore,
        scope: string,
        objects: readonly ObjectType[],
        lifetime: MemoryLifetime,
        restored?: HomeSnapshot,
    ): Promise<ObjectStore> {
        // open within the lifetime
        return await lifetime.open(async () => {
            // read the scope's parent and its reference below it
            const { environment } = universe;
            const { scope: parent } = await Space.read(universe.database.snapshot(), scope);
            const reference = space.reference(parent, scope);

            // serve the scope's types but the engine's settings
            const shared = objects.filter((object) => object.package.id !== settingPackage.id);

            // act as the space, as a machine's store does
            const principalOf = Subject.parse(principal.space.reference(Scope.universe.id, scope));

            // follow the space's own row and its account's, as a machine's space store does
            const follow: Pick<ServerDefinition, "follows" | "shapes"> = {
                follows: [space, account],
                shapes: [
                    {
                        scope: Scope.universe.id,
                        subject: principalOf,
                        queries: [
                            space.query({
                                scope: EVERY_SCOPE,
                                where: { id: schema.identifier("space").parse(scope) },
                            }),
                            account.query({
                                scope: EVERY_SCOPE,
                                where: { id: schema.identifier("account").parse(parent) },
                            }),
                        ],
                    },
                ],
            };
            const { homeState, ...memory } = await MemorySpace.#memory(
                scope,
                shared,
                follow,
                this.#dependencies,
                environment,
                lifetime,
                restored,
            );
            const home = await ObjectStore.memory(reference, {
                ...memory,
                policies: [organization, account, space],
                chain: async () => ({ kind: "home", parent }),
                publisher: () => universe.source.publisher(principalOf),
                remote: universe.asRemote(Caller.of(principalOf)),
                directory: {
                    claim,
                    home: RemoteStore.served(universe, principalOf, Scope.universe.id),
                },
                origin: { package: PackageVersion.of(objectPackage) },
                principal: principalOf,
                environment,
            });
            MemorySpace.#homeStates.set(home, homeState);
            const signal = lifetime.run((running) => home.run(running));
            this.machine.serve(home, [scope]);

            // wait until its replicas synced and its scope's chain exists, as a machine does
            await home.ready(signal);

            return home;
        });
    }

    /** Read the account of the space for a person's membership. */
    static #accountOf(membership: ScenarioMembership | undefined): Identifier<"account"> {
        return membership === undefined ? MemorySpace.#personal : MemorySpace.#shared;
    }

    /** Sign the person up with their account's spaces, and join them to an organization's. */
    static async #onboard(
        universe: ObjectStore,
        membership: ScenarioMembership | undefined,
        person: ViewContext["user"],
    ): Promise<void> {
        // sign the person up in the region
        await Region.apply(universe, [MemorySpace.#region]);
        await MemorySpace.#signUp(universe, MemorySpace.#handle, MemorySpace.user);
        const now = universe.environment.clock.now();

        // create an organization with the account of the space
        if (membership !== undefined) {
            await MemorySpace.#organize(universe, membership, person);
        }

        // create the shown space as the person, or as the universe where a member may not
        const caller = AccessContext.of(Caller.of(person), now);
        await MemorySpace.#mutate(
            universe,
            membership === undefined ? caller : universe.as(space, now),
            space.call("create", {
                ...space.target({
                    scope: MemorySpace.#accountOf(membership),
                    id: MemorySpace.space,
                }),
                name: MemorySpace.#handle,
                title: MemorySpace.#name,
            }),
        );

        // create the other space of their personal account
        await MemorySpace.#mutate(
            universe,
            caller,
            space.call("create", {
                ...space.target({ scope: MemorySpace.#personal, id: MemorySpace.#work }),
                name: "work",
                title: "Work",
            }),
        );
    }

    /** Make one call at the universe as a caller. */
    static async #mutate(
        universe: ObjectStore,
        caller: AccessContext,
        request: Call,
    ): Promise<void> {
        const id = RequestId.create(universe.environment);
        await universe.mutate(caller, { id, calls: [request] });
    }

    /** Create an organization with an account, and relate the person to it. */
    static async #organize(
        universe: ObjectStore,
        membership: ScenarioMembership,
        person: ViewContext["user"],
    ): Promise<void> {
        // create the organization
        const self = universe.as(organization);
        const id = MemorySpace.#organization;
        await MemorySpace.#mutate(
            universe,
            self,
            organization.call("create", {
                ...organization.target({ scope: Scope.universe.id, id }),
                name: MemorySpace.#name,
                handle: "initech",
                regionId: MemorySpace.#region.code,
            }),
        );

        // relate the person to it
        await MemorySpace.#mutate(
            universe,
            self,
            relationship.call("create", {
                object: organization.reference(Scope.universe.id, id),
                relation: membership,
                subject: person,
            }),
        );

        // create the account of the space
        await MemorySpace.#mutate(
            universe,
            self,
            account.call("create", {
                ...account.target({ scope: id, id: MemorySpace.#shared }),
                kind: "shared",
                handle: "initech-labs",
                name: MemorySpace.#name,
                region: Region.reference(MemorySpace.#region.code),
            }),
        );
    }

    /** Sign a person up by their handle. */
    static async #signUp(
        universe: ObjectStore,
        handle: string,
        id: Identifier<"user">,
    ): Promise<void> {
        // write the fixtures' name, mail, time zone and language
        const signed = {
            id,
            name: `${handle.charAt(0).toUpperCase()}${handle.slice(1)}`,
            email: `${handle}@example.test`,
            timeZone: MemorySpace.timeZone,
            locale: MemorySpace.locale,
        };
        const personal = { handle, region: MemorySpace.#region.code };
        const now = universe.environment.clock.now();
        await universe.database.commit(
            async (transaction) =>
                await Account.signUp(universe, transaction, signed, personal, now),
        );
    }

    /** Serve accounts, accreditations, organizations and spaces as the platform does. */
    static #accounts(keyring: LocalKeyring): readonly ObjectType[] {
        return [
            account.implement(accountServer),
            accreditation.implement(accreditationServer),
            organization.implement(organizationServer),
            space.implement(
                spaceServer({
                    installations: [],
                    entitlement: () => MemorySpace.#unentitled,
                    universe: MemorySpace.#origin,
                    keyring,
                }),
            ),
        ];
    }

    /** Pick the types the universe serves: its own, the published ones and those nested in them. */
    static #universal(objects: readonly ObjectType[]): ObjectType[] {
        return objects.filter((object) => {
            const parent = object.parent?.object;
            const published =
                parent === undefined || parent === "any" ? [object] : [object, parent];

            return (
                object.isGlobal ||
                object.scopes.length === 0 ||
                published.some((each) => Published.is(each) && Published.of(each).to === "universe")
            );
        });
    }

    /** Group object types by their package. */
    static #packages(objects: readonly ObjectType[]): ObjectPackage[] {
        const reachable = objects.map((object) => MemorySpace.#withoutServer(object));
        const byPackage = Map.groupBy(reachable, (object) => object.package.id);

        return [...byPackage.values()].map((types) =>
            Package.of(nth(types, 0).package, { objects: types }),
        );
    }

    /** Answer the methods whose work only the package's own server prepares as unavailable. */
    static #withoutServer(object: ObjectType): ObjectType {
        // leave a provisioned type without code, as a home without its provider does
        if (object.provisioned !== undefined) {
            return object;
        }

        // find the methods without the code of that work
        const missing = Object.entries(object.methods).filter(
            ([, method]) => method.prepared !== undefined && method.prepare === undefined,
        );
        if (missing.length === 0) {
            return object;
        }

        // refuse each as a machine does while the server is down
        const methods = missing.map(([name, { authorization }]) => {
            const refuse = async () =>
                await Promise.reject(
                    ObjectError.of(
                        "SERVER_UNAVAILABLE",
                        `server '${object.package.name}' is unavailable: a scenario's page cannot prepare '${object.name}.${name}'`,
                    ),
                );
            const authorize = authorization === "server" ? { authorize: refuse } : {};

            return [name, { ...authorize, prepare: refuse }] as const;
        });

        return object.implement({ methods: Object.fromEntries(methods) });
    }

    /** Declare the packages' tables, the account and space tables, and the followed ones. */
    static #declare(packages: readonly ObjectPackage[], follows: readonly ObjectType[]) {
        return ObjectStore.declare(packages, [account.table, space.table], follows);
    }

    /** Build a package's declaration reader once per package and object type set. */
    static #packageBuild(
        served: ObjectPackage,
        crypto: Environment["crypto"],
    ): Promise<BuildReader> {
        // key by package id, version, and sorted object type names
        const types = Object.keys(served.objects).toSorted().join(",");
        const key = `${served.id}@${served.version}:${types}`;
        let building = MemorySpace.#packageBuilds.get(key);
        if (building === undefined) {
            building = ObjectPackage.build(served, crypto).catch((error: unknown) => {
                MemorySpace.#packageBuilds.delete(key);
                throw error;
            });
            MemorySpace.#packageBuilds.set(key, building);
        }

        return building;
    }

    /** Open a scope's home servers, database and event log in memory. */
    static async #memory(
        scope: string,
        types: readonly ObjectType[],
        follow: Pick<ServerDefinition, "follows" | "shapes">,
        dependencies: () => Promise<readonly BuildReader[]>,
        environment: Environment,
        lifetime: MemoryLifetime,
        restored?: HomeSnapshot,
    ): Promise<{
        readonly servers: readonly PackageSource[];
        readonly events: EventStore;
        readonly callKey: CallKey;
        readonly ephemeral?: EphemeralStorage;
        readonly homeState: {
            readonly client: WasmClient;
            readonly keyringText: string;
        };
    }> {
        // open its keyring, reusing the snapshot's text when restoring
        const keyringText = restored?.keyringText ?? LocalKeyring.generate(environment);
        const keyring = await LocalKeyring.read(keyringText, environment);

        // serve the settings beside the types, with the revisions they record
        const settings: readonly ObjectType[] = Object.values(settingPackage.objects);
        const recorded = TrackedHistory.types([...settings, ...types]);
        const packages: readonly ObjectPackage[] = [
            settingPackage,
            ...MemorySpace.#packages(recorded.filter((type) => !settings.includes(type))),
        ];

        // serve at the universe the provisioned types that spaces replicate
        const served = packages.flatMap((each) => Object.values(each.objects));
        const replicated = served.filter(
            (type) => type.provisioned !== undefined && type.propagated !== undefined,
        );
        const implemented = [
            ...MemorySpace.#accounts(keyring),
            ...(objectServer.definition(undefined).objects ?? []),
            ...(scope === Scope.universe.id ? replicated : []),
        ];

        // serve with its code each other type that has one
        const coded = served.filter(
            (type) =>
                Object.keys(type.phases).length > 0 && !implemented.some((each) => each.same(type)),
        );

        // serve each package with its build, the first following the scope's rows
        const servers = await Promise.all(
            packages.map(async (each, index): Promise<PackageSource> => ({
                kind: "builtin",
                implementation: defineServer(each, {
                    types: [...implemented, ...coded].filter((type) =>
                        Object.values(each.objects).some((declared) => declared.same(type)),
                    ),
                    ...(index === 0 ? follow : {}),
                }),
                build: await MemorySpace.#packageBuild(each, environment.crypto),
                dependencies,
            })),
        );
        const declared = MemorySpace.#declare(packages, follow.follows ?? []);
        const stored = await WasmClient.memory(environment);
        if (restored !== undefined) {
            await stored.deserialize(restored.bytes);
        }
        const database = new SqliteDatabase(stored, declared, "embedded", "writer", {
            environment,
            name: "memory",
            images: MemorySpace.#images,
        });
        await database.migrate(declared.tables, { scope });
        lifetime.resources.defer(async () => stored.close());

        // key its sensitive columns
        const cipher = await AesColumnCipher.derive(keyring, environment.random);
        database.key(cipher);

        // log calls and events in memory
        const storage = new MemoryBlobStorage(environment.crypto);
        const blobs = new BlobStore({ storage, database, environment });
        const kinds = served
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
        const ephemeral = await EphemeralStorage.open(
            scope,
            served,
            database.tracker,
            async (tables) => {
                const client = await WasmClient.memory(environment);

                return new SqliteDatabase(client, tables, "embedded", "writer", {
                    environment,
                    name: "ephemeral",
                    images: MemorySpace.#images,
                });
            },
        );
        if (ephemeral !== undefined) {
            lifetime.resources.use(ephemeral);
        }

        return {
            servers,
            events,
            callKey: (crypto) => CallKey.of(keyring, crypto),
            homeState: { client: stored, keyringText },
            ...(ephemeral === undefined ? {} : { ephemeral }),
        };
    }

    /** Mount a view part in the space, with no clients. */
    static mount(
        membership: ScenarioMembership | undefined,
        environment: BrowserEnvironment,
        signal: AbortSignal,
    ): ViewMount {
        // read the space's person and locale
        const profile = { locale: MemorySpace.locale, timeZone: MemorySpace.timeZone };
        const person = principal.user.reference(Scope.universe.id, MemorySpace.user);

        return ViewMount.of({
            context: MemorySpace.#context(
                "main",
                MemorySpace.#accountOf(membership),
                profile,
                person,
                environment,
            ),
            clients: () => new Map(),
            signal,
        });
    }

    /** Place a person at a view of the page's app, in their language and time zone. */
    static #context(
        view: string,
        accountId: Identifier<"account">,
        profile: Pick<ViewContext, "locale" | "timeZone">,
        person: ViewContext["user"],
        environment: BrowserEnvironment,
    ): ViewContext {
        // read the app the page's origin has, Home for a page outside a space
        const { hostname } = new URL(environment.navigation.currentEntry.url);
        const [label = ""] = hostname.split(".");
        const name = InstallationOrigin.parse(label)?.name ?? HOME_INSTALLATION;

        return {
            installation: { id: MemorySpace.installation, name },
            space: MemorySpace.space,
            account: accountId,
            address: SCENARIO_ADDRESS,
            home: MemorySpace.#userHome,
            view,
            build: MemorySpace.#build,
            link: MemorySpace.#build,
            base: "",
            root: `/${view}`,
            universe: MemorySpace.#universe,
            pages: MemorySpace.#universe,
            catalogs: [],
            locale: profile.locale,
            timeZone: profile.timeZone,
            user: person,
            device: MemorySpace.#device,
        };
    }
}

/** What a memory space opens: its work, stopped first on close, then its resources. */
class MemoryLifetime {
    /** The resources, closed in reverse once the work stops. */
    readonly resources = new AsyncDisposableStack();
    /** The work, stopped before any resource closes. */
    readonly #tasks = TaskGroup.detached();
    /** The lifetimes opened within it, closed before it. */
    readonly #children = new Set<MemoryLifetime>();
    /** Its close, once started. */
    #closed: Promise<void> | undefined;

    /** Open a lifetime closed once a signal aborts, reporting a failed close. */
    static on(signal: AbortSignal): MemoryLifetime {
        const lifetime = new MemoryLifetime();
        signal.addEventListener("abort", () => void lifetime.close().catch(reportError), {
            once: true,
        });

        return lifetime;
    }

    /** Open a lifetime within this one, closed once a signal aborts or before this one closes. */
    child(signal: AbortSignal): MemoryLifetime {
        const child = MemoryLifetime.on(signal);
        this.#children.add(child);

        return child;
    }

    /** Run work until the lifetime closes, answering the signal it stops on. */
    run(work: (signal: AbortSignal) => Promise<void>): AbortSignal {
        this.#tasks.run(work);

        return this.#tasks.signal;
    }

    /** Open within the lifetime, which closes only once the opening ends. */
    async open<Value>(opening: () => Promise<Value>): Promise<Value> {
        // run the opening as the lifetime's work, handing its result or failure back
        const { promise, resolve, reject } = Promise.withResolvers<Value>();
        this.#tasks.run(async () => {
            await opening().then(resolve, reject);
        });

        return await promise;
    }

    /** Close the children, then stop the work, then close the resources in reverse. */
    async close(): Promise<void> {
        this.#closed ??= (async () => {
            // close what was opened within first, then stop the work, its failure reported by then
            await Promise.all([...this.#children].map(async (child) => await child.close()));
            await this.#tasks.close().catch(() => undefined);

            // close the resources the work used
            await this.resources.disposeAsync();
        })();

        await this.#closed;
    }
}

/** Show the theme and display of the view's root on each change. */
function Presentation(properties: Pick<MemoryViewProperties, "restyle">): JSX.Element {
    // follow the root's theme and display
    const theme = useTheme();
    const display = useDisplay();
    createEffect(
        () => [theme(), display()] as const,
        (values) => properties.restyle(...values),
    );

    return null;
}

/** Report whether the space runs a call without the package. */
function isOwnCall(name: string): boolean {
    return name === INSTALL_CALL || name === WRITE_CALL;
}

/** Report whether a call step's input references any binding name in `names`. */
function referencesAny(value: unknown, names: ReadonlySet<string>): boolean {
    if (names.size === 0 || value === null || value === undefined) {
        return false;
    } else if (typeof value === "string") {
        if (!value.startsWith("$")) {
            return false;
        }
        const raw = value.slice(1);
        const dot = raw.indexOf(".");
        const base = dot === -1 ? raw : raw.slice(0, dot);

        return names.has(base);
    } else if (Array.isArray(value)) {
        return value.some((entry) => referencesAny(entry, names));
    } else if (typeof value === "object") {
        return Object.values(value).some((entry) => referencesAny(entry, names));
    }

    return false;
}
