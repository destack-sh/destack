import { ANY_PARTITION } from "@destack/access/token";
import { ObjectListing } from "./listing.ts";
import {
    Installation,
    installation,
    type StoreProvider,
    type SpaceProvider,
} from "@destack/installation/object";
import { SpaceDatabase } from "../space/database.ts";
import * as accountObject from "@destack/account/object";
import { FORGE_INSTALLATION } from "@destack/forge/package";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
    type Environment,
    type HostCapability,
    type Scheduler,
    TaskGroup,
} from "@destack/environment";
import { TestTelemetry } from "@destack/telemetry/test";
import { Refusal } from "./refusal.ts";
import type { Connector, Plan } from "@destack/resource";
import { join } from "node:path";
import type { Bucket } from "@destack/bucket";
import type { CatalogueBucketHost } from "@destack/bucket/catalogue";
import { and, defineDatabase, eq, hashName, type Table, TABLE } from "@destack/db";
import {
    type ControllerSet,
    ControlLoop,
    type DatabaseConnection,
    databaseProvider,
    Tracker,
} from "@destack/db/database";
import {
    type BuildReader,
    BuildImage,
    BuildManifest,
    MemoryBuild,
} from "@destack/package/manifest";
import {
    ObjectTypeReference,
    RequestId,
    type Subject,
    ObjectReference,
    Scope,
} from "@destack/sync";
import {
    TestBearer,
    TestCaller,
    testBuild,
    type TestSigner,
    type TestScope,
} from "@destack/object/test";
import { TestDatabase, type TestRun } from "@destack/db/test";
import { onTestFinished, expect } from "@destack/test";
import { Failure } from "@destack/error";
import {
    AccessContext,
    type Authentication,
    Caller,
    type RolePermission,
    principal,
} from "@destack/access";
import { Account, type Installations } from "@destack/account/object";
import { HOME_PACKAGE, OPERATOR_EMAIL, type TestPerson } from "@destack/account/test";
import accountPackage from "@destack/account/package";
import { Session } from "@destack/account/client";
import {
    AWAITING_APPROVAL,
    call,
    ObjectType,
    type Package,
    PackageMount,
    role,
    SERVER_EXPORT,
    SpaceMount,
} from "@destack/object";
import { ObjectStore, type PackageServer } from "@destack/object/server";
import type { SocketHost } from "@destack/object/workload";
import { SqliteDatabaseHost, connectBunSqlite } from "@destack/db/sqlite/host";
import {
    Distribution,
    graph,
    PackageVersion,
    PackageId,
    type PackageRelease,
} from "@destack/package";
import {
    Digest,
    Identifier,
    type JsonObject,
    type JsonValue,
    canonicalize,
    nth,
    present,
    Commit,
    schema,
} from "@destack/schema";
import {
    Simulation,
    type SimulationImage,
    type SimulationImageStore,
} from "@destack/environment/simulation";
import { TransferHandoff } from "../transfer/handoff.ts";
import * as object from "@destack/installation/object";
import { SocketRegistry, type InstallationBuild } from "../index.ts";
import { type ActivationPolicy } from "../space/pool.ts";
import { MachineAlarm } from "../machine/alarm.ts";
import { SpaceFollower } from "../machine/follower.ts";
import { Machine } from "../machine/machine.ts";
import { Space } from "../space/space.ts";
import { Universe } from "@destack/universe";
import {
    MachineWorld,
    TEST_UNIVERSE,
    TestMachine,
    TestUniverse,
    type TestUniverseOptions,
    UniverseWorld,
    UNIVERSE_NODE,
} from "@destack/universe/test";
import { Bookmark, type ObjectClient, type ObjectsOf } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import installationPackage, { PUSH_PATH } from "@destack/installation/package";
import { backupSchedule } from "@destack/installation/setting";
import { fixtureBuild, fixtureOutputs, FIXTURE_VERSIONS, imageBuild } from "./build.ts";
import objectDefinition from "@destack/object/destack.json" with { type: "json" };
import { SETTING_KIND } from "@destack/setting";
import { describeSetting } from "@destack/setting/inspect";
import settingPackage from "@destack/setting/package";
import workflowPackage from "@destack/workflow/package";
import { job } from "@destack/workflow";
import { FORGE, FORGE_HOME_OPTIONS, VAULT } from "./home.ts";
import * as registryObject from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { TestGateway } from "./gateway.ts";
import { TestRuntime } from "./runtime.ts";
import type { Runtime } from "../runtime/index.ts";
import { insertBuildScope, insertRelease } from "./install.ts";
import { GraphIndex } from "../space/graph.ts";
import { BuildLinker } from "@destack/build";
import { BuildObject, RemoteBuildStore, BuildStore } from "@destack/build/store";
import { fixtureGraph, TestBuildStore, testStore } from "@destack/build/test";
import { TestDistribution } from "../computer/test/distribution.ts";
import { InstallationTarget } from "../installation/target.ts";
import {
    exportWorld,
    reportObjects,
    testSimulation,
    testSignal,
    testSimulationOptions,
    Trace,
} from "@destack/test/world";
import { testImageStore } from "@destack/test/scenario";
import { testHost } from "@destack/test/host";

/** The Destack version the fixture machine runs: this checkout's. */
const DESTACK_VERSION = import.meta.destack.package.version;

/** The main database of a space a test machine serves without other modules. */
export const spaceDatabase = SpaceDatabase.main();

/** An in-memory test database cluster wrapping pre-created or on-demand TestDatabases. */
class TestDatabaseCluster extends SqliteDatabaseHost {
    /** The database of each space the cluster stores. */
    readonly #databases = new Map<Identifier<"space">, TestDatabase>();
    /** The connection of each open space. */
    readonly #connections = new Map<Identifier<"space">, DatabaseConnection>();
    /** Create a new space's database on demand. */
    readonly #create: (space: Identifier<"space">) => Promise<TestDatabase>;

    /** Store test space databases below a root URL, delegating non-space operations to SQLite. */
    constructor(
        root: URL,
        environment: Environment<"files" | "server">,
        databases: ReadonlyMap<Identifier<"space">, TestDatabase>,
        create: (space: Identifier<"space">) => Promise<TestDatabase>,
    ) {
        // delegate cluster provisioning and file resolution to SqliteDatabaseHost
        super(root, environment);
        this.#create = create;
        for (const [space, database] of databases) {
            this.#databases.set(space, database);
        }
    }

    /** Read an open space's connection, or the test's own, refusing a space it does not store. */
    connection(space: Identifier<"space">): DatabaseConnection {
        const database = this.#databases.get(space);
        if (database === undefined) {
            throw new TypeError(`the test machine stores no database of '${space}'`);
        }

        return this.#connections.get(space) ?? database.database;
    }

    /** Report whether this in-memory test cluster stores the space's database. */
    override async exists(reference: string): Promise<boolean> {
        const space = schema.identifier("space").safeParse(reference.split("/")[0]);

        return space.success && this.#databases.has(space.data);
    }

    /** Skip creating a file for an in-memory test space database. */
    override async create(_reference: string): Promise<void> {}

    /** Connect to a test space's database, creating the database on demand. */
    override async connect(
        reference: string,
    ): Promise<DatabaseConnection & AsyncDisposable & { readonly close: () => Promise<void> }> {
        // resolve the space identifier from the reference
        const space = schema.identifier("space").parse(reference.split("/")[0]);
        const test = this.#databases.get(space) ?? (await this.#create(space));
        this.#databases.set(space, test);

        // connect with the declared tables alone, as a machine does at each open
        const connection = await test.connect(spaceDatabase);
        this.#connections.set(space, connection);

        // forget the connection once it closes, unless the space opened again
        const disconnect = connection.close;
        const close = async () => {
            if (this.#connections.get(space) === connection) {
                this.#connections.delete(space);
            }
            await disconnect.call(connection);
        };

        return Object.assign(connection, { close, [Symbol.asyncDispose]: close });
    }

    /** Report zero bytes for in-memory test databases. */
    override async bytes(): Promise<number> {
        return 0;
    }

    /** Close and forget a space's test database. */
    override async drop(reference: string): Promise<void> {
        // look up, remove and close the space's database
        const space = schema.identifier("space").parse(reference.split("/")[0]);
        const test = this.#databases.get(space);
        this.#databases.delete(space);
        await test?.close();
    }

