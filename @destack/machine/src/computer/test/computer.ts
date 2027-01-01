import { fileURLToPath } from "node:url";
import { TelemetryScope } from "@destack/telemetry";
import { mailConnector } from "@destack/email/transport";
import { PrintTransport } from "@destack/email/print";
import { LOOPBACK_DOMAIN } from "@destack/account/address";
import { testHost } from "@destack/test/host";
import { bucket, installation, Instance } from "@destack/installation/object";
import { InstallationFollow } from "@destack/installation/client";
import {
    type CallInput,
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
import type { CapturedRecord } from "@destack/telemetry/test";
import { Refusal } from "../../test/refusal.ts";
import { basename, dirname, join } from "node:path";
import { Account, type RegionCode } from "@destack/account/object";
import { principal, type StepUp } from "@destack/access";
import { eq, Table } from "@destack/db";
import { PackageVersion } from "@destack/package";
import type { Login } from "@destack/account/native";
import { freshHandle, requestCode } from "@destack/account/test";
import type { DatabaseConnection } from "@destack/db/database";
import { SimulatedClock } from "@destack/environment/simulation";
import { MemoryKeychain } from "@destack/identity";
import { ObjectCollection, ObjectRemote } from "@destack/object/client";
import { setting } from "@destack/setting/object";
import { type Digest, Identifier, nth, present, schema } from "@destack/schema";
import type { PackageId } from "@destack/package";
import type { HostListening, HostSocketAttachment, SocketRefusal } from "@destack/object/workload";
import { type BuildReader, BuildManifest } from "@destack/package/manifest";
import installationPackage from "@destack/installation/package";
import { RequestId, Scope } from "@destack/sync";
import { inject, onTestFinished } from "@destack/test";
import { TestComputerImage } from "./image.ts";
import { TestWorld } from "../../test/world.ts";
import { TEST_UNIVERSE } from "@destack/universe/test";
import { TUNNEL_PATH } from "@destack/tunnel";
import type { MachineEnrollment } from "../device/object/index.ts";
import machinePackage from "../../package.ts";
import { Computer, type ComputerOptions } from "../computer.ts";
import { MACHINE_KEYS } from "../device/device.ts";
import {
    LoopbackEndpoint,
    ENDPOINT_FILE,
    ENDPOINT_FORMAT,
    ENDPOINT_MODE,
} from "../process/index.ts";
import { TestDistribution, type TestPublisher } from "./distribution.ts";
import { configurePackage } from "@destack/check";
import { Toolchain } from "@destack/package/toolchain";
import accountPackage from "@destack/account/package";

/** The created installation a mutation answers, by its identifier. */
const CREATED = schema.looseObject({ id: schema.identifier("installation") });

/** The lines of compiler output a failure shows, enough for a stack trace and its context. */
const FAILURE_COMPILER_LINES = 40;

/** The email the computers' owner signs up with. */
export const OWNER_EMAIL = "owner@example.test";

/** The node the owner's browser runs as in the simulated network. */
const BROWSER_NODE = "browser";

/** The node of the computers' state directories, over the host's files. */
export const FILES_NODE = "files";

/** The port HTTPS origins answer at, implicit in the universe's origin. */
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

/** What a test computer's resources live as long as: the test, or a scenario's build. */
type Defer = (cleanup: () => Promise<void> | void) => void;

/** The organization publishing the tests' packages, created by the home's world. */
const PUBLISHER = { handle: "example", name: "Example" } as const;

/** What a test computer runs with beside its world. */
export interface TestComputerOptions {
    /** The node the computer runs as on the simulated network, a new one by default. */
    readonly node?: string;
    /** The region whose managed machine the computer runs, a personal machine by default. */
    readonly region?: RegionCode;
    /** Optional regional bucket storing space databases, blobs, buckets and Git data. */
    readonly bucket?: ComputerOptions["bucket"];
    /** Optional shared regional keyring so multiple servers can decrypt the same space keys. */
    readonly keyring?: ComputerOptions["keyring"];
    /** The relay the computer tunnels through once enrolled, none by default. */
    readonly relay?: ComputerOptions["relay"];
    /** Run the machine's instances through an egress, like Bun processes by default. */
    readonly runtime?: ComputerOptions["runtime"];
    /** The installed distribution the machine stages and activates, none by default. */
    readonly distribution?: ComputerOptions["distribution"];
    /** The distribution the computer runs, the world's by default. */
    readonly bundle?: TestDistribution;
    /** The device's local objects beside the machine's own. */
    readonly localObjects?: Readonly<Record<string, ObjectType>>;
    /** The state directory to start over, a fresh one by default. */
    readonly directory?: string;
    /** The roles the machine serves, `["host", "runner"]` by default. */
    readonly roles?: ComputerOptions["roles"];
    /** Handlers the machine's runner executes for placed space jobs, by name. */
    readonly jobs?: ComputerOptions["jobs"];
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
    /** The options the computer was opened with, for a restart to open it with again. */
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
        await this.world.simulation.until(() => this.captured().length > 0);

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

    /** Start the region's managed machine, the host of the region's relay. */
    static async relay(world: TestWorld, defer: Defer = onTestFinished): Promise<TestRegionRelay> {
        // host the relay on the region's managed machine, like its Worker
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

    /** Start a computer in a world, a new one by default, composed like its process. */
    static async open(
        options: TestComputerOptions & { readonly world?: TestWorld } = {},
        defer: Defer = onTestFinished,
    ): Promise<TestComputer> {
        // start the world unless given
        const world = options.world ?? (await TestWorld.open(undefined, {}, defer));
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

        // publish the listener on the host too for sandboxed runners, keeping the computer's sockets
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
            // answer its origin, its region's relay and the names DNS sends it, like its Worker's routes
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

        // start the computer, capturing the failures no caller sees in the world's telemetry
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
            isPublicOnly: false,
            mail: mailConnector("print", new PrintTransport(() => {})),
            publishers: [],
            entitlements: "ignore",
            domain: LOOPBACK_DOMAIN,
            environment,
            directory,
            universe: universe.origin,
            port,
            ...(declared === undefined ? {} : { endpoint: declared }),
            ...(options.bucket === undefined ? {} : { bucket: options.bucket }),
            ...(options.keyring === undefined ? {} : { keyring: options.keyring }),
            ...(options.roles === undefined ? {} : { roles: options.roles }),
            ...(options.jobs === undefined ? {} : { jobs: options.jobs }),
            ...(options.relay === undefined ? {} : { relay: options.relay }),
            localObjects: options.localObjects ?? {},
            keychain,
            toolchain: async () => Toolchain.workspace(),
            configure: configurePackage,
            ...(cloud === undefined ? {} : { machineId: cloud.id }),
            process: {
                version: machinePackage.version,
                pid: environment.process.id,
                startedAt: simulation.clock.now(),
            },
            ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
            manifest: (options.bundle ?? distribution).manifest,
            layer: (options.bundle ?? distribution).layer,
            trees: { directory: (options.bundle ?? distribution).trees, pruning: "shared" },
            templates: (options.bundle ?? distribution).templates,
            modules: (options.bundle ?? distribution).modules,
            ...(options.distribution === undefined ? {} : { distribution: options.distribution }),
            ...(enrollment === undefined ? {} : { enrollment }),
            shutdown: () => {},
        });
        stack.defer(() => computer[Symbol.asyncDispose]());
        listening = computer.machine.sockets.listen((request) => computer.fetch(request));

        // publish where local clients call the computer, like its process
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

    /** Build the owner's home in a world: its cloud computer, the owner signed in. */
    static async home(
        world: TestWorld,
        started: Omit<TestComputerOptions, "region" | "directory" | "keychains">,
        defer: Defer = onTestFinished,
    ): Promise<{ readonly home: TestComputer; readonly login: Login["row"] }> {
        // serve the owner's home on the cloud computer in a fresh state directory, the owner signed in on its device
        const { simulation, owner } = world;
        const state = await TestComputer.#directory(
            simulation.environment(FILES_NODE).files,
            defer,
        );
        const computer = await TestComputer.open(
            { ...started, world, region: REGION, directory: state },
            defer,
        );
        const login = await computer.signIn(OWNER_EMAIL);
        await computer.ready(owner.home);

        // serve the owner account's home, its stack applied
        await computer.ready(Account.home(owner.account));

        return { home: computer, login };
    }

    /** Seed the platform on a home computer as its seed does: the publisher, then the forge. */
    async seed(world: TestWorld): Promise<Identifier<"account">> {
        // serve the publisher's home, its stack applied
        const publisher = await world.owner.organize(PUBLISHER.handle, PUBLISHER.name);
        await this.ready(Account.home(publisher));

        // serve the platform's home
        await this.ready(await world.universe.platformHome());

        return publisher;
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

    /** Read the secrets of the computer's keychains by service, for a restart to start with. */
    secrets(): Record<string, Record<string, string>> {
        return Object.fromEntries(
            [...this.keychains].map(([service, keychain]) => [
                service,
                Object.fromEntries(keychain.secrets),
            ]),
        );
    }

    /** Open a keychain of the computer's by service, empty when new. */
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
        const signUp = {
            name: email,
            handle: freshHandle(this.environment),
            regionId: REGION,
            timeZone: "UTC",
            locale: "en",
        };
        const started = await requestCode(
            () => this.device.credential.startEmail(email, signUp),
            this.world.simulation,
        );

        // redeem the last code mailed to them
        const codes = await this.world.universe.mail.codes();
        const code = codes.findLast((mailed) => mailed.email === email);
        if (code === undefined) {
            throw new TypeError(`the universe mailed no code to '${email}'`);
        }

        return started.verify(code.otp);
    }

    /** Send a request as the owner's browser over the world's network. */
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
                title: name,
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
        // request the bucket in the space, like an installation's declaration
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

    /** Resolve the local SQLite database path of a space on this computer, failing if absent. */
    databasePath(spaceId: Identifier<"space">): string {
        const reference = this.machine.databases.reference(spaceId, spaceId);
        const resolved = present(
            this.machine.databases.resolve?.(reference),
            `local database path for '${spaceId}'`,
        );

        return resolved.startsWith("file://") ? fileURLToPath(resolved) : resolved;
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

    /** Install a build's release in a space with its settings as a person, until applied. */
    async install(
        login: Identifier<"login">,
        spaceId: Identifier<"space">,
        build: BuildReader,
        name: string,
        settings: readonly Omit<CallInput<typeof setting, "create">, "scope" | "packageId">[] = [],
    ): Promise<InstanceOf<typeof installation>> {
        // follow the distribution where this build is the distribution's, else pin its release
        const released = BuildManifest.package(build.manifest);
        const root = await build.digest();
        const release = this.machine.distribution.release(released.id);
        const isDistribution =
            release !== undefined && (await this.machine.builds.image(release.image)).root === root;
        const source = isDistribution
            ? ({ kind: "distribution" } as const)
            : ({ kind: "release", version: released.version } as const);

        // install it with its settings as one mutation of the person's, checked against the release it installs
        const session = await this.device.session(login);
        const host = await this.device.host({ space: spaceId });
        const connection = session.connection(installationPackage, spaceId, async () => host);
        const placed = { scope: spaceId, packageId: released.id };
        const calls = [
            installation.call("create", { ...placed, source, name, trust: "untrusted" }),
            ...settings.map((value) => setting.call("create", { ...placed, ...value })),
        ];
        const { results } = await ObjectRemote.mutate(connection, spaceId, {
            id: RequestId.create(this.device.environment),
            calls,
        }).finally(() => connection.close("the mutation finished"));

        // wait until the space applies it
        const created = CREATED.parse(nth(results, 0));
        const service = await this.installations(login, spaceId);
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
        const service = await this.installations(login, spaceId);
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

    /** Call the installation package of a space as a person signed in on this computer's device. */
    async installations(login: Identifier<"login">, spaceId: Identifier<"space">) {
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
        // locate the space
        const { device } = this;
        await device.host({ space: spaceId }).catch((error: unknown) => {
            throw this.#failure(`space ${spaceId} did not locate`, error);
        });

        // follow its installations on a replica
        await using stack = new AsyncDisposableStack();
        const session = await device.session(login);
        const replica = await device.open(session, { space: spaceId }, { installation }, stack);
        const follow = new InstallationFollow(installationId, spaceId, replica);

        // follow it until served, describing the world past the deadline
        const deadline = this.clock.timeout(INSTALL_MILLISECONDS);
        await this.world.simulation.wait(follow.served(deadline)).catch((error: unknown) => {
            throw deadline.aborted ? this.#failure(`${name} did not apply`, error) : error;
        });

        // wait until no instance of it still starts
        const served = await this.machine.space(spaceId);
        const isStarted = async () =>
            (await Instance.pending(served.database, installationId)).length === 0;
        await this.waitUntil(served.database, isStarted, INSTALL_MILLISECONDS);
    }

    /** Wait until the machine serves a space with its stack and every installation applied. */
    async ready(spaceId: Identifier<"space">): Promise<void> {
        // wait on the world until the machine serves the space, then each installation
        const deadline = this.clock.timeout(READY_MILLISECONDS);
        const served = async () => {
            // wait until the machine serves, has the space's placement, and serves each installation
            await this.machine.health.waitUp(deadline);
            await this.machine.database.log.waitUntil(
                async () => (await this.machine.directory.placement(spaceId)) !== undefined,
                deadline,
            );
            const space = await this.machine.space(spaceId);
            await space.health.waitUp(deadline);
            const isServing = async () => {
                const rows = await space.database.select().from(installation.table);

                return rows.every((row) => installation.progress(row) !== "waiting");
            };
            await space.database.log.waitUntil(isServing, deadline);
        };
        await this.world.simulation.wait(served()).catch(async (error: unknown) => {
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

    /** Stop the computer and start it again over its directory and keychains. */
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

    /** Stop the computer and its listener. */
    async close(): Promise<void> {
        // move the world's time, as the last exports wait on it between attempts
        await this.world.simulation.wait(this.#stack.disposeAsync());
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
