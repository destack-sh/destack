import { TelemetryScope } from "@destack/telemetry";
import { testHost } from "@destack/test/host";
import { NpmMirror } from "./npm.ts";
import { bucket, installation, Instance } from "@destack/installation/object";
import * as stackObject from "@destack/installation/object";
import { InstallationFollow } from "@destack/installation/client";
import { vault } from "@destack/vault/object";
import {
    approval,
    type InstanceOf,
    type ObjectType,
    type Package,
    PackageMount,
    SpaceMount,
} from "@destack/object";
import {
    type Environment,
    type FileSystem,
    FileSystemError,
    type ServerSocket,
} from "@destack/environment";
import { type CapturedRecord, TestTelemetry } from "@destack/telemetry/test";
import { Refusal } from "../../test/refusal.ts";
import { basename, dirname, join } from "node:path";
import { Account, type RegionCode } from "@destack/account/object";
import { principal, type StepUp } from "@destack/access";
import { eq, Table } from "@destack/db";
import { PackageVersion } from "@destack/package";
import type { Login } from "@destack/account/native";
import { freshHandle, type TestPerson } from "@destack/account/test";
import type { DatabaseConnection } from "@destack/db/database";
import { TestDatabase, type TestRun } from "@destack/db/test";
import { Simulation, SimulatedClock, type SimulationImage } from "@destack/environment/simulation";
import { MemoryKeychain } from "@destack/identity";
import { ObjectCollection } from "@destack/object/client";
import { type Digest, Identifier, nth, schema, present } from "@destack/schema";
import type { PackageId } from "@destack/package";
import type { HostListening, HostSocketAttachment, SocketRefusal } from "@destack/object/workload";
import { type BuildReader, BuildManifest } from "@destack/package/manifest";
import installationPackage from "@destack/installation/package";
import { Scope } from "@destack/sync";
import { beforeAll, inject, onTestFinished } from "@destack/test";
import { testImageStore } from "@destack/test/scenario";
import { testSimulation, testSimulationOptions } from "@destack/test/world";
import { Universe } from "@destack/universe";
import { TEST_UNIVERSE, TestUniverse, UniverseWorld } from "@destack/universe/test";
import { TUNNEL_PATH } from "@destack/tunnel";
import type { MachineEnrollment } from "../device/object/index.ts";
import machinePackage from "../../package.ts";
import type { LocalBuildStoreOptions } from "@destack/build";
import { Computer, type ComputerOptions, MACHINE_KEYS } from "../computer.ts";
import {
    LoopbackEndpoint,
    ENDPOINT_FILE,
    ENDPOINT_FORMAT,
    ENDPOINT_MODE,
} from "../process/index.ts";
import { BuildStore } from "@destack/build/store";
import { TestDistribution, type TestPublisher } from "./distribution.ts";
import { Toolchain } from "@destack/check/toolchain";
import accountPackage from "@destack/account/package";

/** The lines of compiler output a failure shows, enough for a stack trace and its context. */
const FAILURE_COMPILER_LINES = 40;
/** When every simulation starts: 16 October 2026, UTC. */
const START = Date.UTC(2026, 9, 16);

/** The seed of every simulation's randomness. */
const SEED = 1;

/** The email the computers' owner signs up with. */
export const OWNER_EMAIL = "owner@example.test";

/** The board fixture installed as `work` in the owner's home. */
export const WORK_BOARD: readonly TestInstall[] = [{ fixture: "board", name: "work" }];

/** The node the owner's browser runs as in the simulated network. */
const BROWSER_NODE = "browser";

/** The node of the computers' state directories, over the host's files. */
export const FILES_NODE = "files";

/** The name the universe's keys take in a world's images. */
const UNIVERSE_MOUNT = "universe";

/** The name the universe's database takes in a world's images. */
const UNIVERSE_DATABASE_MOUNT = "database/universe";

/** The port HTTPS origins answer at, which the universe's origin leaves implicit. */
const HTTPS_PORT = 443;

/** The node the region's relay runs as in the simulated network. */
export const RELAY_NODE = "relay";

/** The region the owner and the managed machine live in. */
export const REGION: RegionCode = "eu";

/** The characters of a machine identifier a test name uses: its UUID's last group. */
const NAME_SUFFIX_LENGTH = 12;

/** How long a computer waits for rows to arrive: 10 s, far above their milliseconds. */
const RECEIVE_MILLISECONDS = 10_000;

/** The wait for a space to get ready: 30 s, nine restarts of about a second, tripled under load. */
const READY_MILLISECONDS = 30_000;

/** How long an install may take to apply: 45 s, a ~30 s pull inside a scenario's 60 s. */
const INSTALL_MILLISECONDS = 45_000;

/** What a test computer's resources live as long as: the test, or a fixture world's build. */
type Defer = (cleanup: () => Promise<void> | void) => void;

/** The longest a home image build takes: about 6x the 15.9 s it takes locally, for slower CI runners. */
const BUILD_MILLISECONDS = 100_000;

/** The name of the universe's image in the run. */
const UNIVERSE_IMAGE = "world/machine.universe";

/** The mount of a home fixture's value in its world's images. */
const HOME_MOUNT = "world";

/** A computer's state in an image: its state directory and its keychains' secrets. */
export const TestComputerImage = schema.object({
    /** The state directory in the image. */
    directory: schema.string(),
    /** The secrets of the keychains, by service and name. */
    keychains: schema.record(schema.string(), schema.record(schema.string(), schema.string())),
});
/** A computer's state in an image. */
export type TestComputerImage = schema.Infer<typeof TestComputerImage>;

/** What a home fixture built: the universe, the cloud computer's state, the login. */
const HomeWorld = schema.object({
    /** The universe's keys and its people's sign-ins. */
    universe: UniverseWorld,
    /** The cloud computer's state directory in the run's directory. */
    directory: schema.string(),
    /** The secrets of the cloud computer's keychains, by service and name. */
    keychains: schema.record(schema.string(), schema.record(schema.string(), schema.string())),
    /** The owner's login on the cloud computer's device. */
    login: schema.identifier("login"),
    /** The accounts of the organizations the owner created, by handle. */
    organizations: schema.record(schema.string(), schema.identifier("account")),
});
/** What a home fixture built. */
type HomeWorld = schema.Infer<typeof HomeWorld>;

