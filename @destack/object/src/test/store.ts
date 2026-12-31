import { testSimulation, worldTelemetry } from "./world.ts";
import type { Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import {
    anyone,
    type Authentication,
    Caller,
    type Contact,
    Grant,
    principal,
    universe,
} from "@destack/access";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { TestAccess } from "@destack/access/test";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { TestDatabase } from "@destack/db/test";
import { Clock, type Environment, TaskGroup } from "@destack/environment";
import { Simulation, SimulatedScheduler } from "@destack/environment/simulation";
import { PackageVersion, PackageId } from "@destack/package";
import { ResourceContext } from "@destack/resource/context";
import { Identifier, present } from "@destack/schema";
import {
    type ObjectReference,
    ObjectTypeReference,
    Scope,
    Subject,
    type Publisher,
} from "@destack/sync";
import { ObjectType } from "../object/object.ts";
import { type DeviceClient, DeviceReplica } from "../device/replica.ts";
import type { ObjectHandler } from "../declare/handler.ts";
import { Package } from "../declare/package.ts";
import { Health } from "../server/health.ts";
import { type PackageHandler, Server } from "../server/http.ts";
import {
    defineServer,
    type PackageServer,
    type PackageSource,
    type ObjectPackage,
} from "../server/implementation.ts";
import objectServer from "../server/package.ts";
import { testLocal } from "./server.ts";
import { EphemeralStorage } from "../server/ephemeral.ts";
import { TrackedHistory } from "../server/tracked.ts";
import type { TestTelemetry } from "@destack/telemetry/test";
import { ObjectStore } from "../server/store.ts";
import type { ObjectHandlerClient } from "../handler/client.ts";
import objectPackage from "../package.ts";
import { TestBearer } from "./bearer.ts";
import { TestCaller, type TestScope } from "./caller.ts";
import { ObjectConnectionHost } from "../server/connection.ts";
import type { SocketHost } from "../workload/socket.ts";
import { testCallKey } from "./context.ts";
import { testEvents } from "./events.ts";
import { MEMBER_ROLE, VISITOR_ROLE } from "./space.ts";

/** How long a closing test server drains its requests, in milliseconds: far above a test call's. */
const DRAIN_MILLISECONDS = 1000;

/** The node the test store runs as in its world unless its test names another. */
const WORLD_NODE = "store";

/** Authenticate a request to a served package, absent for no one. */
export type TestAuthenticate = (
    request: Request,
    audience: PackageId,
) => Promise<Authentication | undefined>;

/** A test caller of a served package: who calls, which package, and whether just stepped up. */
export interface TestSigner {
    /** The calling subject. */
    readonly subject: Subject;
    /** The actors the subject's grants delegate to, the last one sending the call. */
    readonly actors: readonly Subject[];
    /** The package called. */
    readonly audience: PackageId;
    /** Whether the subject authenticated with a second factor just before the call. */
    readonly isSteppedUp: boolean;
}

/** How a test host's callers prove who they are: the requests subjects send, and their reading. */
export interface TestCredential {
    /** Sign a request as a caller of a package. */
    readonly sign: (request: Request, signer: TestSigner) => Promise<Request>;
    /** Authenticate a request to a served package, absent for no one. */
    readonly authenticate: TestAuthenticate;
}

/** What a test store serves: its packages, its host's tables, its world and its space. */
export interface TestObjectStoreOptions {
    /** The packages it serves: as declared, as implemented, or as served. */
    readonly packages: readonly (ObjectPackage | PackageServer | PackageSource)[];
    /** The code of the types of its declared packages, none by default. */
    readonly handlers?: readonly ObjectHandler[];
    /** The tables its host stores beside them. */
    readonly tables?: readonly Table[];
    /** The simulated world it runs in and drives, its own paused at a fixed start by default. */
    readonly simulation?: Simulation;
    /** The node it runs as in its world, `store` by default. */
    readonly node?: string;
    /** Its database's name in its world's images, none when it is never imaged. */
    readonly mount?: string;
    /** The scope it serves, a new space by default. */
    readonly scope?: ObjectReference;
    /** The further scopes it serves at the universe, each its own owner, such as people's. */
    readonly scopes?: readonly ObjectReference[];
    /** Whether anyone may read the scope, public by default. */
    readonly visibility?: "public" | "private";
    /** The subjects owning the scope beside itself, as its creation binds them. */
    readonly owners?: readonly Subject[];
    /** The groups each user's credential vouches for, by user. */
    readonly groups?: ReadonlyMap<string, readonly Subject[]>;
    /** The verified contacts, by user. */
    readonly contacts?: ReadonlyMap<string, readonly Contact[]>;
    /** Open the publisher toward a followed scope's home, none by default. */
    readonly publisher?: (scope: string) => Publisher;
    /** Open the release of a package a scope runs, none by default. */
    readonly release?: ObjectStore["release"];
    /** The installations whose packages run here without a workload, none by default. */
    readonly handlerClients?: readonly ObjectHandlerClient[];
    /** Report whether an installation answers approvals for its person, none by default. */
    readonly canApprove?: ObjectStore["canApprove"];
}

/** An object store serving packages in one space over a test database, called as its users. */
export class TestObjectStore implements TestScope, AsyncDisposable {
    /** The store. */
    readonly store: ObjectStore;
    /** The scope it serves. */
    readonly scope: string;
    /** The server of each package. */
    readonly #servers = new Map<PackageId, Server>();
    /** The handler each server serves. */
    readonly #handlers = new WeakMap<Server, PackageHandler>();
    /** The connections' sockets, kept in this process. */
    readonly #sockets: ObjectConnectionHost;
    /** The replaced servers still draining. */
    readonly #draining = new Set<Promise<void>>();
    /** How its callers prove who they are. */
    readonly #credential: TestCredential;
    /** What disposal closes: the servers, and the databases the test store opened. */
    readonly #disposables: AsyncDisposableStack;
    /** The scopes the servers serve, every scope when absent, as the universe's store does. */
    readonly #scopes: readonly string[] | undefined;
    /** The world's captured failures, which disposal refuses untaken. */
    readonly telemetry: TestTelemetry;
    /** Aborts the store's loop. */
    readonly #stopping = new AbortController();
    /** The store's running loop. */
    readonly #running: Promise<void>;

    /** The world it runs in, its store's environment. */
    get environment(): Environment {
        return this.store.environment;
    }

    /** The simulation running its world. */
    get simulation(): Simulation {
        return present(SimulatedScheduler.of(this.environment).world, "the store's world");
    }

    /** Create a test store over its database and servers. */
    private constructor(
        store: ObjectStore,
        credential: TestCredential,
        run: {
            readonly disposables: AsyncDisposableStack;
            readonly scopes: readonly string[] | undefined;
        },
    ) {
        // store the store, its scope, its callers' credential, how its servers serve and what disposal closes
        this.store = store;
        this.scope = store.scope;
        this.#credential = credential;
        this.#disposables = run.disposables;
        this.#scopes = run.scopes;
        this.telemetry = worldTelemetry(store.environment);

        // keep the connections' sockets in this process, as a machine's listener does
        this.#sockets = new ObjectConnectionHost(store.environment.telemetry);

        // run the store's jobs, failing the world once the loop fails
        this.#running = store.run(this.#stopping.signal).catch((error: unknown) => {
            if (error !== this.#stopping.signal.reason) {
                this.#fail(error);
            }
        });

        // refuse the failures no test took last, after closing the servers and the loop first on disposal
        this.#disposables.defer(() => this.telemetry[Symbol.dispose]());
        this.#disposables.defer(async () => {
            await this.stopControllers();
            await Promise.all([...this.#servers.values()].map((server) => server.close()));
            await Promise.all(this.#draining);
        });
    }

    /** Fail the world on a failure of the store's own loop or servers. */
    #fail(error: unknown): void {
        SimulatedScheduler.of(this.environment).fail(error);
    }

    /** Serve installed package sources as a host applies them, closing the dropped ones. */
    apply(servers: readonly PackageSource[]): void {
        this.serve(this.store.apply(servers, this.store.handlerClients));
    }

    /** Serve another set of a store's handlers, draining the replaced servers. */
    serve(handlers: readonly PackageHandler[]): void {
        // take out the servers of packages no longer served or served by another handler
        const replaced = [...this.#servers].filter(
            ([, server]) => !handlers.includes(present(this.#handlers.get(server), "a handler")),
        );
        for (const [packageId] of replaced) {
            this.#servers.delete(packageId);
        }

        // serve the added and changed packages
        for (const handler of handlers.filter((each) => !this.#servers.has(each.package.id))) {
            this.#start(handler);
        }

        // drain the replaced servers beside the call, which may run the caller's own controller
        for (const [, server] of replaced) {
            const draining = server.close().catch((error: unknown) => this.#fail(error));
            this.#draining.add(draining);
            draining.then(() => this.#draining.delete(draining)).catch(reportError);
        }
    }

    /** Start the server of a package's handler. */
    #start(handler: PackageHandler): void {
        // start the server, keeping its connections' sockets in this process
        const server = Server.start({
            environment: this.store.environment,
            ...handler,
            // serve the store's scopes, or every scope as the universe's store does
            ...(this.#scopes === undefined ? {} : { scopes: this.#scopes }),
            resources: new ResourceContext(),
            health: new Health(handler.package.name, this.store.environment.telemetry),
            drainTimeout: DRAIN_MILLISECONDS,
            sockets: this.#sockets.sockets,
            // add no host requirement, as a host serving no machines or installations
            authorizeMachine: async () => {},
            authenticate: (request) => this.#credential.authenticate(request, handler.package.id),
        });
        this.#servers.set(handler.package.id, server);
        this.#sockets.serve(handler.package.id, server);
        this.#handlers.set(server, handler);
    }

    /** The object types the store serves by their reference's key, each with its package. */
    get #types(): ReadonlyMap<string, { readonly type: ObjectType; readonly handle: Package }> {
        return new Map(
            this.store.packages.flatMap((handler) =>
                Object.values(handler.package.objects)
                    .filter((declared): declared is ObjectType => declared instanceof ObjectType)
                    .map((type) => [
                        ObjectTypeReference.key(type.typeReference),
                        { type, handle: handler.package },
                    ]),
            ),
        );
    }

    /** Serve packages in a scope, a new space by default, over a database derived from them. */
    static async open(options: TestObjectStoreOptions): Promise<TestObjectStore> {
        // take the test's world, else open one paused at a fixed start
        const simulation = options.simulation ?? testSimulation();
        const disposables = new AsyncDisposableStack();
        const environment = simulation.environment(options.node ?? WORLD_NODE);
        try {
            // open the store in its world
            return await TestObjectStore.#open(options, environment, disposables);
        } catch (error) {
            await disposables.disposeAsync();
            throw error;
        }
    }

    /** Serve packages in a world, closing with a lifetime. */
    static async #open(
        options: TestObjectStoreOptions,
        environment: Environment,
        disposables: AsyncDisposableStack,
    ): Promise<TestObjectStore> {
        // serve each package as bound, else as local code, implemented or declared without code
        const { handlers = [] } = options;
        const sources = options.packages.map((each) => {
            // take a package as bound, or as implemented
            if ("kind" in each) {
                return each;
            } else if ("definition" in each) {
                return testLocal(each);
            }

            // attach the code of a declared package's types, object's own among them
            const types = Object.values(each.objects);
            const own = objectServer.definition(undefined).objects ?? [];

            return testLocal(
                defineServer(each, {
                    handlers: handlers.filter(({ object }) =>
                        types.some((type) => type.same(object)),
                    ),
                    types: own.filter((served) => types.some((type) => type.same(served))),
                }),
            );
        });

        // serve the revisions that the types record
        const served = sources.flatMap((each) =>
            Object.values(each.implementation.package.objects),
        );
        const added = TrackedHistory.types(served).filter((type) => !served.includes(type));
        const servers = [
            ...sources,
            ...(added.length === 0
                ? []
                : [testLocal(defineServer(Package.of(objectPackage, { objects: added }), {}))]),
        ];
        const implementations = servers.map((each) => each.implementation);

        // derive and migrate the database from the core and served packages and their follows, in the store's world
        const declared = ObjectStore.declare(
            implementations.map((each) => each.package),
            options.tables ?? [],
            [],
        );
        const storage =
            options.mount === undefined
                ? await TestDatabase.create(declared, { isMigrated: true, environment })
                : await TestDatabase.open(declared, {
                      simulation: present(options.simulation, "the world of an imaged store"),
                      mount: options.mount,
                      environment,
                  });

        // take the store's scope
        const scope =
            options.scope ??
            principal.space.reference(Scope.universe.id, Identifier.create("space", environment));

        // store the served ephemeral types in memory, as a host does, failing the test on a lost write
        const ephemeral = await EphemeralStorage.open(
            scope.id,
            implementations.flatMap((each) => Object.values(each.package.objects)),
            storage.database.tracker,
            (tables) => connectBunSqlite(":memory:", tables, { environment }),
        );

        // serve the packages through one store as the scope, or as the universe a user's scope lives at, the scope's row written
        const store = await ObjectStore.memory(scope, {
            servers,
            chain: async () => undefined,
            origin: { package: PackageVersion.of(objectPackage) },
            principal: principal.user.is(scope)
                ? universe.reference(Scope.universe.id, Scope.universe.id)
                : Subject.parse(scope),
            callKey: testCallKey,
            events: await testEvents(
                storage.database,
                environment,
                implementations
                    .flatMap((each) => Object.values(each.package.objects))
                    .filter((type) => type.storage === "events")
                    .map((type) => type.eventKind()),
            ),
            ...(ephemeral === undefined ? {} : { ephemeral }),
            ...(options.publisher === undefined ? {} : { publisher: options.publisher }),
            ...(options.release === undefined ? {} : { release: options.release }),
            ...(options.canApprove === undefined ? {} : { canApprove: options.canApprove }),
            ...(options.handlerClients === undefined
                ? {}
                : { handlerClients: options.handlerClients }),
            environment,
        });

        // open the store's born scope to its owners and the further scopes as their own, unless restored with them
        const isRestored =
            options.mount !== undefined &&
            options.simulation?.restored(options.mount) !== undefined;
        if (!isRestored) {
            await TestObjectStore.#openScope(
                store,
                scope,
                options.visibility ?? "public",
                options.owners ?? [],
                "born",
            );
            for (const further of options.scopes ?? []) {
                await TestObjectStore.#openScope(store, further, "private", [], "replicated");
            }
        }

        // serve it, closing the ephemeral and durable databases after the servers
        disposables.defer(() => storage.close());
        if (ephemeral !== undefined) {
            disposables.use(ephemeral);
        }

        return TestObjectStore.#serve(
            store,
            store.packages,
            TestObjectStore.#bearers(store, options),
            { disposables },
        );
    }

    /** Serve an existing store's packages over HTTP to bearer users, leaving its databases open. */
    static serve(
        store: ObjectStore,
        options: {
            /** The groups each user's credential vouches for, by user. */
            readonly groups?: ReadonlyMap<string, readonly Subject[]>;
            /** The handlers to serve, such as a host's with verifiers, the store's by default. */
            readonly packages?: readonly PackageHandler[];
            /** How callers prove who they are, as a host checks it, test bearers by default. */
            readonly credential?: TestCredential;
            /** The scopes the servers serve, its own first, the store's alone by default. */
            readonly scopes?: readonly string[];
        } = {},
    ): TestObjectStore {
        return TestObjectStore.#serve(
            store,
            options.packages ?? store.packages,
            options.credential ?? TestObjectStore.#bearers(store, options),
            {
                disposables: new AsyncDisposableStack(),
                ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
            },
        );
    }

    /** Serve a store's packages to the users its requests name, running its controllers. */
    static #serve(
        store: ObjectStore,
        packages: readonly PackageHandler[],
        credential: TestCredential,
        run: {
            readonly disposables: AsyncDisposableStack;
            readonly scopes?: readonly string[];
        },
    ): TestObjectStore {
        // start one server per package, closed first on disposal
        const served = new TestObjectStore(store, credential, {
            disposables: run.disposables,
            scopes: run.scopes ?? (store.scope === Scope.universe.id ? undefined : [store.scope]),
        });
        for (const handler of packages) {
            served.#start(handler);
        }

        return served;
    }

    /** Sign and authenticate test callers for a store's packages. */
    static #bearers(
        store: ObjectStore,
        {
            groups = new Map(),
            contacts = new Map(),
        }: Pick<TestObjectStoreOptions, "groups" | "contacts">,
    ): TestCredential {
        return {
            sign: async (request, { subject, actors, isSteppedUp, audience }) => {
                const headers = new Headers(request.headers);
                for (const [name, value] of Object.entries(
                    TestBearer.headers(subject, actors, isSteppedUp, audience),
                )) {
                    headers.set(name, value);
                }

                return new Request(request, { headers });
            },
            authenticate: async (request, audience) => {
                // authenticate the bearer's subject
                const now = store.clock.now();
                const authentication = TestObjectStore.#authenticate(request, {
                    audience: TestBearer.audience(request, audience),
                    scope: store.scope,
                    groups,
                    contacts,
                    now,
                });
                const actors = TestBearer.actors(request);
                if (authentication === undefined || actors.length === 0) {
                    return authentication;
                }

                // act through the grants the store holds from the subject to its actors
                const { subject } = authentication.caller;
                const snapshot = store.database.snapshot();
                const caller = await Grant.chain(snapshot, { subject, actors }, now);

                return { ...authentication, caller };
            },
        };
    }

    /** Read the host with the sockets its servers accept. */
    host(): SocketHost {
        return this.#sockets.host;
    }

    /** Sign a request as a caller of a package with the callers' credential. */
    sign(request: Request, signer: TestSigner): Promise<Request> {
        return this.#credential.sign(request, signer);
    }

    /** The store's database. */
    get database(): DatabaseConnection {
        return this.store.database;
    }

    /** Call the store as a subject, or by an identifier whose type names its principal kind. */
    as(caller: string | Subject): TestCaller {
        return new TestCaller(this, caller);
    }

    /** The clock the store runs at. */
    get clock(): Clock {
        return this.store.clock;
    }

    /** Read the server of a package the store serves. */
    server(handle: Package): Server {
        // refuse a package the store serves no server of
        const server = this.#servers.get(handle.id);
        if (server === undefined) {
            throw new TypeError(`the test store serves no package '${handle.name}'`);
        }

        return server;
    }

    /** Read a served object type with its package, absent for a type served nowhere. */
    type(
        reference: ObjectTypeReference,
    ): { readonly type: ObjectType; readonly handle: Package } | undefined {
        return this.#types.get(ObjectTypeReference.key(reference));
    }

    /** Read the one served object type of a name with its package, refusing a shared name. */
    named(name: string): { readonly type: ObjectType; readonly handle: Package } | undefined {
        const found = [...this.#types.values()].filter((each) => each.type.name === name);
        if (found.length > 1) {
            throw new TypeError(`two packages the test store serves declare '${name}'`);
        }

        return found[0];
    }

    /** Wait until every server serves, its readiness met, failing on the first reported failure. */
    async ready(): Promise<void> {
        const servers = [...this.#servers.values()];
        const ready = Promise.all(servers.map((server) => server.ready()));
        await Promise.race([ready, SimulatedScheduler.of(this.environment).failed]);
    }

    /** Stop the store's loop at once, while the servers serve their requests until they drain. */
    async stopControllers(): Promise<void> {
        this.#stopping.abort();
        await this.#running;
    }

    /** Replicate a scope's objects to a device as a caller, ready once its access rows arrive. */
    async replicate<const Objects extends Readonly<Record<string, ObjectType>>>(
        objects: Objects,
        options: {
            /** The scope replicated. */
            readonly scope: string;
            /** The caller the device replicates as. */
            readonly caller: ObjectReference;
            /** The device, a new one by default. */
            readonly device?: Identifier<"device">;
            /** Its database's name in the world's images, none when it is never imaged. */
            readonly mount?: string;
        },
    ): Promise<DeviceClient<Objects>> {
        // connect to the package serving the objects
        const { scope, caller } = options;
        const [first] = Object.values(objects);
        const served = this.type(present(first, "an object type to replicate").typeReference);
        const handle = present(served, "the package serving the replicated objects").handle;

        // keep the scope's objects in a local database, copied from the world's image when it has one
        const { environment, simulation } = this;
        const { mount } = options;
        const tables = DeviceReplica.tables(objects);
        const sqlite = { environment, dialect: "sqlite", isMigrated: false } as const;
        const isRestored = mount !== undefined && simulation.restored(mount) !== undefined;
        const storage =
            mount === undefined
                ? await TestDatabase.create(tables, sqlite)
                : await TestDatabase.open(tables, { ...sqlite, simulation, mount });
        this.defer(async () => storage.close());
        const local = storage.database;

        // migrate a new database as the scope's replica
        if (!isRestored) {
            await DeviceReplica.migrate(local, scope, objects);
        }
        const device = options.device ?? Identifier.create("device", environment);
        const replica = await DeviceReplica.open({
            environment,
            database: local,
            objects,
            scope,
            caller,
            device: principal.device.reference(Scope.universe.id, device),
            remote: this.as(caller).connect(handle, { scope }),
        });

        // run the replica until the store closes
        const controller = new AbortController();
        const tasks = new TaskGroup(controller.signal);
        tasks.run((signal) => replica.$run(signal));
        this.defer(async () => {
            controller.abort();
            await tasks.join();
            await replica.$close();
        });

        // wait until the scope's access rows arrive, as reading its chain requires
        await replica.$ready;

        return replica;
    }

    /** Run a cleanup once the store closes, before its servers and databases close. */
    defer(cleanup: () => Promise<void>): void {
        this.#disposables.defer(cleanup);
    }

    /** Close the servers, then the databases the test store opened, waiting on the world. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.simulation.wait(this.#disposables.disposeAsync());
    }

    /** Authenticate the subject of a test bearer. */
    static #authenticate(
        request: Request,
        served: {
            readonly audience: PackageId;
            readonly scope: string;
            readonly groups: ReadonlyMap<string, readonly Subject[]>;
            readonly contacts: ReadonlyMap<string, readonly Contact[]>;
            readonly now: number;
        },
    ): Authentication | undefined {
        // serve a request without a bearer as no one
        if (request.headers.get("authorization") === null) {
            return undefined;
        }

        // sign in a subject other than a user by its kind's credential, at its assurance
        const subject = TestBearer.subject(request);
        const assurance = TestBearer.assurance(request, served.now);
        if (!principal.user.is(subject)) {
            return TestBearer.authenticate(subject, served.audience, served.now, assurance);
        }

        // bind the user's session to a space
        return {
            caller: {
                ...Caller.of(subject),
                groups: served.groups.get(subject.id) ?? [],
                contacts: served.contacts.get(subject.id) ?? [],
            },
            credential: {
                kind: "session",
                id: subject.id,
                audience: served.audience,
                ...(served.scope === Scope.universe.id ? {} : { scope: served.scope }),
                verifiedAt: served.now,
                expiresAt: served.now + TOKEN_LIFETIME_MILLISECONDS,
                ...(assurance === undefined ? {} : { assurance }),
            },
        };
    }

    /** Open a scope to its owners, replicating it as its universe would unless born here. */
    static async #openScope(
        store: ObjectStore,
        object: ObjectReference,
        visibility: "public" | "private",
        owners: readonly Subject[],
        origin: "born" | "replicated",
    ): Promise<void> {
        // record a replicated scope in its own partition or its parent's, as its policy declares, and bind its owners
        const fixture = new TestAccess(store.database, store.environment);
        if (origin === "replicated") {
            await fixture.replicateScope(object, store.authorizer.schema.policy(object));
        }
        for (const owner of [Subject.parse(object), ...owners]) {
            await fixture.replicateOwner(object, owner, 0);
        }

        // let anyone see a public space, as a reader where its type has them, and everyone signed in
        //  belong to it
        if (visibility === "public") {
            const { relations } = store.authorizer.schema.policy(object).definition;
            const everybody = anyone.reference("*", "*");
            await (Object.hasOwn(relations, "reader")
                ? fixture.replicateRelationship(object, "reader", everybody, 0)
                : fixture.replicateRole(object, VISITOR_ROLE, everybody, 0));
            await fixture.replicateRole(object, MEMBER_ROLE, principal.user.reference("*", "*"), 0);
        }
    }
}