    /** List the spaces whose databases the cluster currently keeps. */
    override async scopes(prefix: string): Promise<string[]> {
        return [...this.#databases.keys()].filter((scope) => scope.startsWith(prefix));
    }
}

/** Run a cleanup once a test or a fixture world's write ends. */
type Defer = (cleanup: () => Promise<void> | void) => void;

/** The options a fixture world leaves unset: those making another space or universe. */
const WORLD_OPTIONS = [
    "bucket",
    "world",
    "owner",
    "machine",
    "account",
    "id",
    "name",
    "installations",
    "releases",
] as const satisfies readonly (keyof TestSpaceOptions)[];

/** How each option shapes a fixture world, by the name of its image. */
const FIXTURE_DESCRIPTIONS: {
    readonly [Key in keyof Required<SpaceFixtureOptions>]: (
        options: SpaceFixtureOptions,
    ) => JsonValue;
} = {
    bucket: ({ bucket }) => bucket !== undefined,
    activation: ({ activation }) =>
        activation === undefined
            ? null
            : {
                  kind: activation.kind,
                  ...(activation.kind === "on-demand" && activation.idleMilliseconds !== undefined
                      ? { idleMilliseconds: activation.idleMilliseconds }
                      : {}),
              },
    roles: ({ roles }) => (roles === undefined ? null : [...roles]),
    isEnforcingEntitlements: ({ isEnforcingEntitlements }) => isEnforcingEntitlements ?? null,
    isServingHostnames: ({ isServingHostnames }) => isServingHostnames ?? null,
    isPublicOnly: ({ isPublicOnly }) => isPublicOnly ?? null,
    destack: ({ destack }) => destack ?? null,
    isPublishingFixtures: ({ isPublishingFixtures }) => isPublishingFixtures ?? null,
    resources: ({ resources }) => (resources === undefined ? null : resources.toString()),
    packages: ({ packages }) =>
        packages === undefined
            ? null
            : packages.map((each) => ({
                  objects: Object.values(each.objects).map((type) => type.typeReference),
                  tables: each.tables.map((table) => table[TABLE].sqlName),
                  protocols: each.protocols.map((protocol) => protocol.id),
              })),
    follows: ({ follows }) =>
        follows === undefined ? null : follows.map((type) => type.typeReference),
    tables: ({ tables }) =>
        tables === undefined ? null : tables.map((table) => table[TABLE].sqlName),
    regions: ({ regions }) => regions ?? null,
    publishers: ({ publishers }) => publishers ?? null,
    origin: ({ origin }) => origin ?? null,
    servers: ({ servers }) =>
        servers === undefined ? null : servers.map((server) => server.package.id),
    builtins: ({ builtins }) =>
        builtins === undefined ? null : builtins.map((build) => build.manifest),
    providers: ({ providers }) =>
        providers === undefined
            ? null
            : providers.map((provider) => [provider.kind.name, provider.code]),
    connectors: ({ connectors }) =>
        connectors === undefined ? null : connectors.map((connector) => connector.code),
    start: ({ start }) => start ?? null,
    world: ({ world }) => (world === undefined ? null : refuseWorldOption("world")),
    owner: ({ owner }) => (owner === undefined ? null : refuseWorldOption("owner")),
    machine: ({ machine }) => (machine === undefined ? null : refuseWorldOption("machine")),
    account: ({ account }) => (account === undefined ? null : refuseWorldOption("account")),
    id: ({ id }) => (id === undefined ? null : refuseWorldOption("id")),
    name: ({ name }) => (name === undefined ? null : refuseWorldOption("name")),
    installations: ({ installations }) =>
        installations === undefined ? null : refuseWorldOption("installations"),
    releases: ({ releases }) => (releases === undefined ? null : refuseWorldOption("releases")),
};

/** The version of the empty Home every fixture space installs, shipped by machines. */
const HOME_VERSION = "2026.9.0";

/** Describe a space world's state outside its databases: keys, files and its own world. */
function spaceWorldOf<World extends JsonValue>(world: schema.Schema<World>) {
    return schema.object({
        /** The universe's keys and its people's sign-ins. */
        universe: UniverseWorld,
        /** The machine's keyring secrets. */
        machine: MachineWorld,
        /** The directory of the machine's buckets and the spaces' databases, copied per test. */
        files: schema.string(),
        /** The images of the builds the world ships beside the platform, in the run's store. */
        images: schema.object({
            /** The empty Home every space installs at its creation. */
            home: Digest,
            /** The stack, object and setting packages every space store serves. */
            bootstrap: schema.array(Digest),
            /** The builtins every universe serves. */
            builtins: schema.array(Digest),
        }),
        /** The spaces the world hosts, the born space first. */
        spaces: schema.array(
            schema.object({
                /** The space's identifier. */
                id: schema.identifier("space"),
                /** The account the space belongs to. */
                account: schema.identifier("account"),
                /** The email of the space's owner, the operator for the platform's home. */
                owner: schema.string(),
                /** The builtin release of each server's package the write installed, by package. */
                builtins: schema.array(schema.object({ packageId: PackageId, image: Digest })),
            }),
        ),
        /** What the fixture world's build returned. */
        world,
    });
}

/** A space world's state in addition to its databases, with a fixture world. */
type SpaceWorld<World extends JsonValue> = schema.Infer<ReturnType<typeof spaceWorldOf<World>>>;

/** The born space alone, without a fixture world. */
export const BORN_SPACE: SpaceWorldWrite<null> = {
    name: "space",
    value: schema.null(),
    write: async () => null,
};

/** The world of the platform's home hosted on its managed machine, its fixture writing nothing. */
export const PLATFORM_HOME: SpaceWorldWrite<null> = {
    name: "platform",
    value: schema.null(),
    spaces: [{ platform: true }],
    write: async () => null,
};

/** A fixture world a space writes on its born space, and its copies share. */
export interface SpaceWorldWrite<World extends JsonValue> {
    /** The world's name, also the name of its fixture world. */
    readonly name: string;
    /** What the world's copies share, sent to the tests as JSON. */
    readonly value: schema.Schema<World>;
    /** The spaces the world hosts on one machine, the born space first. */
    readonly spaces?: readonly WorldSpace[];
    /** Write the world on the born space and each space by id, closing what it serves. */
    readonly write: (
        space: TestSpace,
        directory: string,
        spaces: ReadonlyMap<Identifier<"space">, TestSpace>,
    ) => Promise<World>;
}

/** A space an owner creates in an account: its identifier, the account and its name. */
export type AccountSpace = Required<Pick<TestSpaceOptions, "id" | "account" | "name">>;

/** A space a world hosts: an owner's space, a person's home by email, or the platform's home. */
export type WorldSpace = (
    | AccountSpace
    | { readonly home: string }
    | { readonly platform: true }
) & {
    /** The packages the space serves, the world's when absent. */
    readonly packages?: TestSpaceOptions["packages"];
};

/** The databases of a space world: the universe's and the machine's replica. */
interface SpaceDatabases {
    /** The universe's database. */
    readonly universe: TestDatabase;
    /** The machine's replica. */
    readonly machine: TestDatabase;
}

/** A space fixture: the options shaping its spaces, and the world written on them. */
export interface SpaceFixture<World extends JsonValue> {
    /** Its name in its run, by its start, its world and its tables. */
    readonly name: string;
    /** The options shaping its spaces. */
    readonly options: SpaceFixtureOptions;
    /** The world written on its spaces. */
    readonly world: SpaceWorldWrite<World>;
}

/** What a space fixture keeps in its world's images: its value and its spaces' volumes. */
const SpaceRecord = schema.object({
    /** What its write answered. */
    value: schema.json(),
    /** The spaces whose databases its write opened. */
    volumes: schema.array(schema.string()),
});

/** The mounts of a space fixture's databases and record in its world's images. */
const MOUNTS = {
    universe: "database/universe",
    machine: "database/machine",
    record: "world",
} as const;

/** The directory below the machine's files that stores its own resources, such as Git storage. */
const RESOURCES = "resources";

/** The origin a test calls its served space at. */
const SPACE_URL = "http://space.test";

/** The scheme a request's authorization header puts its bearer under (RFC 6750 2.1). */
const BEARER_PREFIX = "Bearer ";

/** A JSON Web Token's compact form: three base64url segments (RFC 7519 3). */
const JWT_FORM = /^[\w-]+\.[\w-]+\.[\w-]*$/u;

/** The root of the builds that fixture worlds ship in the shared build store. */
const WORLD_ROOT = "world";

/** The seed of the simulated fixture worlds build and copies run in. */
const WORLD_SEED = 1;

/** The default start moment of a fixture world: 2026-10-01T00:00:00Z. */
const WORLD_START = Date.UTC(2026, 9, 1);

/** The email the fixture space's owner signs up with. */
export const OWNER_EMAIL = "owner@example.test";

/** The identities the scenarios name, the fixture's account and space created at theirs. */
export const ids = {
    account: schema.identifier("account").parse("account-01996ab0-0000-7000-8000-000000000001"),
    space: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002"),
    package: PackageId.parse("package-01996ab0-0000-7000-8000-000000000004"),
    homePackage: PackageId.parse("package-01996ab0-0000-7000-8000-00000000000a"),
    notes: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000005"),
    run: schema.identifier("run").parse("run-01996ab0-0000-7000-8000-000000000006"),
    machine: schema.identifier("machine").parse("machine-01996ab0-0000-7000-8000-000000000007"),
    checkout: schema.identifier("checkout").parse("checkout-01996ab0-0000-7000-8000-000000000008"),
    forge: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000009"),
    repository: schema
        .identifier("repository")
        .parse("repository-01996ab0-0000-7000-8000-00000000000b"),
    reference: schema
        .identifier("reference")
        .parse("reference-01996ab0-0000-7000-8000-00000000000c"),
};

/** The fixture repository's main branch at its home's forge, followed by installations. */
export const FIXTURE_BRANCH = registryObject.reference.reference(ids.forge, ids.reference);

/** The fixture's account, owner of its spaces. */
const FIXTURE_ACCOUNT = { id: ids.account, handle: "example" } as const;

/** The commit every fixture release names, built by no checkout. */
const FIXTURE_COMMIT = "0".repeat(40);

/** The fixture repository's commit at a package directory, the source of the fixture's builds. */
export function fixtureSource(directory = ".") {
    return {
        kind: "commit" as const,
        repository: ids.repository,
        commit: Commit.parse(FIXTURE_COMMIT),
        directory,
    };
}

/** The fixture's space, hosted alone by a world without others listed. */
const FIXTURE_SPACE: WorldSpace = { id: ids.space, account: ids.account, name: "space" };

/** A space of a test universe, hosted on a managed machine over a test database. */
export class TestSpace implements AsyncDisposable, TestScope {
    /** The hosted space. */
    readonly id: Identifier<"space">;
    /** The account the space belongs to. */
    readonly account: Identifier<"account">;
    /** The universe the space lives in. */
    readonly universe: TestUniverse;
    /** The space's owner, signed up at the universe. */
    readonly owner: TestPerson;
    /** The machine hosting the space, by its identifier in the world's machines. */
    readonly #machineId: Identifier<"machine">;
    /** The test machine the space's machine runs as. */
    readonly #test: TestMachine;
    /** The world the universe, the machine and the space run in. */
    readonly simulation: Simulation;
    /** The opener of the fixtures' home with its forge, set by the world's first space. */
    readonly fixtures: { opener: (() => Promise<TestSpace>) | undefined };
    /** The world's machines answering at their origins, this space's machine among them. */
    readonly gateway: TestGateway;
    /** The world's running machines, by machine. */
    readonly machines: Map<Identifier<"machine">, Machine>;
    /** Start each of the world's machines again over its options, some changed, by machine. */
    readonly starts: Map<
        Identifier<"machine">,
        (
            changes: Pick<TestSpaceOptions, "roles" | "isEnforcingEntitlements" | "runtime">,
        ) => Promise<Machine>
    >;
    /** The failures the world captured, refused at disposal when untaken. */
    readonly telemetry: TestTelemetry;
    /** The servers the world's spaces run in process, loaded by builtin image. */
    readonly servers: PackageServer[];
    /** The function stopping each running machine's follow of its directory, by machine. */
    readonly stops: Map<Identifier<"machine">, () => Promise<void>>;
    /** The images of the builds the world ships beside the platform, in the run's store. */
    readonly images: SpaceWorld<null>["images"];
    /** The index of the builds, opened once. */
    #index: Promise<GraphIndex> | undefined;
    /** The store of the start the space served at its last serve. */
    #store: ObjectStore | undefined;
    /** Run a cleanup once the test or the fixture world's write ends. */
    readonly #defer: Defer;

    /** The world the space's machine runs in, with every capability. */
    get environment(): Environment<HostCapability> {
        return this.simulation.environment(UNIVERSE_NODE);
    }

    /** Hold a space a machine hosts. */
    private constructor(fields: {
        readonly id: Identifier<"space">;
        readonly account: Identifier<"account">;
        readonly universe: TestUniverse;
        readonly owner: TestPerson;
        readonly machine: Identifier<"machine">;
        readonly test: TestMachine;
        readonly simulation: Simulation;
        readonly fixtures: { opener: (() => Promise<TestSpace>) | undefined };
        readonly gateway: TestGateway;
        readonly machines: Map<Identifier<"machine">, Machine>;
        readonly starts: Map<
            Identifier<"machine">,
            (
                changes: Pick<TestSpaceOptions, "roles" | "isEnforcingEntitlements" | "runtime">,
            ) => Promise<Machine>
        >;
        readonly telemetry: TestTelemetry;
        readonly servers: PackageServer[];
        readonly stops: Map<Identifier<"machine">, () => Promise<void>>;
        readonly images: SpaceWorld<null>["images"];
        readonly defer: Defer;
    }) {
        // hold the space, its universe, owner and machines, and the world it runs in
        this.id = fields.id;
        this.account = fields.account;
        this.universe = fields.universe;
        this.owner = fields.owner;
        this.#machineId = fields.machine;
        this.#test = fields.test;
        this.simulation = fields.simulation;
        this.fixtures = fields.fixtures;
        this.gateway = fields.gateway;
        this.machines = fields.machines;
        this.starts = fields.starts;
        this.telemetry = fields.telemetry;
        this.servers = fields.servers;
        this.stops = fields.stops;
        this.images = fields.images;
        this.#defer = fields.defer;
    }

    /** Resolve the local SQLite database path of a space on this machine, failing if absent. */
    databasePath(spaceId: Identifier<"space">): string {
        const reference = this.machine.databases.reference(spaceId, spaceId);
        const resolved = present(
            this.machine.databases.resolve?.(reference),
            `local database path for '${spaceId}'`,
        );

        return resolved.startsWith("file://") ? fileURLToPath(resolved) : resolved;
    }

    /** Mark a space's placement as serving in the universe database, optionally at a new epoch. */
    async markServing(spaceId: Identifier<"space">, epoch?: number): Promise<void> {
        await this.universe.storage.database.commit(async (transaction) => {
            const placed = present(
                await transaction
                    .view()
                    .read(accountObject.placement.table)
                    .findFirst({ where: { space: { id: spaceId } } }),
                `placement for '${spaceId}'`,
            );
            await transaction.write({
                table: accountObject.placement.table,
                before: placed,
                after: { ...placed, status: "serving", ...(epoch === undefined ? {} : { epoch }) },
            });
        });
    }

    /** The account the space belongs to, referenced in its owner's scope. */
    get accountReference(): accountObject.AccountReference {
        return accountObject.account.reference(this.owner.subject.id, this.account);
    }