/** An organization the owner creates in a home's fixture world: its handle and its name. */
export interface TestOrganization {
    /** The organization's handle. */
    readonly handle: string;
    /** The organization's name. */
    readonly name: string;
}

/** The organization publishing the tests' packages, which a home's fixture world creates. */
export const PUBLISHER: TestOrganization = { handle: "example", name: "Example" };

/** What the owner's home starts with beside the cloud computer's options. */
export interface TestHomeOptions extends Omit<
    TestComputerOptions,
    "region" | "directory" | "keychains"
> {
    /** The organizations the owner created, each serving its home, none by default. */
    readonly organizations?: readonly TestOrganization[];
    /** The fixtures installed in the owner's home under their names, none by default. */
    readonly installs?: readonly TestInstall[];
    /** The fixtures the owner publishes for the organization their names give, none by default. */
    readonly published?: readonly string[];
    /** The world the home is built in, a copy of the run's home world by default. */
    readonly world?: TestWorld;
}

/** A fixture package a home's fixture world publishes and installs in the owner's home. */
export interface TestInstall {
    /** The fixture's directory name below `tests/fixture`, such as `board`. */
    readonly fixture: string;
    /** The installation's name, such as `work`. */
    readonly name: string;
}

/** A home fixture: the organizations, installs and releases written on the owner's home. */
export interface HomeFixture {
    /** Its name in its run, by its contents. */
    readonly name: string;
    /** The organizations the owner creates. */
    readonly organizations: readonly TestOrganization[];
    /** The fixtures installed in the owner's home. */
    readonly installs: readonly TestInstall[];
    /** The fixtures published as latest. */
    readonly published: readonly string[];
}

/** A test universe on a simulation's network, with what its computers ship and its owner. */
export interface TestWorld {
    /** The simulation whose clock and network every node runs on. */
    readonly simulation: Simulation;
    /** The universe, answering at its origin on the simulated network. */
    readonly universe: TestUniverse;
    /** What the computers ship. */
    readonly distribution: TestDistribution;
    /** The owner, signed up at the universe. */
    readonly owner: TestPerson;
    /** The exceptions the world's nodes captured, which a test takes or fails on. */
    readonly telemetry: TestTelemetry;
}

/** What a test computer runs with beside its world. */
export interface TestComputerOptions {
    /** The node the computer runs as on the simulated network, a new one by default. */
    readonly node?: string;
    /** The region whose managed machine the computer runs, a personal machine by default. */
    readonly region?: RegionCode;
    /** The relay the computer tunnels through once enrolled, none by default. */
    readonly relay?: ComputerOptions["relay"];
    /** Run the machine's instances through an egress, as Bun processes by default. */
    readonly runtime?: ComputerOptions["runtime"];
    /** The installed distribution the machine stages and activates, none by default. */
    readonly distribution?: ComputerOptions["distribution"];
    /** The distribution the computer runs, the world's by default. */
    readonly bundle?: TestDistribution;
    /** The device's local objects beside the machine's own. */
    readonly localObjects?: Readonly<Record<string, ObjectType>>;
    /** The state directory to start over, a fresh one by default. */
    readonly directory?: string;
    /** The secrets of the keychains to start with, by service and name, none by default. */
    readonly keychains?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** The region's relay a test reaches: its tunnel's URL, and the managed machine hosting it. */
export interface TestRegionRelay {
    /** The URL self-hosted machines open their tunnels at. */
    readonly url: string;
    /** The region's managed machine hosting the relay. */
    readonly computer: TestComputer;
}

/** A Destack computer as its process composes it, in a test universe on a simulated network. */
export class TestComputer implements AsyncDisposable {
    /** The world the computer runs in. */
    readonly world: TestWorld;
    /** The options the computer was opened with, which a restart opens it with again. */
    readonly #options: TestComputerOptions;
    /** The computer. */
    readonly computer: Computer;
    /** The computer's node in the world, its process included. */
    readonly environment: Environment<"files" | "process" | "host" | "server">;
    /** The name of the computer's node on the simulated network. */
    readonly node: string;
    /** The computer's state directory. */
    readonly directory: string;
    /** The origin the computer answers at on the simulated network. */
    readonly endpoint: string;
    /** The computer's keychains, by service. */
    readonly keychains: Map<string, MemoryKeychain>;
    /** Stop the computer and its listener. */
    readonly #stack: AsyncDisposableStack;

    /** Take a started computer. */
    private constructor(fields: {
        readonly world: TestWorld;
        readonly options: TestComputerOptions;
        readonly computer: Computer;
        readonly environment: Environment<"files" | "process" | "host" | "server">;
        readonly node: string;
        readonly directory: string;
        readonly endpoint: string;
        readonly keychains: Map<string, MemoryKeychain>;
        readonly stack: AsyncDisposableStack;
    }) {
        // set the computer, its world and its state
        this.world = fields.world;
        this.#options = fields.options;
        this.computer = fields.computer;
        this.environment = fields.environment;
        this.node = fields.node;
        this.directory = fields.directory;
        this.endpoint = fields.endpoint;
        this.keychains = fields.keychains;
        this.#stack = fields.stack;
    }

    /** List the failures the world captured since the last take. */
    captured(): CapturedRecord[] {
        return Refusal.captured(this.world.telemetry);
    }

    /** Take the failures the world captured as refusals. */
    takeRefusals(): Refusal[] {
        return Refusal.take(this.world.telemetry);
    }

    /** Wait until the world captures a failure, answering the first. */
    async refused(): Promise<CapturedRecord> {
        await this.world.simulation.waitUntil(() => this.captured().length > 0);

        return nth(this.captured(), 0);
    }

