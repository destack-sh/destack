import { type Environment, MemoryWebSocket } from "@destack/environment";
import { AccessContext, Authorization, Caller, type Creation, principal } from "@destack/access";
import { account, claim, space, User } from "@destack/account/object";
import { MemoryBucket } from "@destack/bucket";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import { LocalKeyring } from "@destack/identity";
import objectPackage from "@destack/object/package";
import {
    EphemeralStorage,
    implementPackage,
    type ObjectPackage,
    ObjectStore,
    type PackageImplementation,
    RemoteStore,
} from "@destack/object/server";
import { PackageVersion } from "@destack/package";
import settingPackage from "@destack/setting/package";
import { WasmClient } from "@destack/db/browser";
import { SqliteDatabase } from "@destack/db/sqlite";
import { call, CallKey, CallStep, ObjectType, Package } from "@destack/object";
import { ObjectConnection, ObjectRemote, type Signer } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Digest, type JsonValue, nth, present } from "@destack/schema";
import { setting } from "@destack/setting/object";
import { type ObjectReference, ReplicaSet, Scope, Subject } from "@destack/sync";
import { CONTEXT_SCOPES, EXAMPLE_ADDRESS, type ViewContext } from "../declare/context.ts";
import type { View } from "../declare/view.ts";
import { type Component, type JSX, createComponent } from "../solid/component.ts";
import { Loading } from "../solid/flow.ts";
import { createMemo, onCleanup } from "../solid/reactive.ts";
import { useEnvironment, type ViewMount, ViewMountContext } from "../page/context.ts";
import { type ActionRegistry, useActions } from "../page/action.ts";
import type { ActionDeclaration } from "../palette/keybinding.ts";

/** The sample space a sample view opens in. */
const SAMPLE_SPACE = "space-01996ab0-0000-7000-8000-00000000e001";

/** The sample person's home. */
const SAMPLE_HOME = "space-01996ab0-0000-7000-8000-00000000e002";

/** The sample universe's origin, the platform's own. */
const SAMPLE_UNIVERSE = "https://destack.app";

/** The image of the sample page's build: the SHA-256 digest of no bytes. */
const SAMPLE_BUILD = Digest.parse(
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
);

/** The account of the sample space. */
const SAMPLE_ACCOUNT = "account-01996ab0-0000-7000-8000-00000000e003";

/** The sample person. */
const SAMPLE_USER = "user-01996ab0-0000-7000-8000-00000000e004";

/** The installation serving the sample view. */
const SAMPLE_INSTALLATION = "installation-01996ab0-0000-7000-8000-00000000e005";

/** The address of the sample space's packages, which never answer. */
const OFFLINE = { url: "https://sample.invalid", fetch: () => new Promise<Response>(() => {}) };

/** What a sample view renders. */
interface ViewSampleProperties {
    /** The view to render. */
    readonly view: View;
    /** The object types of the packages the view opens, which its scopes' homes serve. */
    readonly objects: readonly ObjectType[];
    /** The calls made in its scopes once they open, each the person's own local change. */
    readonly calls: readonly CallStep[];
    /** The actions its package declares, offered on the types it opens. */
    readonly actions: readonly ActionDeclaration[];
}

/** Render a view offline over its scopes, each in memory, after the calls its scenario makes. */
export function ViewSample(properties: ViewSampleProperties): JSX.Element {
    // open the scopes and load the view's component as the world's work, closing the scopes on unmount
    const environment = useEnvironment();
    const actions = useActions();
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const opened = createMemo(() =>
        environment.scheduler.task(() =>
            openSample(properties, actions, environment, closing.signal),
        ),
    );

    return createComponent(Loading, {
        get children() {
            const { component, mount } = opened();

            return createComponent(ViewMountContext, {
                value: mount,
                get children() {
                    return createComponent(component, {});
                },
            });
        },
    });
}