    /** The machine hosting the space now. */
    get machine(): Machine {
        return present(this.machines.get(this.#machineId), `the machine '${this.#machineId}'`);
    }

    /** The space as its machine serves it now. */
    get space(): Promise<Space> {
        return this.machine.space(this.id);
    }

    /** The space's database on its machine now. */
    get database(): DatabaseConnection {
        return TestSpace.#cluster(this.machine).connection(this.id);
    }

    /** The served scope: the space. */
    get scope(): string {
        return this.id;
    }

    /** The directory of the machine's files: databases, blobs, buckets and builds. */
    get files(): string {
        return this.machine.data;
    }

    /** The directory below which the machine stores its own resources, such as Git storage. */
    get resources(): string {
        return join(this.machine.data, RESOURCES);
    }

    /** Read a test machine's database cluster. */
    static #cluster(machine: Machine): TestDatabaseCluster {
        const { databases } = machine;
        if (!(databases instanceof TestDatabaseCluster)) {
            throw new TypeError(`the machine '${machine.id}' stores no test databases`);
        }

        return databases;
    }

    /** Open a space made at the universe, the fixture's account and space by default, hosted. */
    static async open(options: TestSpaceOptions = {}): Promise<TestSpace> {
        // copy the fixture world of the born space, if the test gives no world
        const isWorld = WORLD_OPTIONS.every((name) => options[name] === undefined);
        if (isWorld) {
            const fixture = TestSpace.fixture(options, BORN_SPACE);
            const copy = await TestSpace.copy(fixture, options);

            return copy.space.#reported();
        }

        // make it in the test's world, else in the fixture's own, run through the world's simulation
        const simulation = TestSpace.#simulation(options);
        const defer = TestSpace.#afterTest();

        return (await TestSpace.#create(options, { defer, simulation })).#reported();
    }

    /** List the space's objects in its test's report once the test fails. */
    #reported(): this {
        reportObjects(async () => {
            // write each type the space holds objects of as a summary table
            const store = present(this.#store, `the store of ${this.id}`);
            const listings = await ObjectListing.list(store);
            const tables = listings.filter((listing) => listing.rows.length > 0);
            const text = [`== space ${this.id}`, ...tables.map((listing) => listing.text())];
            const rows = Object.fromEntries(
                tables.map((listing) => [listing.type.name, listing.json()]),
            );

            return { text: text.join("\n"), rows: { space: this.id, objects: rows } };
        });

        return this;
    }

    /** Host the platform's home on its managed machine as the operator. */
    static async platform(options: Omit<TestSpaceOptions, "owner"> = {}): Promise<TestSpace> {
        // copy the run's written home when the test brings no world of its own
        const given: TestSpaceOptions = options;
        const isWorld = WORLD_OPTIONS.every((name) => given[name] === undefined);
        if (isWorld) {
            const fixture = TestSpace.fixture(options, PLATFORM_HOME);
            const copy = await TestSpace.copy(fixture, options);

            return copy.space.#reported();
        }

        // host it in the test's world, run through the world's simulation
        const simulation = TestSpace.#simulation(options);
        const defer = TestSpace.#afterTest();

        return (await TestSpace.#platform(options, { defer, simulation })).#reported();
    }

    /** Host the platform's home as the operator, born as at its first start. */
    static async #platform(
        options: Omit<TestSpaceOptions, "owner">,
        lifetime: {
            /** Run a cleanup once the test or the fixture world's build ends. */
            readonly defer: Defer;
            /** Create a space's database in a fixture world, a new one by default. */
            readonly create?: (space: Identifier<"space">) => Promise<TestDatabase>;
            /** The directory the machine's files stay in, a temporary one by default. */
            readonly files?: string;
            /** The world the universe, the machine and the home run in. */
            readonly simulation: Simulation;
        },
    ): Promise<TestSpace> {
        // read the home the universe's definition created, and the platform account of its owner
        const { defer, simulation } = lifetime;
        const world = await TestSpace.#universe(options, defer, simulation);
        const { universe } = world;
        const home = await universe.platformHome();
        const address = { id: home, account: accountObject.Account.ofHome(home) };

        // host it as the operator once its machine follows its placement
        const owner = await universe.operator();
        const given = { ...options, world, owner };
        const machine = options.machine ?? (await universe.machine());
        const fixture = await TestSpace.#host(world, owner, address, given, {
            machine,
            defer,
            ...(lifetime.files === undefined ? {} : { directory: lifetime.files }),
            ...(lifetime.create === undefined ? {} : { create: lifetime.create }),
        });

        // wait until the machine serves the home, born as at its first start, then open its forge
        await fixture.serve();
        await TestSpace.#home(
            world,
            options,
            {
                machine,
                defer,
                ...(lifetime.files === undefined ? {} : { directory: lifetime.files }),
                ...(lifetime.create === undefined ? {} : { create: lifetime.create }),
            },
            fixture,
        );

        return fixture;
    }

    /** Define the fixture of the space at a start, and of the world written on it. */
    static fixture<World extends JsonValue>(
        options: TestSpaceOptions,
        world: SpaceWorldWrite<World>,
    ): SpaceFixture<World> {
        // leave out the runtime: it starts its machine and leaves its world as it is
        const { runtime, ...shaping } = options;

        // read the spaces' tables and its world's start
        const database = TestSpace.database(shaping);
        const names = database.tables.map((table) => table[TABLE].sqlName).toSorted();
        const { start = WORLD_START } = shaping;

        // name it by its start, its world, and a hash of its tables and the options shaping it
        const described = Object.fromEntries(
            Object.entries(FIXTURE_DESCRIPTIONS).map(([key, describe]) => [key, describe(shaping)]),
        );
        const shape = hashName(canonicalize({ tables: names, options: described }));

        return {
            name: `stack.world ${new Date(start).toISOString()} ${world.name} ${shape}`,
            options: shaping,
            world,
        };
    }