    /** The machine the computer runs. */
    get machine(): Computer["machine"] {
        return this.computer.machine;
    }

    /** The computer's device. */
    get device(): Computer["device"] {
        return this.computer.device;
    }

    /** The clock every node of the world runs on. */
    get clock(): SimulatedClock {
        return this.world.simulation.clock;
    }

    /** Name a computer's node or machine by a prefix and its identifier's last group. */
    static nameOf(prefix: "computer" | "machine", id: Identifier<"machine">): string {
        return `${prefix}-${id.slice(-NAME_SUFFIX_LENGTH)}`;
    }

    /** Start a copy of the run's world. */
    static async world(
        options: {
            /** The world to start in and image the universe in, a copy by default. */
            readonly simulation?: Simulation;
            /** The run building the world's image, the test's by default. */
            readonly run?: TestRun;
        } = {},
        defer: Defer = onTestFinished,
    ): Promise<TestWorld> {
        // start a copy of the run's universe image, bridging host processes into it
        if (options.simulation === undefined) {
            const image = await TestComputer.universe({
                store: await testImageStore(),
                variables: {},
            });
            const simulation = testSimulation({ image, isBridged: true });

            return await TestComputer.world({ simulation }, defer);
        }

        // open the universe's database, a copy of the image's when restored
        const { simulation, run } = options;
        const storage = await TestDatabase.open(Universe.database, {
            simulation,
            mount: UNIVERSE_DATABASE_MOUNT,
            environment: simulation.environment(FILES_NODE),
            ...(run?.dialect === undefined ? {} : { dialect: run.dialect }),
        });
        defer(() => storage.close());

        // start the universe over it, with the image's keys when restored
        const distribution = await TestDistribution.open(
            simulation.environment(FILES_NODE),
            run?.variables,
        );
        const restored = simulation.restored(UNIVERSE_MOUNT);
        const world = await TestComputer.#start(
            distribution,
            simulation,
            {
                storage,
                ...(restored === undefined ? {} : { world: UniverseWorld.parse(restored) }),
            },
            defer,
        );

        // write the universe's keys into the world's images
        simulation.mount(UNIVERSE_MOUNT, async () => await world.universe.world());

        return world;
    }