/** Open a view's scopes in memory and load its component. */
async function openSample(
    properties: ViewSampleProperties,
    actions: ActionRegistry,
    environment: Environment,
    signal: AbortSignal,
): Promise<{ readonly component: Component; readonly mount: ViewMount }> {
    // name the sample person in the sample space
    const { view } = properties;
    const context: ViewContext = {
        installation: SAMPLE_INSTALLATION,
        space: SAMPLE_SPACE,
        account: SAMPLE_ACCOUNT,
        address: EXAMPLE_ADDRESS,
        home: SAMPLE_HOME,
        view: view.name,
        build: SAMPLE_BUILD,
        base: "",
        universe: SAMPLE_UNIVERSE,
        catalogs: [],
        user: principal.user.reference(Scope.universe.id, SAMPLE_USER),
    };

    // home the universe with the person's scope and settings, which the view's components read and write
    const lifetime = disposedOn(signal);
    const home = await openUniverse(context.user, properties.objects, environment, lifetime);
    const clients = new Map<string, DeviceReplica>([
        [
            context.user.id,
            await openReplica(home, context.user.id, [setting], context.user, lifetime),
        ],
    ]);

    // open each scope the context opens: its home, and the person's replica of it
    const homes = new Map<string, ObjectStore>();
    const types = new Map<string, readonly ObjectType[]>();
    for (const name of CONTEXT_SCOPES) {
        const lives = name === "account" ? account : space;
        const scope = context[name];
        const opened = properties.objects.filter((object) => object.livesInType(lives));
        if (scope !== undefined && opened.length > 0) {
            const store = await openScope(scope, lives, opened, home, context.user, lifetime);
            homes.set(scope, store);
            clients.set(scope, await openReplica(store, scope, opened, context.user, lifetime));
            types.set(scope, opened);
        }
    }

    // make each call at the home of the scope holding its type as the sample person, binding its answer
    const outputs = new Map<string, JsonValue[]>();
    for (const step of properties.calls) {
        const { type, method } = CallStep.target(step.call);
        const [scope, object] = present(
            [...types].flatMap(([key, opened]) => {
                const found = opened.find((each) => each.name === type);
                return found === undefined ? [] : [[key, found] as const];
            })[0],
            `the scope of view '${view.name}' holding '${type}'`,
        );
        const input = CallStep.input(step.input, outputs, () => context.user);
        const store = present(homes.get(scope), `the home of scope '${scope}'`);
        const remote = ObjectRemote.signed(store.remote, signerOf(context.user));
        const answer = await ObjectRemote.run(remote, object, method, input, scope, environment);
        const output = CallStep.output(object, answer);
        if (step.bind !== undefined) {
            outputs.set(step.bind, [...(outputs.get(step.bind) ?? []), output]);
        }
    }

    // offer the package's actions and the keyed actions on the view's types until it closes
    for (const declaration of properties.actions) {
        const action = view.action(declaration);
        if (action !== undefined) {
            signal.addEventListener("abort", actions.offer(action), { once: true });
        }
    }
    for (const bound of view.bound()) {
        signal.addEventListener("abort", actions.offer(bound), { once: true });
    }
    actions.attach({ clients, scope: SAMPLE_SPACE });

    // mount the declared packages offline beside the scopes
    const packages = new Map(view.packages.map((handle) => [handle.id, OFFLINE]));
    const { FALLBACKS } = await import("../page/fallback.tsx");
    const component = await view.load(FALLBACKS);

    return {
        component,
        mount: {
            context,
            clients: () => clients,
            signal,
            open: async (scope, closing) => {
                // open a scope the view reaches later: the universe at its home, another space at a new home
                const opened = properties.objects.filter((object) => object.livesInType(space));
                const reached = disposedOn(closing);
                const store =
                    scope === Scope.universe.id
                        ? home
                        : await openScope(scope, space, opened, home, context.user, reached);

                return await openReplica(store, scope, opened, context.user, reached);
            },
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
            instruments: null,
        },
    };
}

/** Open the home of a scope born owned by the person, following the universe's home. */
async function openScope(
    scope: string,
    lives: ObjectType,
    objects: readonly ObjectType[],
    home: ObjectStore,
    caller: ViewContext["user"],
    lifetime: AsyncDisposableStack,
): Promise<ObjectStore> {
    // create the scope at the universe's home, owned by the person
    const { environment } = home;
    const reference = lives.reference(Scope.universe.id, scope);
    await createScope(home, reference, { owner: caller });

    // receive the scope at its home, following its chain from the universe's home in process
    const memory = await openMemory(packagesOf(objects), environment, lifetime);
    const principalOf = Subject.parse(reference);
    const store = await ObjectStore.memory(reference, {
        ...memory,
        policies: [account, space],
        chain: async () => ({ kind: "home", parent: Scope.universe.id }),
        publisher: () => home.source.publisher(principalOf),
        directory: { claim, home: RemoteStore.served(home, principalOf) },
        origin: { package: PackageVersion.of(objectPackage) },
        principal: principalOf,
        environment,
    });
    const signal = runUntilDisposed(lifetime, (running) => store.run(running));

    // wait until the universe's rows arrive, the person's ownership among them
    const head = await home.database.log.position();
    await new ReplicaSet(store.database).wait(Scope.universe.id, head, signal);

    return store;
}

/** Group object types into a handle per package declaring them, which a home serves. */
function packagesOf(objects: readonly ObjectType[]): ObjectPackage[] {
    const byPackage = Map.groupBy(objects, (object) => object.package.id);

    return [...byPackage.values()].map((types) =>
        Package.of(nth(types, 0).package, { objects: types }),
    );
}