    /** Read a fixture's image in a run, writing its world the first time. */
    static async image<World extends JsonValue>(
        fixture: SpaceFixture<World>,
        run: TestRun,
    ): Promise<SimulationImage> {
        return await run.store.image(`world/${fixture.name}`, async (directory) => {
            // start a fresh world, traced once its build fails
            const { options, world } = fixture;
            await using simulation = new Simulation({
                ...testSimulationOptions(),
                seed: WORLD_SEED,
                start: options.start ?? WORLD_START,
            });
            const host = testHost();
            const trace = new Trace(host.process.workingDirectory, `image ${fixture.name}`);

            return await trace.build(
                async () => {
                    // open the universe's and the machine's databases, mounted in the world's images
                    const opened = {
                        simulation,
                        environment: simulation.environment(UNIVERSE_NODE),
                        ...(run.dialect === undefined ? {} : { dialect: run.dialect }),
                    };
                    const databases = {
                        universe: await TestDatabase.open(Universe.database, {
                            ...opened,
                            scope: Scope.universe.id,
                            mount: MOUNTS.universe,
                        }),
                        machine: await TestDatabase.open(TestMachine.database, {
                            ...opened,
                            mount: MOUNTS.machine,
                        }),
                    };

                    // write the world, its machine creating each space's database as a volume
                    const volumes: string[] = [];
                    const files = join(directory, "files");
                    await opened.environment.files.mkdir(files, { recursive: true });
                    const value = await TestSpace.#write(options, world, simulation, {
                        databases,
                        directory: files,
                        open: async (space) => {
                            volumes.push(space);

                            return await TestDatabase.open(TestSpace.#base(options), {
                                ...opened,
                                scope: space,
                                mount: `volume/${space}`,
                            });
                        },
                    });

                    // image the world once its work settled, with its value and volumes
                    simulation.mount(MOUNTS.record, async () => ({ value, volumes }));
                    await simulation.idle();

                    return await simulation.image(directory);
                },
                () => exportWorld(simulation),
                host.files,
            );
        });
    }

    /** Write a space's fixture world over its databases and directory. */
    static async #write<World extends JsonValue>(
        options: TestSpaceOptions,
        world: SpaceWorldWrite<World>,
        simulation: Simulation,
        build: {
            readonly databases: SpaceDatabases;
            readonly open: (space: Identifier<"space">) => Promise<TestDatabase>;
            readonly directory: string;
        },
    ): Promise<SpaceWorld<World>> {
        // open the universe, the owner and the machine over the fixture world's databases, closed once written
        const { databases, open, directory } = build;
        await using lifetime = new AsyncDisposableStack();
        const defer: Defer = (cleanup) => lifetime.defer(cleanup);
        const shared = await TestSpace.#universe(options, defer, simulation, {
            storage: databases.universe,
        });
        const { universe } = shared;
        const owner = await universe.signIn(OWNER_EMAIL);
        const machine = await universe.machine(undefined, { storage: databases.machine });

        // lease the builds the world ships
        const { images } = shared;
        await using store = await testStore(simulation.environment(UNIVERSE_NODE));
        await store.use([images.home, ...images.bootstrap, ...images.builtins]);

        // host each space over its fixture world database, its files below its own directory
        const spaces = new Map<Identifier<"space">, TestSpace>();
        const states: SpaceWorld<null>["spaces"][number][] = [];
        const accounts = new Set<Identifier<"account">>();
        for (const listed of world.spaces ?? [FIXTURE_SPACE]) {
            const hosting = { defer, files: directory, simulation, create: open };
            const given = {
                ...TestSpace.#options(options, listed.packages),
                world: shared,
                machine,
            };

            // host the platform's home as the operator
            if ("platform" in listed) {
                const fixture = await TestSpace.#platform(given, hosting);
                spaces.set(fixture.id, fixture);
                states.push({ ...fixture.#state(), owner: OPERATOR_EMAIL });
            }
            // host a person's personal home from their sign-up, the owner's or another's
            else if ("home" in listed) {
                const person =
                    listed.home === OWNER_EMAIL ? owner : await universe.signIn(listed.home);
                const account = Account.personal(person.id);
                const home = { account, id: Account.home(account), name: "home" };
                const fixture = await TestSpace.#create(
                    { ...given, owner: person, ...home },
                    hosting,
                );
                spaces.set(fixture.id, fixture);
                states.push({ ...fixture.#state(), owner: listed.home });
            }
            // create another space as the owner, and its account at its first space, the fixture's as example
            else {
                if (!accounts.has(listed.account)) {
                    const isFixture = listed.account === FIXTURE_ACCOUNT.id;
                    const handle = isFixture ? FIXTURE_ACCOUNT.handle : listed.name;
                    await TestSpace.account(universe, owner, { id: listed.account, handle });
                    accounts.add(listed.account);
                }
                const address = { id: listed.id, account: listed.account, name: listed.name };
                const fixture = await TestSpace.#create({ ...given, owner, ...address }, hosting);

                // serve an account's home with its forge
                if (listed.id === Account.home(listed.account)) {
                    await TestSpace.#serveHome(fixture);
                }
                spaces.set(fixture.id, fixture);
                states.push({ ...fixture.#state(), owner: OWNER_EMAIL });
            }
        }

        // write the fixture world on the first space, then return what a copy restores of each space
        const first = present(spaces.values().next().value, "the first space");
        const own = await world.write(first, directory, spaces);

        return {
            universe: await universe.world(),
            machine: machine.world(),
            files: directory,
            images: shared.images,
            spaces: states.map((entry) => ({
                ...entry,
                ...present(spaces.get(entry.id), entry.id).#state(),
            })),
            world: own,
        };
    }

    /** Describe what a copy restores of the space in addition to its database and owner. */
    #state(): Omit<SpaceWorld<null>["spaces"][number], "key" | "owner"> {
        const builtins = [...this.machine.distribution.builtins.values()]
            .filter((release) => release.package.id !== installationPackage.id)
            .map((release) => ({ packageId: release.package.id, image: release.image }));

        return {
            id: this.id,
            account: this.account,
            builtins,
        };
    }

    /** Take a space's options serving its own packages, the world's when it names none. */
    static #options(
        options: TestSpaceOptions,
        packages: TestSpaceOptions["packages"] | undefined,
    ): TestSpaceOptions {
        return packages === undefined ? options : { ...options, packages };
    }

    /** Copy a space's fixture world, restored at its write's end, or an earlier release's. */
    static async copy<World extends JsonValue>(
        fixture: SpaceFixture<World>,
        options: TestSpaceOptions = {},
        earlier?: SimulationImageStore,
    ): Promise<{
        readonly space: TestSpace;
        readonly spaces: ReadonlyMap<Identifier<"space">, TestSpace>;
        readonly world: World;
    }> {
        // restore the fixture's world with its record
        const image = await TestSpace.image(fixture, {
            store: earlier ?? (await testImageStore()),
            variables: {},
        });
        const simulation = testSimulation({ image });
        const record = SpaceRecord.parse(simulation.restored(MOUNTS.record));
        const value = spaceWorldOf(fixture.world.value).parse(record.value);

        // reopen its databases and its spaces' volumes in parallel
        const opened = { simulation, environment: simulation.environment(UNIVERSE_NODE) };
        const [universe, machine, ...volumeEntries] = await Promise.all([
            TestDatabase.open(Universe.database, {
                ...opened,
                scope: Scope.universe.id,
                mount: MOUNTS.universe,
            }),
            TestDatabase.open(TestMachine.database, {
                ...opened,
                mount: MOUNTS.machine,
            }),
            ...record.volumes.map(
                async (space) =>
                    [
                        space,
                        await TestDatabase.open(TestSpace.#base(fixture.options), {
                            ...opened,
                            scope: space,
                            mount: `volume/${space}`,
                        }),
                    ] as const,
            ),
        ]);
        const databases = { universe, machine };
        const volumes = new Map<string, TestDatabase>(volumeEntries);

        return await TestSpace.#restore({ simulation, databases, volumes, value }, options);
    }

    /** Make the space at the universe, host and birth it, over the given databases when written. */
    static async #create(
        options: TestSpaceOptions,
        lifetime: {
            /** Run a cleanup once the test or the fixture world's build ends. */
            readonly defer: Defer;
            /** Create a space's database in a fixture world, a new one by default. */
            readonly create?: (space: Identifier<"space">) => Promise<TestDatabase>;
            /** The directory the machine's files stay in, a temporary one by default. */
            readonly files?: string;
            /** The world the universe, the machine and the space run in. */
            readonly simulation: Simulation;
        },
    ): Promise<TestSpace> {
        // sign the owner up, and create the fixture's account unless the space goes in a given one
        const { defer, simulation } = lifetime;
        const world = await TestSpace.#universe(options, defer, simulation);
        const { universe } = world;
        const owner = options.owner ?? (await universe.signIn(OWNER_EMAIL));
        const { account = ids.account, id = ids.space, name = "space" } = options;
        const accounts =
            options.account === undefined
                ? await TestSpace.account(universe, owner)
                : owner.client(accountPackage);

        // host it on the machine before its creation places it there
        const machine = options.machine ?? (await universe.machine());
        const hosting = {
            machine,
            defer,
            ...(lifetime.files === undefined ? {} : { directory: lifetime.files }),
            ...(lifetime.create === undefined ? {} : { create: lifetime.create }),
        };
        const fixture = await TestSpace.#host(world, owner, { id, account }, options, hosting);

        // publish the releases the space's birth resolves at the fixtures' forge
        const fixtures = await TestSpace.#home(world, options, hosting);
        for (const release of options.releases ?? []) {
            await TestSpace.#publish(fixtures, release, []);
        }

        // create the space in the account as the owner, leaving the account's home its creation made
        if (id !== Account.home(account)) {
            await accounts.space.create({
                accountId: account,
                id,
                name,
                title: name,
            });
        }

        // wait until the machine serves the space, born as at its machine's first start
        await fixture.serve();

        return fixture;
    }

    /** Restore a fixture world: universe, owner, machine, each space and its own world. */
    static async #restore<World extends JsonValue>(
        copy: {
            /** The world, restored at the write's end. */
            readonly simulation: Simulation;
            /** Its databases. */
            readonly databases: SpaceDatabases;
            /** Its spaces' databases, by space. */
            readonly volumes: ReadonlyMap<string, TestDatabase>;
            /** What its write answered. */
            readonly value: SpaceWorld<World>;
        },
        options: TestSpaceOptions,
    ): Promise<{
        readonly space: TestSpace;
        readonly spaces: ReadonlyMap<Identifier<"space">, TestSpace>;
        readonly world: World;
    }> {
        // run the restore's cleanups once the test ends, in the fork's simulation
        const { simulation, databases, value } = copy;
        const defer = TestSpace.#afterTest();

        // clone the machine's files and the registry's builds the write kept into a new path
        const environment = simulation.environment(UNIVERSE_NODE);
        const parent = await environment.files.makeTemporaryDirectory("destack-stack-files-");
        const directory = join(parent, "files");
        await environment.files.copy(value.files, directory);
        defer(() => environment.files.remove(parent, { recursive: true }));

        // restore the universe and its machine from the world's keys on a running clock, closed in turn once the test ends
        const closing = new AsyncDisposableStack();
        const world = await TestSpace.#universe(
            options,
            (cleanup) => closing.defer(cleanup),
            simulation,
            {
                storage: databases.universe,
                world: value.universe,
                images: value.images,
            },
        );
        const { universe } = world;
        const machine = await universe.machine(undefined, {
            storage: databases.machine,
            world: value.machine,
        });
        defer(async () => {
            // close the universe and the machine, then their databases and copied volumes in parallel
            await closing.disposeAsync();
            await Promise.all([
                databases.machine.close(),
                databases.universe.close(),
                ...[...copy.volumes.values()].map((volume) => volume.close()),
            ]);
        });

        // hold each space's written database on the machine before it follows
        const held = new Map(
            [...copy.volumes].map(([id, database]) => [
                schema.identifier("space").parse(id),
                database,
            ]),
        );
        const builtins = value.spaces.flatMap((state) =>
            state.builtins.flatMap(({ packageId, image }) => {
                const server = (options.servers ?? []).find(
                    (each) => each.package.id === packageId,
                );

                return server === undefined
                    ? []
                    : [{ package: PackageVersion.of(server.package), image }];
            }),
        );
        const spaces = new Map<Identifier<"space">, TestSpace>();
        for (const state of value.spaces) {
            const owner = universe.person(state.owner);
            const fixture = await TestSpace.#host(world, owner, state, options, {
                machine,
                defer,
                directory,
                databases: held,
                builtins,
            });
            spaces.set(state.id, await fixture.serve());
        }
        const first = present(spaces.values().next().value, "the first space");

        return { space: first, spaces, world: value.world };
    }

    /** Create the fixture's account as its owner, answering the owner's account client. */
    static async account(
        universe: TestUniverse,
        owner: TestPerson,
        created: { readonly id: Identifier<"account">; readonly handle: string } = FIXTURE_ACCOUNT,
    ): Promise<ObjectClient<ObjectsOf<typeof accountPackage>>> {
        // create the account once, like the fixtures' forge creates the fixture's first
        const accounts = owner.client(accountPackage);
        const [existing] = await universe.storage.database
            .select({ id: accountObject.account.table.id })
            .from(accountObject.account.table)
            .where(eq(accountObject.account.table.id, created.id));
        if (existing !== undefined) {
            return accounts;
        }
        await accounts.account.create({
            id: created.id,
            scope: owner.subject.id,
            handle: created.handle,
            name: created.handle,
            region: accountObject.Region.reference("eu"),
            kind: "shared",
        });

        return accounts;
    }

    /** Open a machine without a space of its own yet, such as the target of a move. */
    static async empty(options: TestSpaceOptions = {}): Promise<TestSpace> {
        // take the universe and the owner, and host an empty database of the test's tables
        const simulation = TestSpace.#simulation(options);
        const defer = TestSpace.#afterTest();
        const world = await TestSpace.#universe(options, defer, simulation);
        const { universe } = world;
        const owner = options.owner ?? (await universe.signIn(OWNER_EMAIL));
        const machine = options.machine ?? (await universe.machine());

        return await TestSpace.#host(
            world,
            owner,
            { id: ids.space, account: ids.account },
            options,
            { machine, defer },
        );
    }

    /** Declare the space's database as a machine does, with the test's additions. */
    static database(options: TestSpaceOptions): ReturnType<typeof defineDatabase> {
        const { packages = [], follows = [], tables = [] } = options;

        return SpaceDatabase.main({ packages, follows, tables });
    }

    /** Define the tables a space's database has before its installations deploy. */
    static #base(options: TestSpaceOptions): ReturnType<typeof defineDatabase> {
        const { follows = [], tables = [] } = options;

        return SpaceDatabase.main({ packages: [], follows, tables });
    }

    /** Run a cleanup once the test ends. */
    static #afterTest(): Defer {
        // run the cleanups in reverse once the test ends, closing what serves before what it serves from
        const cleanups = new AsyncDisposableStack();
        onTestFinished(() => cleanups.disposeAsync());

        return (cleanup) => {
            cleanups.defer(cleanup);
        };
    }

    /** Take the simulation of the world the space joins, else start the fixture's own. */
    static #simulation(options: TestSpaceOptions): Simulation {
        return options.world?.simulation ?? TestSpace.#world(WORLD_START);
    }

    /** Start the simulated world a fixture writes or a restore runs in, its clock at a start. */
    static #world(start: number): Simulation {
        return testSimulation({ seed: WORLD_SEED, start });
    }

    /** Take the world the space joins, else open a universe and registry closed after the test. */
    static async #universe(
        options: TestSpaceOptions,
        defer: Defer,
        simulation: Simulation,
        stored: {
            /** The database the universe stores in, a fresh one by default. */
            readonly storage?: TestDatabase;
            /** The universe's world a fixture world built, none by default. */
            readonly world?: UniverseWorld;
            /** The images of the builds a fixture world shipped, built anew by default. */
            readonly images?: SpaceWorld<null>["images"];
        } = {},
    ): Promise<TestSpaceWorld> {
        // join the given world
        if (options.world !== undefined) {
            return options.world;
        }

        // read the builds a fixture world shipped, else build them
        const { storage, world } = stored;
        const environment = simulation.environment(UNIVERSE_NODE);
        const images = stored.images ?? (await TestSpace.#build(environment));
        await using store = await testStore(environment);
        const builtins = await Promise.all(images.builtins.map((image) => store.root(image)));

        // open the universe, its spaces installing the empty Home the machines ship
        const fixtures = { opener: undefined };
        const universe = await TestUniverse.open({
            // ship the forge's and the space's builtin builds, like a deploy's distribution
            ...(await TestSpace.#distribution(TestSpace.#builtins(options, builtins), environment)),
            ...(storage === undefined ? {} : { storage }),
            ...(world === undefined ? {} : { world }),
            ...(options.regions === undefined ? {} : { regions: options.regions }),
            ...(options.publishers === undefined ? {} : { publishers: options.publishers }),
            ...(options.installations === undefined
                ? {}
                : { installations: options.installations }),
            simulation,
        });
        defer(() => universe[Symbol.asyncDispose]());
        const gateway = new TestGateway(simulation);
        defer(() => gateway[Symbol.asyncDispose]());
        const telemetry = TestTelemetry.of(simulation.telemetry);
        defer(() => telemetry[Symbol.dispose]());

        return {
            simulation,
            universe,
            fixtures,
            gateway,
            machines: new Map(),
            starts: new Map(),
            telemetry,
            servers: [],
            stops: new Map(),
            images,
        };
    }

    /** Run the world's machine of a test machine, building it once with its volumes and files. */
    static async #machine(
        world: TestSpaceWorld,
        test: TestMachine,
        options: TestSpaceOptions,
        lifetime: {
            /** Run a cleanup once the test or the fixture world's build ends. */
            readonly defer: Defer;
            /** The directory the machine's files stay in, a temporary one by default. */
            readonly directory?: string;
            /** The databases of the spaces the machine stores already, held before it follows. */
            readonly databases?: ReadonlyMap<Identifier<"space">, TestDatabase>;
            /** Create a space's database in a fixture world, a new one by default. */
            readonly create?: (space: Identifier<"space">) => Promise<TestDatabase>;
            /** The releases of the servers' packages the machine links from its start. */
            readonly builtins?: readonly PackageRelease[];
        },
    ): Promise<Machine> {
        // run each test machine once per world
        const running = world.machines.get(test.id);
        if (running !== undefined) {
            return running;
        }

        return await TestSpace.#startMachine(world, test, options, lifetime);
    }

    /** Build a test machine's machine over its files and start its follow of the directory. */
    static async #startMachine(
        world: TestSpaceWorld,
        test: TestMachine,
        options: TestSpaceOptions,
        lifetime: {
            readonly defer: Defer;
            readonly directory?: string;
            readonly databases?: ReadonlyMap<Identifier<"space">, TestDatabase>;
            readonly create?: (space: Identifier<"space">) => Promise<TestDatabase>;
            readonly builtins?: readonly PackageRelease[];
        },
    ): Promise<Machine> {
        // open the machine's files: its directory, buckets, builds and the spaces' own databases
        const { defer } = lifetime;
        const { simulation, universe } = world;
        const environment = simulation.environment(UNIVERSE_NODE);
        const withForge = TestSpace.#withForge(options);
        const { files } = environment;
        const directory =
            lifetime.directory ?? (await files.makeTemporaryDirectory("destack-stack-files-"));
        const main = join(directory, "main");
        const databases = join(directory, "databases");
        await files.mkdir(main, { recursive: true });
        await files.mkdir(databases, { recursive: true });
        // ship the system releases and the servers' builtin builds in the machine's layer
        await using store = await testStore(environment);
        const read = (image: Digest) => store.root(image);
        const system = {
            home: await read(world.images.home),
            bootstrap: await Promise.all(world.images.bootstrap.map(read)),
        };
        const shipping = [system.home, ...system.bootstrap, ...(withForge.builtins ?? [])];
        const { layer } = await TestSpace.#distribution(shipping, environment);
        const builds = await TestBuildStore.open(join(directory, "builds"), environment, layer);
        defer(async () => {
            await builds[Symbol.asyncDispose]();
            if (lifetime.directory === undefined) {
                await files.remove(directory, { recursive: true });
            }
        });

        // close the spaces' databases the machine created once it stops
        const created = new Set<TestDatabase>();
        defer(async () => {
            for (const database of created) {
                await database.close();
            }
        });

        // open the spaces' cluster, socket registry and resource providers
        const storage = simulation.environment(test.id);
        const { dialect } = universe.storage.database;
        const local = withForge.resources?.(join(directory, RESOURCES), environment);
        const spaceSchema = new SpaceDatabase({
            main: TestSpace.#base(options),
            replicated: SpaceDatabase.replicas({ follows: withForge.follows ?? [] }),
            kinds: [call.eventKind()],
            ephemeral: (withForge.packages ?? [])
                .flatMap((handle): unknown[] => Object.values(handle.objects))
                .filter((type): type is ObjectType => type instanceof ObjectType),
        });
        const cluster =
            options.bucket === undefined
                ? new TestDatabaseCluster(
                      pathToFileURL(`${main}/`),
                      environment,
                      lifetime.databases ?? new Map(),
                      lifetime.create ??
                          (async (space) => {
                              // create a new space's database in its scope, closed with the others once the machine stops
                              const database = await TestDatabase.create(TestSpace.#base(options), {
                                  environment: storage,
                                  dialect,
                                  isMigrated: true,
                                  scope: space,
                              });
                              created.add(database);

                              return database;
                          }),
                  )
                : new SqliteDatabaseHost(pathToFileURL(`${main}/`), environment);
        const socketRegistry = await SocketRegistry.open({
            scope: test.id,
            objects: spaceSchema.ephemeral,
            environment: storage,
            tracker: new Tracker(storage, undefined),
            memory: (tables) => connectBunSqlite(":memory:", tables, { environment: storage }),
        });
        defer(() => socketRegistry[Symbol.asyncDispose]());
        defer(() => cluster[Symbol.asyncDispose]());
        const providers = [
            ...(withForge.providers ?? []),
            ...(local?.providers ?? []),
            databaseProvider(
                new SqliteDatabaseHost(pathToFileURL(`${databases}/`), environment),
                object.database,
            ),
        ];
        const connectors = [...(withForge.connectors ?? []), ...(local?.connectors ?? [])];

        // store the system releases the machine ships and links: the empty Home and the bootstrap packages
        await imageBuild(builds, system.home, []);
        const bootstrap = await TestSpace.#ship(builds, system.bootstrap);
        const home = {
            package: BuildManifest.package(system.home.manifest),
            image: world.images.home,
        };

        // read the machine's row at the universe with how it enrolled
        const enrolledAs = async () =>
            (
                await universe.storage.database
                    .select({
                        kind: accountObject.machine.table.kind,
                        scope: accountObject.machine.table.scope,
                        platform: accountObject.machine.table.platform,
                        architecture: accountObject.machine.table.architecture,
                    })
                    .from(accountObject.machine.table)
                    .where(eq(accountObject.machine.table.id, test.id))
            )[0];

        // start the machine with the options as changed, over the same volumes, files and links
        const start = async (
            changes: Pick<
                TestSpaceOptions,
                | "roles"
                | "isEnforcingEntitlements"
                | "isPublicOnly"
                | "runtime"
                | "servers"
                | "builtins"
                | "destack"
            >,
        ): Promise<Machine> => {
            // run the changed servers in place of the earlier ones
            for (const server of changes.servers ?? []) {
                const at = world.servers.findIndex((each) => each.package.id === server.package.id);
                world.servers.splice(at, 1, server);
            }

            // ship the empty Home beside the builtins: the bootstrap packages and the servers' builds as changed
            const changed = { ...options, ...changes };
            const servers = await TestSpace.#ship(builds, [
                ...(withForge.builtins ?? []),
                ...(changes.builtins ?? []),
            ]);
            const builtins = new Map<PackageId, PackageRelease>(
                [...bootstrap, ...(lifetime.builtins ?? []), ...servers].map((release) => [
                    release.package.id,
                    release,
                ]),
            );
            const distribution = new Distribution(
                [home, ...builtins.values()],
                new Set(builtins.keys()),
            );

            // ensure the test machine's database has the machine alarm, open-space and follower tables
            await test.database.migrate(
                [
                    ...TestMachine.database.tables,
                    MachineAlarm.table,
                    Machine.openTable,
                    SpaceFollower.table,
                ],
                { scope: "test" },
            );

            // build the machine over the options as changed, its runtime keeping its instances' sockets
            const runtime =
                changed.runtime?.({ scheduler: simulation.scheduler, builds }) ??
                new TestRuntime({ scheduler: simulation.scheduler, builds });
            const machine: Machine = new Machine({
                id: test.id,
                environment: simulation.environment(test.id),
                identity: test.identity,
                keyring: test.keyring,
                database: test.database,
                enrollment: async () => {
                    // read how the universe enrolled the machine, under its account
                    const row = present(await enrolledAs(), `the machine ${test.id}`);

                    return {
                        kind: row.kind,
                        accountId: row.scope,
                        universe: TEST_UNIVERSE.toJSON(),
                        status: "enrolled",
                    };
                },
                describe: async () => {
                    // report a self-hosted machine's hardware from its enrollment
                    const row = await enrolledAs();
                    const host =
                        row?.kind === "self" && row.platform !== null && row.architecture !== null
                            ? { platform: row.platform, architecture: row.architecture }
                            : null;

                    return { osVersion: null, update: null, host };
                },
                schema: spaceSchema,
                databases: cluster,
                data: directory,
                ...(options.bucket === undefined ? {} : { bucket: options.bucket }),
                ...(options.activation === undefined ? {} : { activation: options.activation }),
                providers,
                connectors,
                socketRegistry,
                builds,
                types: Machine.typeCache(simulation.environment(test.id).telemetry),
                revisions: Machine.revisionCache(simulation.environment(test.id).telemetry),
                publishers: [FIXTURE_ACCOUNT.handle],
                roles: changed.roles ?? ["host", "runner"],
                isEnforcingEntitlements: changed.isEnforcingEntitlements ?? false,
                isServingHostnames: options.isServingHostnames ?? true,
                isPublicOnly: changed.isPublicOnly ?? false,
                domain: "localhost",
                runtime,
                instances: (instanceId, path, request) =>
                    runtime.deliver(
                        schema.identifier("instance").parse(instanceId),
                        path,
                        new Request(`http://instance${path}`, request),
                    ),
                // keep the memory of its spaces in this process
                memory: () => ({
                    open: (tables) =>
                        connectBunSqlite(":memory:", tables, {
                            environment: simulation.environment(test.id),
                        }),
                }),
                // import the world's server of a builtin's image, nothing else
                import: async (image, subpath) => {
                    const server = world.servers.find(
                        (each) =>
                            machine.distribution.builtins.get(each.package.id)?.image === image,
                    );

                    return subpath === SERVER_EXPORT && server !== undefined
                        ? { default: server }
                        : undefined;
                },
                distribution,
                endpoint:
                    options.origin ?? (await test.directory.answering(test.id, test.clock.now())),
                destack: changed.destack ?? DESTACK_VERSION,
                authenticate: (request, audience, partition, resource) =>
                    TestSpace.#authenticate(machine, request, audience, partition, resource),
                authorizeSpace: async () => {},
            });

            // run it as the world's machine, answering at its origin before it follows
            world.machines.set(test.id, machine);
            await world.gateway.serve(machine);

            // follow the directory as the machine until it caught up
            world.stops.set(test.id, await TestSpace.#follow(machine, defer));

            return machine;
        };
        world.starts.set(test.id, start);

        return await start({});
    }

    /** Run a machine's follow of its directory until stopped, waiting until it caught up. */
    static async #follow(machine: Machine, defer: Defer): Promise<() => Promise<void>> {
        // follow at each change of the machine's database
        const stopping = new AbortController();
        const caught = Promise.withResolvers<void>();
        const { log } = machine.database;
        const changed = async () => {
            const { sequence } = await log.position();
            await log.waitUntil(
                async () => (await log.position()).sequence > sequence,
                stopping.signal,
            );
        };
        const running = machine.follow({
            key: machine.id,
            signal: stopping.signal,
            changed,
            synced: () => caught.resolve(),
            after: [],
        });

        // stop once the world ends, then wait until caught up
        const stop = async () => {
            stopping.abort();
            await running.catch((error: unknown) => {
                if (error !== stopping.signal.reason) {
                    throw error;
                }
            });
        };
        defer(stop);
        await Promise.race([caught.promise, running]);

        return stop;
    }

    /** Verify a caller as a managed machine does, a test caller by its bearer's subject. */
    static async #authenticate(
        machine: Machine,
        request: Request,
        audience: PackageId,
        partition: string | undefined,
        resource?: string | readonly string[],
    ): Promise<Authentication | undefined> {
        // serve a request without a bearer as no one
        const header = request.headers.get("authorization");
        if (header === null) {
            return undefined;
        }

        // verify the universe's or a space's token, bound to the space it calls
        if (JWT_FORM.test(header.slice(BEARER_PREFIX.length))) {
            const verified = await accountObject.Identity.authenticate(
                machine.directory.snapshot,
                request,
                machine.verifier,
                {
                    audience,
                    ...(partition === undefined ? {} : { partition: ANY_PARTITION }),
                    now: machine.clock.now(),
                    ...(resource === undefined ? {} : { resource }),
                },
            );
            if (verified !== undefined && partition !== undefined) {
                const space = await machine.space(schema.identifier("space").parse(partition));
                space.requirePartition(verified);
            }

            return verified;
        }

        // authenticate a test caller by its bearer's subject, a person's in the space it calls
        const now = machine.clock.now();
        const subject = TestBearer.subject(request);
        const assurance = TestBearer.assurance(request, now);
        const tested = TestBearer.authenticate(subject, audience, now, assurance);
        if (partition === undefined) {
            return tested;
        }

        // bind the token to the space it calls
        const kind = principal.user.is(subject) ? "session" : tested.credential.kind;

        return {
            caller: tested.caller,
            credential: { ...tested.credential, kind, scope: partition },
        };
    }

    /** Host a space on the world's machine of a test machine, closed with its lifetime. */
    static async #host(
        world: TestSpaceWorld,
        owner: TestPerson,
        address: { readonly id: Identifier<"space">; readonly account: Identifier<"account"> },
        options: TestSpaceOptions,
        lifetime: {
            /** The test machine hosting the space. */
            readonly machine: TestMachine;
            /** Run a cleanup once the test or the fixture world's build ends. */
            readonly defer: Defer;
            /** The directory the machine's files stay in, a temporary one by default. */
            readonly directory?: string;
            /** The databases of the spaces the machine stores already, held before it follows. */
            readonly databases?: ReadonlyMap<Identifier<"space">, TestDatabase>;
            /** Create a space's database in a fixture world, a new one by default. */
            readonly create?: (space: Identifier<"space">) => Promise<TestDatabase>;
            /** The releases of the servers' packages the machine links from its start. */
            readonly builtins?: readonly PackageRelease[];
        },
    ): Promise<TestSpace> {
        // run the space's servers on the world's machine
        const { machine: test, defer } = lifetime;
        const { simulation, universe, gateway } = world;
        const withForge = TestSpace.#withForge(options);
        for (const server of withForge.servers ?? []) {
            if (!world.servers.includes(server)) {
                world.servers.push(server);
            }
        }
        const machine = await TestSpace.#machine(world, test, options, {
            defer,
            ...(lifetime.directory === undefined ? {} : { directory: lifetime.directory }),
            ...(lifetime.databases === undefined ? {} : { databases: lifetime.databases }),
            ...(lifetime.create === undefined ? {} : { create: lifetime.create }),
            builtins: lifetime.builtins ?? [],
        });
        await gateway.serve(machine);

        // refuse a space whose servers the world's running machine does not ship
        for (const build of withForge.builtins ?? []) {
            const { id } = BuildManifest.package(build.manifest);
            present(machine.distribution.builtins.get(id), `the world machine's builtin '${id}'`);
        }

        // hold the fixture, closed with its lifetime
        const fixture = new TestSpace({
            ...address,
            universe,
            owner,
            machine: machine.id,
            test,
            simulation,
            fixtures: world.fixtures,
            gateway,
            machines: world.machines,
            starts: world.starts,
            telemetry: world.telemetry,
            servers: world.servers,
            stops: world.stops,
            images: world.images,
            defer,
        });
        defer(() => fixture[Symbol.asyncDispose]());

        // let the world open the fixtures' home through the first space it hosts
        if (world.fixtures.opener === undefined) {
            const hosting = { machine: fixture.#test, defer: fixture.#defer };
            world.fixtures.opener = TestSpace.#homeOpener(world, options, hosting, fixture);
        }

        return fixture;
    }

    /** Publish a build with the builds it runs with to the region's forge as its owner. */
    async publish(build: BuildReader, builds: readonly BuildReader[] = []): Promise<Digest> {
        return await TestSpace.#publish(await this.#openedHome(), build, builds);
    }

    /** Set a package's visibility at the region's forge as its owner. */
    async visibility(
        packageId: PackageId,
        visibility: "public" | "unlisted" | "private",
    ): Promise<void> {
        // update the package at its current revision as its owner
        const home = await this.#openedHome();
        const registry = TestSpace.#client(home, registryPackage);
        const current = await registry.package.get({ scope: home.id, id: packageId });
        await registry.package.update({
            spaceId: home.id,
            id: packageId,
            revision: current.revision,
            visibility,
        });
    }

    /** Call a package of the region's forge home as its owner. */
    async homeClient<Handle extends Package>(
        handle: Handle,
    ): Promise<ObjectClient<ObjectsOf<Handle>>> {
        return TestSpace.#client(await this.#openedHome(), handle);
    }

    /** Host an account's home in the space's world on its machine as its owner, with its forge. */
    async home(accountId: Identifier<"account">, owner: TestPerson): Promise<TestSpace> {
        const hosting = { machine: this.#test, defer: this.#defer };

        return await TestSpace.#hostHome(this, owner, accountId, {}, hosting);
    }

    /** Open the fixtures' account's home with its forge, the target of their publishes. */
    #openedHome(): Promise<TestSpace> {
        return TestSpace.#home(this, {}, { machine: this.#test, defer: this.#defer }, this);
    }

    /** Serve the fixtures' account's home with its forge once, with the fixtures' releases. */
    static #home(
        world: TestSpaceWorld,
        options: TestSpaceOptions,
        hosting: TestHosting,
        caller?: TestSpace,
    ): Promise<TestSpace> {
        // open it once per world, through the opener set first
        world.fixtures.opener ??= TestSpace.#homeOpener(world, options, hosting, caller);

        return world.fixtures.opener();
    }

    /** Make an opener of the fixtures' account's home that opens it once. */
    static #homeOpener(
        world: TestSpaceWorld,
        options: TestSpaceOptions,
        hosting: TestHosting,
        caller?: TestSpace,
    ): () => Promise<TestSpace> {
        let opening: Promise<TestSpace> | undefined;

        return () => (opening ??= TestSpace.#openHome(world, options, hosting, caller));
    }

    /** Serve the fixtures' account's home with its forge and releases, each once. */
    static async #openHome(
        world: TestSpaceWorld,
        options: TestSpaceOptions,
        hosting: TestHosting,
        caller?: TestSpace,
    ): Promise<TestSpace> {
        // create the fixtures' account as its owner, who publishes them from its home's forge
        const { universe } = world;
        const owner = await universe.signIn(OWNER_EMAIL);
        await TestSpace.account(universe, owner);
        await universe.simulation.idle();

        // host its home as the owner with its forge
        const fixtures = await TestSpace.#hostHome(
            world,
            owner,
            FIXTURE_ACCOUNT.id,
            options,
            hosting,
            caller,
        );

        // publish nothing in a world holding no fixtures
        if (!(options.isPublishingFixtures ?? true)) {
            return fixtures;
        }

        // publish the fixture package's versions, each once
        const { crypto } = universe.environment;
        for (const version of FIXTURE_VERSIONS) {
            const build = await fixtureBuild(ids.package, version, crypto);
            await TestSpace.#publish(fixtures, build, []);
        }

        return fixtures;
    }

    /** Host an account's home in a world as its owner, serving it with its forge's stack once. */
    static async #hostHome(
        world: TestSpaceWorld,
        owner: TestPerson,
        accountId: Identifier<"account">,
        options: TestSpaceOptions,
        hosting: TestHosting,
        caller?: TestSpace,
    ): Promise<TestSpace> {
        // host the home, or take the caller already at it
        const address = { id: accountObject.Account.home(accountId), account: accountId };
        const home =
            caller?.id === address.id
                ? caller
                : await TestSpace.#host(
                      world,
                      owner,
                      address,
                      { ...options, world, owner },
                      hosting,
                  );

        // serve it with its forge
        await TestSpace.#serveHome(home);

        return home;
    }

    /** Serve an account's home, installing the vault and the forge once. */
    static async #serveHome(home: TestSpace): Promise<void> {
        // serve it, then install them unless the forge is installed
        await home.serve();
        const installed = await home.database
            .snapshot()
            .read(installation.table)
            .findFirst({ where: { name: FORGE_INSTALLATION } });
        if (installed === undefined) {
            for (const each of [VAULT, FORGE]) {
                await home.install(each.build);
            }
        }
    }

    /** Publish a build in an image hoisted with its builds, once per image. */
    static async #publish(
        home: TestSpace,
        build: BuildReader,
        builds: readonly BuildReader[],
    ): Promise<Digest> {
        // store the builds in an image hoisted by package name
        const { machine } = home;
        await using store = await TestBuildStore.create(machine.environment);
        const digests: Record<string, Digest> = {};
        for (const each of builds) {
            digests[each.manifest.package.name] = await store.putIndexed(each);
        }
        const root = await store.putIndexed(build);
        const hoisted = await BuildImage.hoisted(root, digests, (digest) => store.get(digest));
        const image = await store.putImage(hoisted);

        // link an app's bundles
        await new BuildLinker(store, "release").app(image, machine.builds);

        // leave a release the forge published already from this image
        const registry = TestSpace.#client(home, registryPackage);
        const released = BuildManifest.package(build.manifest);
        const items = await registry.release.findMany({
            scope: home.id,
            where: { parent: { id: released.id }, version: released.version },
            limit: 1,
        });
        if (items.some((each) => each.image === image)) {
            return image;
        }

        // push it below the account's handle, then publish the account's packages in it
        const session = TestSpace.#session(home);
        await machine.cache.push(
            store,
            image,
            FIXTURE_ACCOUNT.id,
            session.fetch(registryPackage.id, { partition: home.id }),
        );
        await registry.package.publish({
            spaceId: home.id,
            account: accountObject.account.reference(
                Scope.universe.id,
                accountObject.account.identifier(FIXTURE_ACCOUNT.id),
            ),
            images: [image],
            commit: FIXTURE_COMMIT,
        });

        return image;
    }

    /** Store builds in a machine's build store in turn, each a release of its package. */
    static async #ship(
        builds: TestBuildStore,
        packages: readonly BuildReader[],
    ): Promise<PackageRelease[]> {
        const releases: PackageRelease[] = [];
        for (const build of packages) {
            const { image } = await imageBuild(builds, build, []);
            releases.push({ package: BuildManifest.package(build.manifest), image });
        }

        return releases;
    }

    /** Build what a new world ships beside the platform into the run's store. */
    static async #build(
        environment: Environment<"files" | "process" | "host">,
    ): Promise<SpaceWorld<null>["images"]> {
        // build the empty Home and the stack package
        const { crypto } = environment;
        const home = await MemoryBuild.of(
            PackageVersion.parse({
                id: HOME_PACKAGE,
                name: "@example/home",
                version: HOME_VERSION,
            }),
            [],
            crypto,
        );
        const schedule = {
            ...SETTING_KIND.identity,
            name: backupSchedule.name,
            description: describeSetting(backupSchedule),
        };
        const stack = await MemoryBuild.of(
            PackageVersion.of(installationPackage),
            [schedule],
            crypto,
        );

        // build the setting and workflow packages' releases
        const setting = await testBuild(settingPackage, crypto);
        const workflow = await testBuild(workflowPackage, crypto);

        // build the object package's release for machines to link, loading its kinds' exports in process
        const files = new Map([
            ["destack.json", new TextEncoder().encode(JSON.stringify(objectDefinition))],
        ]);
        const inspect = {
            "./inspect": { path: "server/inspect.js", imports: [], stylesheets: [], assets: [] },
        };
        const objectRelease = await MemoryBuild.of(PackageVersion.of(objectPackage), [], crypto, {
            role: "builtin",
            files,
            outputs: fixtureOutputs({
                server: { runtime: "bun", emit: true, workloads: {}, views: {}, exports: inspect },
            }),
        });

        // store them
        await using store = await testStore(environment);
        const image = async (build: BuildReader) => (await imageBuild(store, build, [])).image;
        const builtins = await TestUniverse.builtins(crypto);

        // list their images
        const images = {
            home: await image(home),
            bootstrap: await Promise.all([stack, objectRelease, setting, workflow].map(image)),
            builtins: await Promise.all(builtins.map(image)),
        };

        // retain them for the runs that restore the world
        await store.retain(
            WORLD_ROOT,
            new Set([images.home, ...images.bootstrap, ...images.builtins]),
        );

        return images;
    }

    /** List the builtin builds a deploy ships: the given ones, then the universe's. */
    static #builtins(options: TestSpaceOptions, universe: readonly BuildReader[]): BuildReader[] {
        // take the given builds, then the universe's builds of the packages they lack
        const given = TestSpace.#withForge(options).builtins ?? [];
        const packages = new Set(given.map((build) => BuildManifest.package(build.manifest).id));
        const others = universe.filter(
            (build) => !packages.has(BuildManifest.package(build.manifest).id),
        );

        return [...given, ...others];
    }

    /** Write a layer of builtin builds once per process, like a deploy's distribution. */
    static async #distribution(
        builtins: readonly BuildReader[],
        environment: Environment<"files" | "process" | "host">,
    ): Promise<Pick<TestUniverseOptions, "distribution" | "layer">> {
        // image each build in the run's store, then write their layer
        await using store = await testStore(environment);
        const images = await Promise.all(
            builtins.map(async (build) => (await imageBuild(store, build, [])).image),
        );
        const layer = await TestDistribution.layer(images, store);
        const distribution = builtins.map((build, index) => ({
            package: BuildManifest.package(build.manifest),
            image: nth(images, index),
        }));

        return { distribution, layer };
    }

    /** Open the session of the fixtures' owner, sending over the home machine's network. */
    static #session(home: TestSpace): Session {
        const { environment } = home.machine;

        return new Session(home.universe.person(OWNER_EMAIL), {
            universe: home.universe.origin,
            send: (request) => environment.network.fetch(request),
            bookmark: new Bookmark(),
            environment,
        });
    }

    /** Call a package of a home as the fixtures' owner, located by the home's machine. */
    static #client<Handle extends Package>(
        home: TestSpace,
        handle: Handle,
    ): ObjectClient<ObjectsOf<Handle>> {
        const { directory } = home.machine;

        return TestSpace.#session(home).client(handle, { partition: home.id, url: directory });
    }

    /** Take a world's options with the region's forge every world serves beside them. */
    static #withForge(options: TestSpaceOptions): TestSpaceOptions {
        // add the forge's packages, servers, builds, resources and follows once
        const forge = FORGE_HOME_OPTIONS;
        const own = options.resources;
        const resources: TestSpaceOptions["resources"] =
            own === undefined || own === forge.resources
                ? forge.resources
                : (directory, environment) => {
                      const added = forge.resources(directory, environment);
                      const given = own(directory, environment);

                      return {
                          providers: [...added.providers, ...given.providers],
                          connectors: [...added.connectors, ...given.connectors],
                      };
                  };

        return {
            ...options,
            packages: union(forge.packages, options.packages),
            servers: union(forge.servers, options.servers),
            builtins: union(forge.builtins, options.builtins),
            connectors: union(forge.connectors, options.connectors),
            providers: union(forge.providers, options.providers),
            tables: union(forge.tables, options.tables),
            follows: union(forge.follows, options.follows),
            resources,
        };
    }

    /** Read the forge's row of a package's release, named by an installation's version. */
    async releaseRow(packageId: PackageId, version: string): Promise<ObjectReference> {
        // open the forge's home, then find the release there
        await this.#openedHome();
        const source = { kind: "release", version } as const;
        const row = await this.machine.cache.release(packageId, source);
        const { scope, id } = present(row, `the release ${version} of ${packageId}`);

        return registryObject.release.reference(scope, id);
    }

    /** Wait until the machine serves the space live, refusing the failures its servers report. */
    async serve(): Promise<TestSpace> {
        // run the machine's follow again after a stop, then wait until it serves the space live
        if (!this.stops.has(this.machine.id)) {
            this.stops.set(this.machine.id, await TestSpace.#follow(this.machine, this.#defer));
        }
        await this.simulation.idle();
        const store = await (await this.space).store();
        await store.ready(testSignal());
        await this.simulation.idle();
        this.#store = store;

        // refuse what the servers reported meanwhile
        const failures = this.#takeFailures();
        if (failures.length > 0) {
            throw new AggregateError(failures, "the space's servers reported failures");
        }

        return this;
    }

    /** Stop the machine hosting the space: its follow and every space it serves. */
    async stop(): Promise<void> {
        const stop = this.stops.get(this.machine.id);
        this.stops.delete(this.machine.id);
        await stop?.();
    }

    /** Start the machine hosting the space again with some options changed. */
    async start(
        changes: Pick<
            TestSpaceOptions,
            | "roles"
            | "isEnforcingEntitlements"
            | "isPublicOnly"
            | "runtime"
            | "servers"
            | "builtins"
            | "destack"
        >,
    ): Promise<void> {
        await this.stop();
        await present(
            this.starts.get(this.#machineId),
            `the start of '${this.#machineId}'`,
        )(changes);
    }

    /** Start the machine again with some options changed, until it serves the space. */
    async restart(changes: Parameters<TestSpace["start"]>[0]): Promise<TestSpace> {
        await this.start(changes);

        return await this.serve();
    }

    /** Read the store of the start serving the space now. */
    async store(): Promise<ObjectStore> {
        return await (await this.space).store();
    }

    /** Read the installed set main applied, each at its revision and the image it runs. */
    async installed(): Promise<readonly InstallationBuild[]> {
        return (await (await this.space).installed("forges")).installed;
    }

    /** Take the distinct refusals the machine's servers reported since the last take. */
    takeRefusals(): Refusal[] {
        return TestSpace.#distinct(this.#takeFailures());
    }

    /** Take what the machine's servers reported, requiring exactly these refusals, each once. */
    expectRefusals(refusals: readonly Refusal[]): void {
        expect(this.takeRefusals()).toEqual(refusals);
    }

    /** Take the refusals of the failures the world captured since the last take. */
    #takeFailures(): Refusal[] {
        return Refusal.take(this.telemetry);
    }

    /** Read the distinct refusals an opening or apply failed with, none when it succeeds. */
    static async refusals(applying: Promise<unknown>): Promise<readonly Refusal[]> {
        // take a settled call, the refusal it answers itself, or the servers' reports
        return await applying.then(
            () => [],
            (error: unknown) => {
                // read each reported failure's cause
                if (error instanceof AggregateError) {
                    const errors: unknown[] = error.errors;

                    return TestSpace.#distinct(errors);
                }
                // read a refusal the call answered
                else if (Failure.isDeclared(error)) {
                    const { code, reason, message } = Failure.of(error);

                    return [[code, reason, message] as const];
                }
                // rethrow any other failure
                else {
                    throw error;
                }
            },
        );
    }

    /** Read each captured refusal once, while the stack retries a refused apply. */
    static #distinct(failures: readonly unknown[]): Refusal[] {
        const refusals = new Map<string, Refusal>();
        for (const each of failures) {
            const refusal = schema
                .tuple([schema.string(), schema.string(), schema.string()])
                .parse(each);
            refusals.set(refusal.join(" "), refusal);
        }

        return [...refusals.values()];
    }

    /** Suspend or resume the space at the universe as its owner, followed by its machine. */
    async change(action: "suspend" | "resume"): Promise<void> {
        // call the universe as the owner
        await this.owner.client(accountPackage).space[action]({
            accountId: this.account,
            id: this.id,
        });

        // wait until the space's row arrives at the machine, then run the world idle mirroring it
        await this.simulation.idle();
        await this.database.log.waitUntil(async () => {
            const [row] = await this.database
                .snapshot()
                .read(accountObject.space.table)
                .findMany({ where: { id: this.id } });

            return (row?.suspendedAt !== null) === (action === "suspend");
        }, new AbortController().signal);
        await this.simulation.idle();
    }

    /** The space's buckets. */
    async buckets(): Promise<CatalogueBucketHost> {
        return (await this.space).buckets;
    }

    /** The space's own builds, reading through to the machine's. */
    async builds(): Promise<BuildStore> {
        return (await this.space).builds;
    }

    /** Index the space's builds, each index attached to its build, until the test ends. */
    index(): Promise<GraphIndex> {
        this.#index ??= (async () => {
            const index = new GraphIndex(
                this.database,
                await this.builds(),
                this.environment.files,
            );
            this.#defer(() => index[Symbol.asyncDispose]());

            return index;
        })();

        return this.#index;
    }

    /** Push a compiling build's files and graph as its compile's runner, then complete it. */
    async storeBuild(
        runner: TestCaller,
        target: { readonly spaceId: Identifier<"space">; readonly id: Identifier<"build"> },
        reader: BuildReader,
    ): Promise<readonly Digest[]> {
        // push the build to the space's builds mount, recording each file uploaded
        const { fetch } = runner.endpoint(installationPackage);
        const uploaded: Digest[] = [];
        const pushing = new RemoteBuildStore(`${SPACE_URL}${PUSH_PATH}/`, async (request) => {
            // record the objects the space lacks, for the push to write next
            const asked = request.clone();
            const answer = await fetch(request);
            if (new URL(request.url).pathname.endsWith("/has")) {
                const objects = schema.array(BuildObject.reference).parse(await asked.json());
                const stored = schema.array(schema.boolean()).parse(await answer.clone().json());
                const lacking = objects.filter((_object, index) => stored[index] !== true);
                uploaded.push(...lacking.map((each) => each.digest));
            }

            return answer;
        });
        await using store = await TestBuildStore.create(this.machine.environment);
        const root = await store.put(reader);
        const image = await store.putImage(BuildImage.of(root));

        // attach its graph as its builder does and push it
        await store.attachGraph(root, await fixtureGraph(reader));
        await pushing.push(store, [image]);

        // complete the build's compile with the image and the outputs it asked for
        const built = await this.database
            .snapshot()
            .read(object.build.table)
            .findFirst({ where: { id: target.id } });
        const outputs = present(built, `build '${target.id}'`).outputs;
        await this.endCompile(runner, target.id, {
            method: "complete",
            output: { image, outputs: present(outputs, "the outputs compiled") },
        });

        return uploaded;
    }

    /** Wait for a build's open compile step until its runner completes or fails it. */
    async compileStep(buildId: Identifier<"build">) {
        // read the build's compile run and its open placed job
        const open = async () => {
            // read the build's compile run by its key
            const view = this.database.snapshot();
            const run = await view
                .read(object.compile.run.table)
                .findFirst({ where: { key: buildId } });

            // follow the step's job identifier to the open job row
            const step =
                run === undefined
                    ? undefined
                    : await view.read(object.compile.step.table).findFirst({
                          where: {
                              parent: { id: run.id },
                              jobId: { isNotNull: true },
                              completedAt: { isNull: true },
                          },
                      });

            return step?.jobId == null
                ? undefined
                : await view.read(job.table).findFirst({
                      where: { id: schema.identifier(job.name).parse(step.jobId) },
                  });
        };

        // wait until the build's run placed it
        await this.simulation.idle();
        await this.database.log.waitUntil(
            async () => (await open()) !== undefined,
            new AbortController().signal,
        );

        return present(await open(), `the open compile job of build '${buildId}'`);
    }

    /** End a build's open compile job as its runner, answering the build once finished. */
    async endCompile(
        runner: TestCaller,
        buildId: Identifier<"build">,
        end:
            | { readonly method: "complete"; readonly output: JsonObject }
            | { readonly method: "fail"; readonly failure: Failure },
    ) {
        // end the job as the runner
        const placed = await this.compileStep(buildId);
        const objects = present(this.#store, `the store of space '${this.id}'`);
        const caller = AccessContext.of(Caller.of(runner.subject), objects.clock.now());
        const { method, ...input } = end;
        await objects.mutate(caller, {
            id: RequestId.create(this.machine.environment),
            calls: [
                job.call(method, { ...job.target({ scope: this.id, id: placed.id }), ...input }),
            ],
        });

        return this.finished(buildId);
    }

    /** Wait until a build finished, answering it. */
    async finished(buildId: Identifier<"build">) {
        // read the build
        const read = () =>
            this.database
                .snapshot()
                .read(object.build.table)
                .findFirst({ where: { id: buildId } });

        // wait until its run recorded its outcome
        await this.simulation.idle();
        await this.database.log.waitUntil(
            async () => ((await read())?.finishedAt ?? null) !== null,
            new AbortController().signal,
        );

        return present(await read(), `build '${buildId}'`);
    }

    /** Describe the revision a submission of a build records for an installation. */
    async describeRevision(
        target: Pick<Installation, "name">,
        reader: BuildReader,
    ): Promise<object.InstallationRevisionSpec> {
        // read the options a submission describes with
        const space = await this.space;
        const options = { space, blobs: space.blobs };

        // make an image of the build alone in the space's store
        const { image } = await this.#image(reader, []);

        return InstallationTarget.describe(image, options);
    }

    /** Store a build in an image with the builds it runs with, answering its image and root. */
    async #image(
        reader: BuildReader,
        builds: readonly BuildReader[],
    ): Promise<{ readonly image: Digest; readonly root: Digest }> {
        // put each build and their image in the space's store
        const stored = await this.builds();

        return await imageBuild(stored, reader, builds);
    }

    /** Store a build with its graph, the fixture's by default, and record it succeeded now. */
    async recordBuild(
        reader: BuildReader,
        modules?: readonly graph.Module[],
        builds: readonly BuildReader[] = [],
    ): Promise<{ readonly kind: "build"; readonly build: Identifier<"build"> }> {
        // put the build and its image in the build store
        const { database } = this;
        const packages = await this.builds();
        const { image, root } = await this.#image(reader, builds);
        await packages.attachGraph(root, modules ?? (await fixtureGraph(reader)));

        // link its bundles
        await new BuildLinker(packages, "release").app(image, this.machine.builds);

        // record it succeeded now, like the build of a commit
        const id = Identifier.create("build", this.machine.environment);
        const now = this.machine.clock.now();
        const digits = id.slice(id.indexOf("-") + 1).replaceAll("-", "");
        const source = { ...fixtureSource(), commit: Commit.parse(digits.padStart(40, "0")) };
        await database.transaction(
            async (transaction) =>
                await transaction.insert(object.build.table).values({
                    id,
                    scope: this.id,
                    source,
                    key: object.Build.key({
                        source,
                        outputs: null,
                        version: null,
                        ...this.machine.toolchain,
                    }),
                    commit: source.commit,
                    runnerScope: Scope.universe.id,
                    runnerId: this.machine.id,
                    outputs: ["bun"],
                    state: "succeeded",
                    image,
                    startedAt: now,
                    finishedAt: now,
                    createdAt: now,
                    updatedAt: now,
                }),
        );

        // insert the build's own scope inside its space's, like its creation
        await insertBuildScope(database, this.id, id);

        return { kind: "build", build: id };
    }

    /** Put a package's fixture release in the build store as the space's build of it. */
    async release(
        packageId: PackageId,
        version: string,
    ): Promise<{
        readonly id: Identifier<"build">;
        readonly image: Digest;
        readonly recorded: Pick<object.InstallationRevision, "release" | "declarations">;
    }> {
        // replicate the forge's release into the build store, and record it as the space's build
        const image = await this.machine.cache.resolve(packageId, version);
        const space = await this.space;
        const reader = await space.root(packageId, image);
        const release = { package: packageId, version, image };
        const inserted = await insertRelease(
            this.database,
            this.id,
            release,
            Object.keys(reader.manifest.outputs),
            this.machine,
        );

        // record the release and declarations a revision of it plans its upgrade from
        const declarations = await space.blobs.writeJson(await reader.declarations());

        return { ...inserted, recorded: { release: version, declarations } };
    }

    /** The space's socket registry, shared by its starts. */
    async sockets(): Promise<SocketRegistry> {
        return this.machine.socketRegistry;
    }

    /** Call the space through its machine as a subject, or as the principal an identifier names. */
    as(caller: string | Subject): TestCaller {
        return new TestCaller(this, caller);
    }

    /** Call the space as a person, carrying the token their client exchanges for it. */
    person(
        person: TestPerson,
        partition: Identifier<"space"> | Identifier<"account"> = this.id,
    ): TestCaller {
        // sign each request with the person's token for the called package, bound to the space or the account it is the home of
        const signing: TestScope = {
            scope: this.scope,
            environment: this.environment,
            simulation: this.simulation,
            server: (handle) => this.server(handle),
            type: (typeReference) => this.type(typeReference),
            named: (name) => this.named(name),
            sign: async (request, signer) => {
                // exchange the person's token for the package, and send it as the bearer
                const { accessToken } = await person.exchange(signer.audience, { partition });
                const headers = new Headers(request.headers);
                headers.set("authorization", `${BEARER_PREFIX}${accessToken}`);

                return new Request(request, { headers });
            },
            host: () => this.host(),
        };

        return new TestCaller(signing, person.subject);
    }

    /** Call a package the space serves through its machine, at the package's mount. */
    server(handle: Package): { readonly fetch: (request: Request) => Promise<Response> } {
        return {
            fetch: async (request) => {
                // mount the request's path below the space and the package on the machine's origin
                const called = new URL(request.url);
                const mounted = `${SpaceMount.url(this.machine.origin, this.id)}${PackageMount.path(handle.id)}`;

                return await this.machine.serve(
                    new Request(`${mounted}${called.pathname}${called.search}`, request),
                );
            },
        };
    }

    /** Read a type the space's served store serves, with its package. */
    type(
        typeReference: ObjectTypeReference,
    ): { readonly type: ObjectType; readonly handle: Package } | undefined {
        const key = ObjectTypeReference.key(typeReference);

        return this.#types().find(
            (each) => ObjectTypeReference.key(each.type.typeReference) === key,
        );
    }

    /** Read the one type of a name the space's served store serves, refusing a shared name. */
    named(name: string): { readonly type: ObjectType; readonly handle: Package } | undefined {
        const found = this.#types().filter((each) => each.type.name === name);
        if (found.length > 1) {
            throw new TypeError(`two packages the space serves declare '${name}'`);
        }

        return found[0];
    }

    /** Read the host with the sockets the space's packages accept, another one after a restart. */
    host(): SocketHost {
        return this.machine.sockets;
    }

    /** Sign a request as a test caller by its bearer, like the world's machines. */
    async sign(request: Request, signer: TestSigner): Promise<Request> {
        const headers = new Headers(request.headers);
        for (const [name, value] of Object.entries(
            TestBearer.headers(signer.subject, signer.actors, signer.isSteppedUp),
        )) {
            headers.set(name, value);
        }

        return new Request(request, { headers });
    }

    /** List the types the served store's packages serve, each with its package. */
    #types(): { readonly type: ObjectType; readonly handle: Package }[] {
        const store = this.#store;
        if (store === undefined) {
            throw new TypeError(`the space '${this.id}' is called before it serves`);
        }

        return store.packages.flatMap((handler) =>
            Object.values(handler.package.objects)
                .filter((declared): declared is ObjectType => declared instanceof ObjectType)
                .map((type) => ({ type, handle: handler.package })),
        );
    }

    /** Install a build as the owner, approving its plan. */
    async install(
        build: BuildReader,
        options: {
            /** The targets it selects for its package's declarations, none by default. */
            readonly bindings?: Installation["bindings"];
            /** The builds of the packages it requires, none by default. */
            readonly builds?: readonly BuildReader[];
            /** Whether the space lets its views run in Home's page, untrusted by default. */
            readonly trust?: Installation["trust"];
        } = {},
    ): Promise<Identifier<"installation">> {
        // follow a release the machine ships, else publish the build with those it requires at the region's forge
        const released = BuildManifest.package(build.manifest);
        const isDistributed = this.machine.distribution.builtins.has(released.id);
        if (!isDistributed) {
            await this.publish(build, options.builds);
        }

        // create it as the owner, named by its package
        const stacks = this.as(this.owner.subject).client(installationPackage);
        const name = released.name.slice(released.name.lastIndexOf("/") + 1);
        const { id } = await stacks.installation.create({
            scope: this.id,
            packageId: released.id,
            name,
            source: isDistributed
                ? { kind: "distribution" }
                : { kind: "release", version: released.version },
            bindings: options.bindings ?? {},
            trust: options.trust ?? "untrusted",
        });

        // approve the plan it waits on and wait until the machine serves it
        await this.approve(id);

        // fail with the refusals its servers reported, else one its rollout refuses to deploy
        await this.settle();
        const [deployed] = await this.database
            .select()
            .from(installation.table)
            .where(eq(installation.table.id, id));
        const installed = present(deployed, `the installation '${name}'`);
        if (installation.progress(installed) === "failed") {
            const failed = installation.cause(installed)?.condition;
            throw new Error(
                `the installation '${name}' failed: '${failed?.reason}': ${failed?.message}`,
            );
        }

        return id;
    }

    /** Update a build's package installation to its release as the owner, approving the plan. */
    async update(build: BuildReader): Promise<void> {
        // publish the release, then move the installation of its package to it
        const released = BuildManifest.package(build.manifest);
        await this.publish(build);
        const installations = this.as(this.owner.subject).client(installationPackage).installation;
        const [found] = await installations.findMany({
            scope: this.id,
            where: { packageId: released.id },
        });
        const { id } = present(found, `the installation of '${released.name}'`);
        await installations.update({
            scope: this.id,
            id,
            source: { kind: "release", version: released.version },
        });

        // approve the plan it waits on and wait until the machine serves it
        await this.approve(id);
        await this.settle();
    }

    /** Read the running instance of an installation's deployment of a release. */
    async instance(
        installationId: Identifier<"installation">,
        release: string,
    ): Promise<Identifier<"instance">> {
        const { deployment, instance } = object;
        const [row] = await this.database
            .select({ id: instance.table.id })
            .from(instance.table)
            .innerJoin(deployment.table, eq(instance.table.deploymentId, deployment.table.id))
            .where(
                and(
                    eq(deployment.table.installationId, installationId),
                    eq(deployment.table.release, release),
                    eq(instance.table.status, "running"),
                ),
            );

        return present(row, `the running instance of ${installationId} at ${release}`).id;
    }

    /** Uninstall an installation by its name as the owner, and let the machine settle it. */
    async uninstall(name: string): Promise<void> {
        // find the installation as the owner, then delete it
        const installations = this.as(this.owner.subject).client(installationPackage).installation;
        const [found] = await installations.findMany({ scope: this.id, where: { name } });
        const installed = present(found, `installation '${name}'`);
        await installations.delete({ scope: this.id, id: installed.id });
        await this.settle();
    }

    /** Approve as the owner the plan an installation waits on, answering it or null. */
    async approve(id: Identifier<"installation">): Promise<Plan | null> {
        // decide the approval of a plan waiting for it
        await this.simulation.idle();
        const owner = this.as(this.owner.subject);
        const stacks = owner.client(installationPackage);
        const waiting = await stacks.installation.get({ scope: this.id, id });
        if (installation.cause(waiting)?.condition?.reason !== AWAITING_APPROVAL) {
            return null;
        }
        const planned = await stacks.installation.plan({ scope: this.id, id });
        const { plan, approval } = present(planned, `the plan of installation ${id}`);
        await owner.client(objectPackage).approval.approve({
            scope: this.id,
            id: present(approval, `the approval of installation ${id}`).id,
        });
        await this.settle();

        return plan;
    }

    /** Let the machine settle, failing with the failures its servers reported meanwhile. */
    async settle(): Promise<void> {
        // settle the machine
        await this.simulation.idle();

        // fail with the servers' reported failures
        const failures = this.#takeFailures();
        if (failures.length > 0) {
            const messages = failures.map((failure) => Failure.of(failure).message);
            throw new AggregateError(
                failures,
                `the space's controllers failed: '${messages.join("', '")}'`,
            );
        }
    }

    /** Give a role in the space exactly some permissions as its owner, relating new members. */
    async role(
        name: string,
        permissions: readonly RolePermission[],
        members: readonly Subject[],
    ): Promise<void> {
        // create the role as the owner stepped up, or replace the permissions of the one of that name
        const access = this.person(await this.universe.elevate(this.owner)).client(objectPackage);
        const [found] = await access.role.findMany({ scope: this.id, where: { name } });
        const granted = [...permissions];
        const { id } =
            found === undefined
                ? await access.role.create({
                      scope: this.id,
                      name,
                      description: name,
                      permissions: granted,
                  })
                : await access.role.update({ scope: this.id, id: found.id, permissions: granted });

        // relate each member not related through it yet
        const related = await access.relationship.findMany({
            scope: this.id,
            where: { roleId: id },
        });
        const spaced = accountObject.space.reference(this.account, this.id);
        for (const subject of members.filter(
            (each) => !related.some((row) => row.subject.id === each.id),
        )) {
            await access.relationship.create({
                object: spaced,
                role: role.reference(this.id, id),
                subject,
            });
        }
        await this.settle();
    }

    /** Connect to a served space's handoff as a caller on this space's machine. */
    handoff(caller: TestCaller): TransferHandoff {
        // send each request signed as the caller to the served stack package
        const { fetch } = caller.endpoint(installationPackage);

        return TransferHandoff.connect(
            SPACE_URL,
            (request) => fetch(request),
            this.machine.environment,
        );
    }

    /** Fail on reports the test never took as refusals. */
    async [Symbol.asyncDispose](): Promise<void> {
        const failures = this.#takeFailures();
        if (failures.length > 0) {
            throw new AggregateError(failures, "the space's servers reported failures");
        }
    }
}