    /** Start the universe on a simulation, over a fixture world's database and keys when given. */
    static async #start(
        distribution: TestDistribution,
        simulation: Simulation,
        restored: {
            readonly storage?: TestDatabase;
            readonly world?: UniverseWorld;
        },
        defer: Defer,
    ): Promise<TestWorld> {
        // refuse untaken exceptions
        defer(() => distribution[Symbol.asyncDispose]());
        const telemetry = TestTelemetry.of(simulation.telemetry);
        defer(() => telemetry[Symbol.dispose]());

        // answer as the public npm registry from the host's Bun cache, which host processes install from
        const host = testHost();
        const mirror = new NpmMirror(NpmMirror.cache(host.process.variables), host).serve(
            simulation,
        );
        defer(() => mirror[Symbol.dispose]());

        // start the universe on the simulation, answering at its origin on the network
        const universe = await TestUniverse.open({
            simulation,
            distribution: distribution.distribution,
            layer: distribution.layer,
            home: distribution.home,
            ...(restored.storage === undefined ? {} : { storage: restored.storage }),
            ...(restored.world === undefined ? {} : { world: restored.world }),
        });
        defer(() => universe[Symbol.asyncDispose]());

        // sign the owner up, or take the one the world signed in
        const owner =
            restored.world === undefined
                ? await universe.signIn(OWNER_EMAIL)
                : universe.person(OWNER_EMAIL);

        return { simulation, universe, distribution, owner, telemetry };
    }

    /** Read the image of the run's universe with its owner signed up, writing it the first time. */
    static async universe(run: TestRun): Promise<SimulationImage> {
        return await run.store.image(UNIVERSE_IMAGE, async (directory) => {
            // start the universe in a fresh world, closed once imaged
            await using simulation = new Simulation({
                ...testSimulationOptions(),
                seed: SEED,
                start: START,
            });
            await using lifetime = new AsyncDisposableStack();
            await TestComputer.world({ simulation, run }, (cleanup) => {
                lifetime.defer(cleanup);
            });

            // image it once its work settled
            await simulation.idle();

            return await simulation.image(directory);
        });
    }

    /** Start the region's managed machine, which hosts the region's relay. */
    static async relay(world: TestWorld, defer: Defer = onTestFinished): Promise<TestRegionRelay> {
        // host the relay on the region's managed machine, as its Worker does
        const computer = await TestComputer.open(
            { world, region: REGION, node: RELAY_NODE },
            defer,
        );

        return computer.relay();
    }

    /** Read the region's relay this managed computer hosts. */
    relay(): TestRegionRelay {
        const code = present(this.#options.region, "the region of a managed computer");
        const region = present(
            this.world.universe.universe.definition.regions.find((entry) => entry.code === code),
            `the region '${code}'`,
        );

        return { url: `${region.relay}${TUNNEL_PATH}`, computer: this };
    }

    /** Start a computer in a world, a new one by default, as its process composes it. */
    static async open(
        options: TestComputerOptions & { readonly world?: TestWorld } = {},
        defer: Defer = onTestFinished,
    ): Promise<TestComputer> {
        // start the world unless given
        const world = options.world ?? (await TestComputer.world({}, defer));
        const { simulation, universe, distribution } = world;

        // store the state in the given directory or a fresh one
        const directory =
            options.directory ??
            (await TestComputer.#directory(simulation.environment(FILES_NODE).files, defer));

        // store every keychain in memory, a managed machine's key in the universe's
        const keychains = new Map(
            Object.entries(options.keychains ?? {}).map(
                ([service, secrets]) => [service, TestComputer.#keychain(secrets)] as const,
            ),
        );
        const cloud =
            options.region === undefined
                ? undefined
                : (await universe.world()).machines[options.region];
        if (cloud !== undefined) {
            keychains.set(MACHINE_KEYS, TestComputer.#keychain(cloud.secrets));
        }
        const keychain = (service: string) => {
            const found = keychains.get(service) ?? new MemoryKeychain();
            keychains.set(service, found);

            return found;
        };

        // listen on the simulated network as the computer's node, routing to the computer once it runs
        await using stack = new AsyncDisposableStack();
        const node =
            options.node ??
            TestComputer.nameOf(
                "computer",
                Identifier.create("machine", world.universe.environment),
            );
        const environment = simulation.environment(node);
        let listening: HostListening | undefined;
        const route = (request: Request) =>
            listening === undefined ? unavailable() : listening.fetch(request);
        const sockets = () => present(listening, "the computer's sockets").websocket;

        // publish the listener on the host as well for sandboxed runners, which are host processes, keeping the computer's sockets
        const serving = {
            hostname: "127.0.0.1",
            port: 0,
            fetch: route,
            websocket: {
                open: (socket: ServerSocket<HostSocketAttachment | SocketRefusal>) =>
                    sockets().open?.(socket),
                message: (
                    socket: ServerSocket<HostSocketAttachment | SocketRefusal>,
                    message: string | Uint8Array,
                ) => sockets().message(socket, message),
                close: (
                    socket: ServerSocket<HostSocketAttachment | SocketRefusal>,
                    code: number,
                    reason: string,
                ) => sockets().close?.(socket, code, reason),
            },
        };
        const listener =
            options.runtime === undefined
                ? simulation.network.publish(node, serving)
                : environment.server.http(serving);
        stack.defer(() => listener.stop(true));
        const port = Number(listener.url.port);

        // answer a managed machine at the origin the universe declared it at as well
        const declared =
            cloud === undefined
                ? undefined
                : universe.universe.definition.platform.machines.find(
                      (machine) => machine.id === cloud.id,
                  )?.origin;
        if (cloud !== undefined && declared === undefined) {
            throw new TypeError(`the universe declares no origin of '${cloud.id}'`);
        }
        if (declared !== undefined) {
            // answer its origin, its region's relay and the names DNS sends it, as its Worker's routes do
            const region = present(
                universe.universe.definition.regions.find((entry) => entry.code === options.region),
                `the region '${String(options.region)}'`,
            );
            const { domains } = TEST_UNIVERSE;
            const hostnames = [
                new URL(declared).hostname,
                new URL(region.relay).hostname,
                `*.${domains.machine}`,
                `*.${domains.space}`,
            ];
            for (const hostname of hostnames) {
                const published = environment.server.http({
                    hostname,
                    port: HTTPS_PORT,
                    fetch: route,
                    websocket: serving.websocket,
                });
                stack.defer(() => published.stop(true));
            }

            // stand in front of the universe's origin as the platform's machine does, refusing upgrades
            stack.use(
                universe.serve(async (request) => {
                    const answer = await route(request);
                    if (!(answer instanceof Response)) {
                        throw new TypeError(
                            `the universe's origin cannot upgrade '${request.url}'`,
                        );
                    }

                    return answer;
                }),
            );
        }

        // start the computer, which captures the failures no caller sees in the world's telemetry
        const enrollment: MachineEnrollment | undefined =
            options.region === undefined
                ? undefined
                : {
                      kind: "managed",
                      accountId: Account.ofHome(await world.universe.platformHome()),
                      universe: TEST_UNIVERSE.toJSON(),
                      status: "enrolled",
                  };
        const computer = await Computer.start({
            // run instances in this process on the world's clock and network, deterministic under simulation
            isolation: "host",
            environment,
            directory,
            universe: universe.origin,
            port,
            ...(declared === undefined ? {} : { endpoint: declared }),
            ...(options.relay === undefined ? {} : { relay: options.relay }),
            localObjects: options.localObjects ?? {},
            keychain,
            toolchain: async () => Toolchain.workspace(),
            ...(cloud === undefined ? {} : { machineId: cloud.id }),
            process: {
                version: machinePackage.version,
                pid: environment.process.id,
                startedAt: simulation.clock.now(),
            },
            ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
            manifest: (options.bundle ?? distribution).manifest,
            layer: (options.bundle ?? distribution).layer,
            trees: TestComputer.#trees(directory, options.bundle ?? distribution),
            ...(options.distribution === undefined ? {} : { distribution: options.distribution }),
            ...(enrollment === undefined ? {} : { enrollment }),
            shutdown: () => {},
        });
        stack.defer(() => computer[Symbol.asyncDispose]());
        listening = present(computer.machine.hibernation, "the computer's sockets").listen(
            (request) => computer.fetch(request),
        );

        // publish where local clients call the computer, as its process does
        const published: LoopbackEndpoint = {
            format: ENDPOINT_FORMAT.tag,
            port,
            token: computer.authenticator.token,
            machine: computer.machine.id,
            device: computer.device.id,
        };
        await environment.files.writeTextFile(
            join(directory, ENDPOINT_FILE),
            JSON.stringify(published),
            {
                mode: ENDPOINT_MODE,
            },
        );

        // close the computer with the lifetime
        const started = new TestComputer({
            world,
            options,
            computer,
            environment,
            node,
            directory,
            endpoint: declared ?? `http://127.0.0.1:${port}`,
            keychains,
            stack: stack.move(),
        });
        defer(() => started[Symbol.asyncDispose]());

        return started;
    }

    /** Start the region's cloud computer serving the owner's home, from the run's fixture world. */
    static async home(
        options: TestHomeOptions = {},
        defer: Defer = onTestFinished,
    ): Promise<{
        readonly home: TestComputer;
        readonly login: Identifier<"login">;
        readonly organizations: ReadonlyMap<string, Identifier<"account">>;
    }> {
        // build the home in a given world, in a fresh state directory
        const {
            organizations = [],
            installs = [],
            published = [],
            world: given,
            ...started
        } = options;
        if (given !== undefined) {
            const { files } = given.simulation.environment(FILES_NODE);
            const state = await TestComputer.#directory(files, defer);
            const built = await TestComputer.#build(
                given,
                state,
                { organizations, installs, published, started },
                defer,
            );

            return {
                home: built.home,
                login: built.login.id,
                organizations: new Map(Object.entries(built.organizations)),
            };
        }

        // restore the home fixture's world, bridging host processes into it
        const fixture = TestComputer.fixture(organizations, installs, published);
        const image = await TestComputer.image(fixture, {
            store: await testImageStore(),
            variables: {},
        });
        const simulation = testSimulation({ image, isBridged: true });
        const value = HomeWorld.parse(simulation.restored(HOME_MOUNT));
        const storage = await TestDatabase.open(Universe.database, {
            simulation,
            mount: UNIVERSE_DATABASE_MOUNT,
            environment: simulation.environment(FILES_NODE),
        });
        defer(() => storage.close());

        // start the universe over it with the fixture's keys
        const distribution = await TestDistribution.open(simulation.environment(FILES_NODE));
        const world = await TestComputer.#start(
            distribution,
            simulation,
            { storage, world: value.universe },
            defer,
        );

        // start from the image, wait for the home
        const home = await TestComputer.restore(
            world,
            value,
            { ...started, region: REGION },
            defer,
        );
        await home.ready(world.owner.home);

        return {
            home,
            login: value.login,
            organizations: new Map(Object.entries(value.organizations)),
        };
    }

    /** Build the image of the home fixture some tests copy before a file's tests run. */
    static prepare(
        options: Pick<TestHomeOptions, "organizations" | "installs" | "published"> = {},
    ): void {
        const { organizations = [], installs = [], published = [] } = options;
        const fixture = TestComputer.fixture(organizations, installs, published);
        beforeAll(async () => {
            await TestComputer.image(fixture, { store: await testImageStore(), variables: {} });
        }, BUILD_MILLISECONDS);
    }

    /** Define the fixture of the owner's home and organizations, keyed by its contents. */
    static fixture(
        organizations: readonly TestOrganization[],
        installs: readonly TestInstall[] = [],
        published: readonly string[] = [],
    ): HomeFixture {
        // key it by its contents, the publishing organization first
        const handles = TestComputer.#organizations(organizations).map(
            (organization) => organization.handle,
        );
        const installed = installs.map((install) => `${install.fixture}@${install.name}`);
        const released = published.map((name) => `${name}@latest`);

        return {
            name: ["machine.home", ...handles, ...installed, ...released].join("."),
            organizations,
            installs,
            published,
        };
    }

    /** Read a home fixture's image in a run, writing the home the first time. */
    static async image(fixture: HomeFixture, run: TestRun): Promise<SimulationImage> {
        return await run.store.image(`world/${fixture.name}`, async (directory) => {
            // open the universe's database in a fresh world, mounted in its images
            await using simulation = new Simulation({
                ...testSimulationOptions(),
                seed: SEED,
                start: START,
            });
            const environment = simulation.environment(FILES_NODE);
            const storage = await TestDatabase.open(Universe.database, {
                simulation,
                mount: UNIVERSE_DATABASE_MOUNT,
                environment,
                ...(run.dialect === undefined ? {} : { dialect: run.dialect }),
            });

            // start the world over it, closed once imaged
            await using lifetime = new AsyncDisposableStack();
            const defer: Defer = (cleanup) => {
                lifetime.defer(cleanup);
            };
            const distribution = await TestDistribution.open(environment, run.variables);
            const world = await TestComputer.#start(distribution, simulation, { storage }, defer);

            // build the owner's home in a state directory of the image
            const state = join(directory, "home");
            await environment.files.mkdir(state);
            const { organizations, installs, published } = fixture;
            const built = await TestComputer.#build(
                world,
                state,
                { organizations, installs, published, started: {} },
                defer,
            );
            await built.home.close();

            // record the state, the keychains and the universe's keys, then image it once settled
            const value: HomeWorld = {
                universe: await world.universe.world(),
                directory: state,
                keychains: built.home.secrets(),
                login: built.login.id,
                organizations: built.organizations,
            };
            simulation.mount(HOME_MOUNT, async () => value);
            await simulation.idle();

            return await simulation.image(directory);
        });
    }

    /** Start a computer from an image. */
    static async restore(
        world: TestWorld,
        image: TestComputerImage,
        options: Omit<TestComputerOptions, "directory" | "keychains">,
        defer: Defer = onTestFinished,
    ): Promise<TestComputer> {
        // measure the restore on the host, beside the world's own spans
        const scope = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);

        return await scope.span(
            "destack.test.computer.restore",
            {},
            async () => {
                // clone the state into a new path, and start the computer over the clone
                const { files } = world.simulation.environment(FILES_NODE);
                const directory = join(await TestComputer.#directory(files, defer), "state");
                await files.copy(image.directory, directory);
                const computer = await TestComputer.open(
                    { ...options, world, directory, keychains: image.keychains },
                    defer,
                );

                // wait for the machine
                const deadline = computer.clock.timeout(READY_MILLISECONDS);
                await world.simulation.wait(computer.machine.health.waitUp(deadline));

                return computer;
            },
            { level: "info" },
        );
    }

    /** Clone the computer's state below a directory, beside its keychains' secrets. */
    async image(directory: string): Promise<TestComputerImage> {
        // clone the state into the image, the world's clock still while the harness copies
        const { files, scheduler } = this.world.simulation.environment(FILES_NODE);
        const state = join(directory, "state");
        await scheduler.waitUntil(
            files
                .mkdir(directory, { recursive: true })
                .then(() => files.copy(this.directory, state)),
        );

        return { directory: state, keychains: this.secrets() };
    }

    /** Build the owner's home in a world: its computer, organizations, forge and fixtures. */
    static async #build(
        world: TestWorld,
        state: string,
        options: {
            /** The organizations the owner creates beside the publishing one. */
            readonly organizations: readonly TestOrganization[];
            /** The fixtures installed in the owner's home under their names. */
            readonly installs: readonly TestInstall[];
            /** The fixtures the owner publishes for the organization their names give. */
            readonly published: readonly string[];
            /** The cloud computer's options beside its world, region and state. */
            readonly started: Omit<TestComputerOptions, "region" | "directory" | "keychains">;
        },
        defer: Defer,
    ): Promise<{
        readonly home: TestComputer;
        readonly login: Login["row"];
        readonly organizations: Record<string, Identifier<"account">>;
    }> {
        // serve the owner's home on the cloud computer, the owner signed in on its device
        const { simulation, owner } = world;
        const home = await TestComputer.open(
            { ...options.started, world, region: REGION, directory: state },
            defer,
        );
        const login = await home.signIn(OWNER_EMAIL);
        await home.ready(owner.home);

        // serve the region's home and each organization's, their stacks applied
        await home.ready(Account.home(owner.account));
        const organizations: Record<string, Identifier<"account">> = {};
        for (const { handle, name } of TestComputer.#organizations(options.organizations)) {
            const accountId = await owner.organize(handle, name);
            organizations[handle] = accountId;
            await home.ready(Account.home(accountId));
        }

        // install the forge in the platform's home as its operator, as the platform's seed does
        const platform = await world.universe.platformHome();
        await home.ready(platform);
        await simulation.wait(
            TestDistribution.forge(platform, await world.universe.operator(), home.machine),
        );

        // publish each fixture the host lacks, then install it in the owner's home
        const sent = new Set<string>();
        for (const { fixture, name } of options.installs) {
            const build = await TestDistribution.fixture(
                fixture,
                simulation.environment(FILES_NODE),
                defer,
            );
            const { id } = BuildManifest.package(build.manifest);
            if (!sent.has(fixture) && !home.machine.distribution.releases.has(id)) {
                sent.add(fixture);
                await home.publish(TestDistribution.imageOf(fixture), owner);
            }
            await home.install(login.id, owner.home, build, name);
        }

        // publish each other fixture as the owner, for the organization its name gives
        for (const fixture of options.published) {
            await home.publish(TestDistribution.imageOf(fixture), owner);
        }

        return { home, login, organizations };
    }

    /** List the organizations a home creates: the publishing one, then the given others. */
    static #organizations(given: readonly TestOrganization[]): readonly TestOrganization[] {
        return [
            PUBLISHER,
            ...given.filter((organization) => organization.handle !== PUBLISHER.handle),
        ];
    }

    /** Read the secrets of the computer's keychains by service, as a restart starts with them. */
    secrets(): Record<string, Record<string, string>> {
        return Object.fromEntries(
            [...this.keychains].map(([service, keychain]) => [
                service,
                Object.fromEntries(keychain.secrets),
            ]),
        );
    }

    /** Open a keychain of the computer's by service, as the system stores it, empty when new. */
    keychain(service: string): MemoryKeychain {
        const keychain = this.keychains.get(service) ?? new MemoryKeychain();
        this.keychains.set(service, keychain);

        return keychain;
    }

    /** Connect to one of the computer's packages below its mount as its owner. */
    connect<Target extends Package>(target: Target) {
        return ObjectCollection.http(
            target,
            {
                url: PackageMount.url(this.endpoint, target.id),
                headers: { authorization: `Bearer ${this.computer.authenticator.token}` },
                fetch: (request: Request) => this.computer.fetch(request),
            },
            this.device.environment,
        );
    }

    /** Sign a person in on the computer's device with the code the universe mails them. */
    async signIn(email: string): Promise<Login["row"]> {
        // mail the code, signing a new person up in the region
        const started = await this.device.credential.startEmail(email, {
            name: email,
            handle: freshHandle(this.environment),
            regionId: REGION,
            timeZone: "UTC",
            locale: "en",
        });

        // redeem the last code mailed to them
        const codes = await this.world.universe.mail.codes();
        const code = codes.findLast((mailed) => mailed.email === email);
        if (code === undefined) {
            throw new TypeError(`the universe mailed no code to '${email}'`);
        }

        return started.verify(code.otp);
    }

    /** Send a request as the owner's browser over the world's network, as a launch opens. */
    browse(request: Request): Promise<Response> {
        return this.world.simulation.environment(BROWSER_NODE).network.fetch(request);
    }

    /** Sign the owner in again on the device in the browser, stepped up with an authenticator. */
    async elevate(stepUp: StepUp): Promise<Login["row"]> {
        // approve the sign-in at the universe, then hand the browser's return to the device's redirect
        const { universe, owner, simulation } = this.world;
        const browser = simulation.environment(BROWSER_NODE).network;

        return this.device.credential.browser(async (url) => {
            const back = await universe.approve(url, owner);
            await (await browser.fetch(new Request(back))).body?.cancel();
        }, stepUp);
    }

    /** Enroll the computer's machine in an account as a person, with its spaces. */
    async enroll(login: Login["row"], accountId: Identifier<"account">): Promise<void> {
        // enroll as the person
        const { id } = this.machine;
        await this.connect(machinePackage).computer.enroll({
            deviceId: this.device.id,
            id,
            login: login.id,
            accountId,
            name: TestComputer.nameOf("machine", id),
        });

        // wait until its partition received its scope
        await this.waitUntil(this.machine.database, async () => {
            const [received] = await Scope.read(this.machine.database.snapshot(), [id]);

            return received !== undefined;
        });

        // provision its spaces once it serves
        await this.connect(machinePackage).computer.provision({
            deviceId: this.device.id,
            id,
            login: login.id,
        });
    }

    /** Create a space on this machine as a signed-in person, waiting until it serves it. */
    async space(
        login: Identifier<"login">,
        accountId: Identifier<"account">,
        name: string,
    ): Promise<Identifier<"space">> {
        // create the space on the machine as the person, moving the world's time until it answers
        const session = await this.device.session(login);
        const created = await this.world.simulation.wait(
            session.client(accountPackage).space.create({
                accountId,
                name,
                machine: this.machine.id,
            }),
        );

        // wait until the machine serves it
        await this.ready(created.id);

        return created.id;
    }

    /** Start a computer, enroll it in an account as the owner and serve a new space on it. */
    static async serve(
        world: TestWorld,
        accountId: Identifier<"account">,
        name: string,
        options: TestComputerOptions = {},
    ) {
        // start the computer and sign the owner in on its device
        const computer = await TestComputer.open({ ...options, world });
        const login = await computer.signIn(OWNER_EMAIL);

        // enroll it in the account and create the space on it
        await computer.enroll(login, accountId);
        const space = await computer.space(login.id, accountId, name);

        return { computer, login, space };
    }

    /** Provision a bucket of a definition in a space on this computer, waiting until it exists. */
    async provision(
        spaceId: Identifier<"space">,
        definition: {
            readonly name: string;
            readonly spec: Record<string, never>;
            readonly package: Pick<PackageVersion, "id" | "version">;
        },
    ): Promise<Identifier<"bucket">> {
        // request the bucket in the space, as an installation declares it
        const database = (await this.machine.space(spaceId)).database;
        const id = Identifier.create("bucket", this.environment);
        const now = this.clock.now();
        await database.transaction(async (transaction) => {
            await transaction.insert(bucket.table).values(
                Table.completeRow(
                    bucket.table,
                    Table.values(bucket.table, {
                        id,
                        scope: spaceId,
                        owner: principal.space.reference(Scope.universe.id, spaceId),
                        name: definition.name,
                        definitionPackageId: definition.package.id,
                        definitionVersion: definition.package.version,
                        definitionName: definition.name,
                        spec: definition.spec,
                        createdAt: now,
                        updatedAt: now,
                    }),
                ),
            );
        });

        // wait for the machine to provision it
        await this.waitUntil(database, async () => {
            const [row] = await database
                .select({ reference: bucket.table.reference })
                .from(bucket.table)
                .where(eq(bucket.table.id, id));

            return row !== undefined && row.reference !== null;
        });

        return id;
    }

    /** Read the buckets this computer stores for a space. */
    async buckets(spaceId: Identifier<"space">) {
        return (await this.machine.space(spaceId)).buckets;
    }

    /** Issue a login's token for the stack package of a space, stepped up when asked. */
    async token(
        login: Identifier<"login">,
        spaceId: Identifier<"space">,
        stepUp?: StepUp,
    ): Promise<string> {
        const { credential } = await this.device.session(login);

        return await credential.token(installationPackage.id, { partition: spaceId }, stepUp);
    }

    /** Connect to the stack package of a space at this computer's endpoint with an access token. */
    stack(spaceId: Identifier<"space">, token: string) {
        return ObjectCollection.http(
            installationPackage,
            {
                url: `${SpaceMount.url(this.endpoint, spaceId)}${PackageMount.path(installationPackage.id)}`,
                headers: { authorization: `Bearer ${token}` },
            },
            this.device.environment,
        );
    }

    /** Publish an image in the run's store on the computer's machine, the owner's by default. */
    async publish(image: Digest, publisher: TestPublisher = this.world.owner): Promise<void> {
        // move the world's time while the publish waits on the world
        await this.world.simulation.wait(
            this.world.distribution.publish(image, publisher, this.machine),
        );
    }

    /** Open the build of a package's release in the machine's distribution. */
    async release(packageId: PackageId): Promise<BuildReader> {
        const shipped = present(
            this.machine.distribution.release(packageId),
            `the distribution's release of '${packageId}'`,
        );

        return await this.machine.builds.root(shipped.image);
    }

    /** Install a build's bundled or published release in a space as a person, until applied. */
    async install(
        login: Identifier<"login">,
        spaceId: Identifier<"space">,
        build: BuildReader,
        name: string,
    ): Promise<InstanceOf<typeof installation>> {
        // follow the distribution where this build is the distribution's, else pin its release
        const released = BuildManifest.package(build.manifest);
        const root = await BuildStore.digest(build.manifest, this.environment.crypto);
        const release = this.machine.distribution.release(released.id);
        const isDistribution =
            release !== undefined && (await this.machine.builds.image(release.image)).root === root;
        const source = isDistribution
            ? ({ kind: "distribution" } as const)
            : ({ kind: "release", version: released.version } as const);

        // install it as the person, until the space applies it
        const service = await this.#objects(login, spaceId);
        const created = await service.installation.create({
            scope: spaceId,
            packageId: released.id,
            source,
            name,
        });
        await this.#waitInstalled(login, spaceId, created.id, name);

        return await service.installation.get({ scope: spaceId, id: created.id });
    }

    /** Update a space's installation to a build's release as a person, until applied. */
    async update(
        login: Identifier<"login">,
        spaceId: Identifier<"space">,
        name: string,
        build: BuildReader,
    ): Promise<InstanceOf<typeof installation>> {
        // select the release for the named installation as the person, until the space applies it
        const { version } = BuildManifest.package(build.manifest);
        const service = await this.#objects(login, spaceId);
        const items = await service.installation.findMany({ scope: spaceId });
        const installed = present(
            items.find((each) => each.name === name),
            `an installation ${name} in space ${spaceId}`,
        );
        await service.installation.update({
            scope: spaceId,
            id: installed.id,
            source: { kind: "release", version },
        });
        await this.#waitInstalled(login, spaceId, installed.id, name);

        return await service.installation.get({ scope: spaceId, id: installed.id });
    }

    /** Call the object package of a space as a person signed in on this computer's device. */
    async #objects(login: Identifier<"login">, spaceId: Identifier<"space">) {
        const { device } = this;

        return ObjectCollection.http(
            installationPackage,
            (await device.session(login)).endpoint(
                installationPackage.id,
                await device.host({ space: spaceId }).catch((error: unknown) => {
                    throw this.#failure(`space ${spaceId} did not locate`, error);
                }),
            ),
            device.environment,
        );
    }

    /** Wait until a space applies and serves an installation's targeted revision, or it fails. */
    async #waitInstalled(
        login: Identifier<"login">,
        spaceId: Identifier<"space">,
        installationId: Identifier<"installation">,
        name: string,
    ): Promise<void> {
        // open the space's installations, approvals and resources as the person
        const { device } = this;
        const session = await device.session(login);
        await using opened = new AsyncDisposableStack();
        const resources = { database: stackObject.database, bucket, vault };
        const replica = await device.open(
            session,
            { space: spaceId },
            { installation, approval, ...resources },
            opened,
        );
        const stack = await this.#objects(login, spaceId);
        const follow = new InstallationFollow(
            installationId,
            spaceId,
            replica,
            stack,
            Object.values(resources),
        );

        // follow it until served, describing the world past the deadline
        const deadline = this.clock.timeout(INSTALL_MILLISECONDS);
        await this.world.simulation.wait(follow.served(deadline)).catch((error: unknown) => {
            throw deadline.aborted ? this.#failure(`${name} did not apply`, error) : error;
        });

        // wait until no instance of it still starts, as a rollout's status waits for its pods
        const served = await this.machine.space(spaceId);
        const isStarted = async () =>
            (await Instance.pending(served.database, installationId)).length === 0;
        await this.waitUntil(served.database, isStarted, INSTALL_MILLISECONDS);
    }

    /** Wait until the machine serves a space with its stack and every installation applied. */
    async ready(spaceId: Identifier<"space">): Promise<void> {
        // wait on the world until the machine serves the space, then until the space reports itself up
        const deadline = this.clock.timeout(READY_MILLISECONDS);
        await this.world.simulation
            .wait(
                this.machine.health
                    .waitUp(deadline)
                    .then(async () => (await this.machine.space(spaceId)).health.waitUp(deadline)),
            )
            .catch(async (error: unknown) => {
                // list each installation not current with its reason, beside the machine's reports
                const space = await this.machine.space(spaceId);
                const rows = await space.database.select().from(installation.table);
                const unready = rows
                    .filter((row) => installation.progress(row) !== "current")
                    .map((row) => `${row.name}: ${JSON.stringify(installation.cause(row))}`);
                const reports = this.captured().map((record) =>
                    String(record.attributes["exception.message"]),
                );

                // fail with both, the wait's error and the reports as causes
                const reason = space.health.reason;
                throw this.#failure(
                    `space ${spaceId} did not get ready: ${reason}; not ready: ${unready.join("; ")}; reports: ${reports.join("; ")}`,
                    [error, ...reports],
                );
            });
    }

    /** Wait until a check passes at a database's commits, within the receive limit. */
    async waitUntil(
        database: DatabaseConnection,
        check: () => Promise<boolean>,
        limit = RECEIVE_MILLISECONDS,
    ): Promise<void> {
        const deadline = this.clock.timeout(limit);
        await this.world.simulation
            .wait(database.log.waitUntil(check, deadline))
            .catch((error: unknown) => {
                throw this.#failure(`the check did not pass within ${limit} ms`, [
                    error,
                    ...this.captured().map((record) =>
                        String(record.attributes["exception.message"]),
                    ),
                ]);
            });
    }

    /** Describe a failure with the exceptions the computer's world captured meanwhile. */
    #failure(message: string, cause: unknown): TypeError {
        // describe the world's captures, work in flight and compiler output
        const captured = this.world.telemetry.describe();
        const pending = this.world.simulation.scheduler.pending();
        const compiler = this.world.telemetry.compilerOutput(FAILURE_COMPILER_LINES);

        return new TypeError(
            `${message}, its world capturing '${captured}' with ${pending.length} in flight:\n${pending.join("\n")}\nits compilers last writing:\n${compiler.join("\n")}`,
            { cause },
        );
    }

    /** Stop the computer and start it again over its directory and keychains, as a restart does. */
    async restart(
        options: Pick<TestComputerOptions, "bundle"> = {},
        defer: Defer = onTestFinished,
    ): Promise<TestComputer> {
        // stop it, keeping what its keychains hold
        await this.close();
        const keychains = Object.fromEntries(
            [...this.keychains].map(([service, keychain]) => [
                service,
                Object.fromEntries(keychain.secrets),
            ]),
        );

        return TestComputer.open(
            {
                ...this.#options,
                ...options,
                world: this.world,
                directory: this.directory,
                keychains,
            },
            defer,
        );
    }

    /** Stop the computer and its listener, as its process stops. */
    async close(): Promise<void> {
        await this.#stack.disposeAsync();
    }

    /** Stop the computer and its listener once. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.close();
    }

    /** Make a fresh state directory, moved to the run's trash once its lifetime ends. */
    static async #directory(files: FileSystem, defer: Defer): Promise<string> {
        // make the directory
        const directory = await files.realPath(
            await files.makeTemporaryDirectory("destack-machine-"),
        );

        // move it to the run's trash in one rename unless a test erased it, named by its simulation's root
        const trash = inject("trash");
        const name = `${basename(dirname(directory))}-${basename(directory)}`;
        defer(() =>
            trash === undefined
                ? files.remove(directory, { recursive: true, force: true })
                : files
                      .rename(directory, join(trash, name))
                      .catch((error: unknown) => FileSystemError.absent(error)),
        );

        return directory;
    }

    /** Take the distribution's shared dependency trees, else trees the computer's builds own. */
    static #trees(
        directory: string,
        distribution: TestDistribution,
    ): LocalBuildStoreOptions["trees"] {
        const shared = distribution.trees;

        return shared === undefined
            ? Computer.ownedTrees(directory)
            : { directory: shared, pruning: "shared" };
    }

    /** Open a keychain in memory with some secrets. */
    static #keychain(secrets: Readonly<Record<string, string>>): MemoryKeychain {
        const keychain = new MemoryKeychain();
        for (const [name, secret] of Object.entries(secrets)) {
            keychain.secrets.set(name, secret);
        }

        return keychain;
    }
}

/** Answer every request as unavailable, until the computer runs. */
async function unavailable(): Promise<Response> {
    return new Response(null, { status: 503 });
}