/** Open the universe's home in memory, homing the person's scope with their settings. */
async function openUniverse(
    person: ViewContext["user"],
    objects: readonly ObjectType[],
    environment: Environment,
    lifetime: AsyncDisposableStack,
): Promise<ObjectStore> {
    // serve the settings, the names the sample claims and the view's types, as the universe serves every published type
    const served = objects.filter((object) => object.package.id !== settingPackage.id);
    const memory = await openMemory(
        [settingPackage, ...packagesOf([claim, ...served])],
        environment,
        lifetime,
    );
    const home = await ObjectStore.memory(Scope.universe, {
        ...memory,
        directory: { claim },
        policies: [account, space],
        chain: async () => undefined,
        origin: { package: PackageVersion.of(objectPackage) },
        principal: Scope.universe,
        environment,
    });

    // create the person's scope as a person is born, owned by themselves
    await createScope(home, person, User.creation(Subject.parse(person)));

    return home;
}

/** Create a scope at the universe's home as the universe's principal, with its first access. */
async function createScope(
    home: ObjectStore,
    reference: ObjectReference,
    creation: Creation,
): Promise<void> {
    await home.database.commit(async (transaction) => {
        const authorization = new Authorization(
            home.authorizer,
            transaction,
            () => AccessContext.of(Caller.of(home.principal), home.environment.clock.now()),
            home.environment,
        );
        await authorization.create(reference, creation);
    });
}

/** Open a home's servers, database and event log in memory, closed with its lifetime. */
async function openMemory(
    packages: readonly ObjectPackage[],
    environment: Environment,
    lifetime: AsyncDisposableStack,
): Promise<{
    readonly servers: readonly PackageImplementation[];
    readonly database: SqliteDatabase;
    readonly events: EventStore;
    readonly callKey: CallKey;
    readonly ephemeral?: EphemeralStorage;
}> {
    // migrate the database in memory, as the core and the packages declare it, with the scope types' rows
    const servers = packages.map((each) => implementPackage(each, {}));
    const declared = ObjectStore.declare(servers, [account.table, space.table]);
    const stored = await WasmClient.memory(environment);
    const database = new SqliteDatabase(stored, declared, "embedded", "writer", {
        environment,
        name: "memory",
    });
    await database.migrate(declared.tables);
    lifetime.defer(async () => stored.close());

    // log its calls and events in memory once per kind, sealing personal values under a new keyring
    const bucket = new MemoryBucket(environment);
    const keyring = await LocalKeyring.read(LocalKeyring.generate(environment), environment);
    const kinds = servers
        .flatMap((each) => Object.values(each.package.objects))
        .filter((type) => type.storage === "events")
        .map((type) => type.eventKind());
    const events = new EventStore({
        database,
        kinds: [...new Map([call.eventKind(), ...kinds].map((kind) => [kind.key, kind])).values()],
        files: () => bucket,
        personal: new DatabasePersonalKeyring(database, keyring, environment),
        environment,
    });

    // keep the ephemeral types' rows in a database of their own, as a host does
    const objects = servers.flatMap((each) => Object.values(each.package.objects));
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
        database,
        events,
        callKey: (crypto) => CallKey.of(keyring, crypto),
        ...(ephemeral === undefined ? {} : { ephemeral }),
    };
}

/** Open the person's replica of a home's objects in memory, calling and following it in process. */
async function openReplica(
    store: ObjectStore,
    scope: string,
    objects: readonly ObjectType[],
    caller: ViewContext["user"],
    lifetime: AsyncDisposableStack,
): Promise<DeviceReplica> {
    // keep the replica's database in memory
    const { environment } = store;
    const named = ObjectType.keyed(objects);
    const replicated = await WasmClient.memory(environment);
    const local = new SqliteDatabase(
        replicated,
        DeviceReplica.tables(named),
        "embedded",
        "writer",
        { environment, name: "replica" },
    );

    // close the replica's database once the replica closes
    lifetime.defer(async () => replicated.close());

    // follow the home until the replica's lifetime ends, then close it
    const client = await DeviceReplica.open({
        database: local,
        objects: named,
        scope,
        caller,
        environment,
        remote: ObjectRemote.signed(store.remote, signerOf(caller)),
    });
    lifetime.defer(async () => client.$close());
    runUntilDisposed(lifetime, (running) => client.$run(running));

    return client;
}

/** Collect what opens until a signal aborts, disposing it in reverse once it does. */
function disposedOn(signal: AbortSignal): AsyncDisposableStack {
    // dispose the latest opened first, reporting a failed disposal
    const lifetime = new AsyncDisposableStack();
    signal.addEventListener("abort", () => void lifetime.disposeAsync().catch(reportError), {
        once: true,
    });

    return lifetime;
}

/** Run work until a lifetime disposes it, waiting for the work to stop, and answer its signal. */
function runUntilDisposed(
    lifetime: AsyncDisposableStack,
    run: (signal: AbortSignal) => Promise<void>,
): AbortSignal {
    // stop the work first as the lifetime ends, before what it uses closes
    const running = new AbortController();
    const ran = run(running.signal).catch(reportError);
    lifetime.defer(async () => {
        running.abort();
        await ran;
    });

    return running.signal;
}

/** Sign as a person alone, without actors or grants. */
function signerOf(person: ViewContext["user"]): Signer {
    return { subject: person, actors: [], grants: [] };
}