/** Where a fixture hosts a space: its test machine, cleanups, files and databases. */
interface TestHosting {
    /** The test machine hosting the space. */
    readonly machine: TestMachine;
    /** Run a cleanup once the test or the fixture world's build ends. */
    readonly defer: Defer;
    /** The directory the machine's files stay in, a temporary one by default. */
    readonly directory?: string;
    /** Create a space's database in a fixture world, a new one by default. */
    readonly create?: (space: Identifier<"space">) => Promise<TestDatabase>;
}

/** The world spaces share: simulation, universe, forges, gateway and machines. */
export type TestSpaceWorld = Pick<
    TestSpace,
    | "simulation"
    | "universe"
    | "fixtures"
    | "gateway"
    | "machines"
    | "starts"
    | "telemetry"
    | "servers"
    | "stops"
    | "images"
>;

/** The options shaping a fixture's world: all but the runtime, used only by its machine. */
export type SpaceFixtureOptions = Omit<TestSpaceOptions, "runtime">;

/** How a test opens a space and the machine hosting it. */
export interface TestSpaceOptions {
    /** Optional regional bucket storing space snapshots, blobs and buckets. */
    readonly bucket?: Bucket;
    /** Space pool activation policy, defaulting to on-demand. */
    readonly activation?: ActivationPolicy;
    /** The roles the hosting machine serves, `["host", "runner"]` by default. */
    readonly roles?: readonly Machine["roles"][number][];
    /** Whether the hosting machine checks use against entitlements, false by default. */
    readonly isEnforcingEntitlements?: boolean;
    /** Whether the account's hostname requests reach the hosting machine, true by default. */
    readonly isServingHostnames?: boolean;
    /** Whether the hosting machine restricts sandbox egress to public hosts, false by default. */
    readonly isPublicOnly?: boolean;
    /** The version of Destack the hosting machine runs, this source's by default. */
    readonly destack?: string;
    /** The runtime the machine runs workloads on, given its scheduler and builds. */
    readonly runtime?: (machine: {
        readonly scheduler: Scheduler;
        readonly builds: Pick<BuildStore, "root">;
    }) => Runtime;
    /** The packages the space serves beside the stack's, with tables in its database. */
    readonly packages?: readonly Pick<Package, "objects" | "tables" | "protocols">[];
    /** The types the space follows beside its own, with replicas in its database. */
    readonly follows?: readonly ObjectType[];
    /** The host's tables in addition to the space's. */
    readonly tables?: readonly Table[];
    /** The world the space joins: its simulation, universe and registry, a new one by default. */
    readonly world?: TestSpaceWorld;
    /** The regions a new universe declares, Europe alone by default. */
    readonly regions?: TestUniverseOptions["regions"];
    /** The handles a new universe's platform publishes under, none by default. */
    readonly publishers?: TestUniverseOptions["publishers"];
    /** The owner of the space, a new sign-up by default, such as a move's source's owner. */
    readonly owner?: TestPerson;
    /** The origin the test serves the hosting machine at, its published one by default. */
    readonly origin?: string;
    /** The machine hosting the space, the managed machine by default. */
    readonly machine?: TestMachine;
    /** The servers the store runs, with their packages' installations in its process. */
    readonly servers?: readonly PackageServer[];
    /** The builds the machine links of its servers' packages, fixed before the space serves. */
    readonly builtins?: readonly BuildReader[];
    /** The providers the machine's volumes offer beside its database host. */
    readonly providers?: readonly (SpaceProvider | StoreProvider)[];
    /** The moment a fixture world starts at, read by a restoring simulation's clock. */
    readonly start?: number;
    /** The machine's connectors of bound resources such as mail, none by default. */
    readonly connectors?: readonly Connector[];
    /** The machine's resources below its files, such as Git storage, opened per hosting. */
    readonly resources?: (
        directory: string,
        environment: Environment<HostCapability>,
    ) => {
        /** The providers placing the resources below the directory. */
        readonly providers: readonly (SpaceProvider | StoreProvider)[];
        /** The connectors opening them there. */
        readonly connectors: readonly Connector[];
    };
    /** The existing account a space opens in, the fixture's account created anew by default. */
    readonly account?: Identifier<"account">;
    /** The space's identifier, the fixture's by default. */
    readonly id?: Identifier<"space">;
    /** The space's name in its account, `space` by default. */
    readonly name?: string;
    /** The packages the universe's spaces install at their creation, the fixture's by default. */
    readonly installations?: Installations;
    /** The builds the registry publishes before the space's birth, such as its Home's. */
    readonly releases?: readonly BuildReader[];
    /** Whether the region's forge holds the fixtures' account and releases, true by default. */
    readonly isPublishingFixtures?: boolean;
}

/** Refuse an option a fixture world leaves unset: it makes another space or universe. */
function refuseWorldOption(key: (typeof WORLD_OPTIONS)[number]): never {
    throw new TypeError(`fixture world is invalid: option '${key}' makes another world`);
}

/** Reconcile one key of a served type's controller once, else project the object of its key. */
export async function reconcile(
    store: ObjectStore,
    name: string,
    key: Readonly<Record<string, string>>,
): Promise<void> {
    // see the key changed at each commit after the reconciliation waits
    const { log } = store.database;
    const settled = new AbortController();
    const changed = async () => {
        const { sequence } = await log.position();
        await log.waitUntil(async () => (await log.position()).sequence > sequence, settled.signal);
    };
    const reconciliation = { signal: new AbortController().signal, changed, after: [] };

    // reconcile the key's rows through the controller of the name, else project the key
    const sets = store.control();
    const controller = sets.flatMap((set) => set.controllers).find((each) => each.name === name);
    const projection = sets.flatMap((set) => set.projections).find((each) => each.name === name);
    try {
        if (controller !== undefined && "reconcile" in controller) {
            const rows = await store.database
                .snapshot()
                .read(controller.table)
                .findMany({ where: key });
            await controller.reconcile(rows, { ...reconciliation, key: canonicalize(key) });
        } else if (projection !== undefined) {
            const value = present(key[projection.key], `the ${projection.key} key`);
            await projection.project(value, { ...reconciliation, key: value });
        } else {
            throw new TypeError(
                `the fixture serves no converging controller or projection '${name}'`,
            );
        }
    } finally {
        settled.abort();
    }
}

/** Run some controllers and cursors until they idle. */
export async function settle(database: DatabaseConnection, control: ControllerSet): Promise<void> {
    // run the loop until it idles
    const loop = new ControlLoop(database, [control]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();
    await tasks.close();
}

/** Join two lists, the added items first, each item once. */
function union<Item>(added: readonly Item[] | undefined, own: readonly Item[] | undefined): Item[] {
    return [...new Set([...(added ?? []), ...(own ?? [])])];
}
