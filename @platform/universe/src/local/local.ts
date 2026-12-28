import { TelemetryScope } from "@destack/telemetry";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Invitation } from "@destack/access";
import { Directory, IssuerCredential, MachineKey, Session } from "@destack/account/client";
import { LocalBucket } from "@destack/bucket/bun";
import { S3Server } from "@destack/bucket/s3";
import { PostgresPool } from "@destack/db/postgres";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import {
    type Environment,
    type FileEvent,
    FileSystemError,
    type HostCapability,
    Process,
} from "@destack/environment";
import { LOG_FORMAT_VARIABLE, LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { type Keychain, KeyPair, LocalKeyring, MemoryKeychain } from "@destack/identity";
import { BunKeychain } from "@destack/identity/bun";
import {
    Computer,
    type ComputerOptions,
    MachineProcess,
    MACHINE_KEYS,
    ROOT_KEYS,
} from "@destack/machine/computer";
import {
    ComputerDevice,
    type LoopbackCredential,
    type MachineEnrollment,
} from "@destack/machine/device";
import { MachineHome } from "@destack/machine/home";
import { Command } from "@destack/machine/process";
import { PrintTransport } from "@destack/email/print";
import { Bookmark } from "@destack/object/client";
import { SpaceMount } from "@destack/object";
import { Health } from "@destack/object/server";
import type { HostListening } from "@destack/object/workload";
import {
    DISTRIBUTION_LAYER,
    DISTRIBUTION_MANIFEST,
    DistributionManifest,
    DistributionPlatform,
    type PackageRelease,
} from "@destack/package";
import { BunDistribution } from "@destack/package/bun";
import { BuildLayer } from "@destack/package/manifest";
import { Digest, type Identifier, present, schema, Version } from "@destack/schema";
import type { UniverseDefinition } from "@destack/universe";
import { BunUniverse } from "@destack/universe/bun";
import { Profile, Release } from "@destack/update/release";
import type { PlatformBuild, PlatformBuildOptions } from "@platform/distribution";
import { PLATFORM, type PlatformRegion, REGIONS } from "../platform/index.ts";
import { type Supply, WorkerScript, type WranglerConfiguration } from "../cloudflare/script.ts";
import { Custody } from "../deployment/custody.ts";
import { Deployment, LOOPBACK } from "../deployment/deployment.ts";
import {
    Root,
    ROOT,
    type RegionOutputs,
    type UniverseOutputs,
    type WorkerOutputs,
    WRANGLER_VARIABLES,
} from "../deployment/root.ts";
import { LocalTransport } from "@destack/email/local";
import { LocalPublisher } from "./publisher.ts";
import { LocalProcess } from "./process.ts";
import { LocalPorts, LOCAL_DOMAIN } from "./ports.ts";

/** The root of this repository checkout. */
const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** The local PostgreSQL server, the test server of `just postgres up`. */
export const SERVER = "postgres://postgres@127.0.0.1:55432";

/** The person a local universe declares as its organization's owner. */
export const OPERATOR = {
    email: "operator@destack.test",
    handle: "florian",
    name: "Florian",
    region: "eu",
} as const;

/** The root keys of the local universe, used only on this computer. */
const UNIVERSE_ROOT_KEY =
    '{"active":1,"keys":{"1":"DHDaqs60kZjIDOmpchcC6lggMf8L+sHPgayD5fqCuN0="}}';

/** The root keys of the local managed machines by region code, used only on this computer. */
const MACHINE_ROOT_KEYS: ReadonlyMap<string, string> = new Map([
    ["eu", '{"active":1,"keys":{"1":"TO1o+AlghKysP7TyW2QfPhOJOOBa/NRh7/a02fsCgQs="}}'],
    ["us", '{"active":1,"keys":{"1":"w20+AFE9NraWIlc9hkKZfGfhO062wFMYkoG5HJo8K2o="}}'],
]);

/** The usage of a local universe's flags. */
export const USAGE =
    "use local <universe|reset|restart|publish|seed|desktop> [--runtime <bun|workerd>] [--universe <name>], a name of a-z, 0-9 and _";

/** The default local universe's universe port, followed by its other ports. */
const UNIVERSE_PORT = 4100;

/** The local universe without `--universe`: database destack_local, target/local. */
const DEFAULT_NAME = "local";

/** A local universe's name, a PostgreSQL identifier's tail and a directory name. */
const NAME = /^[a-z][a-z0-9_]*$/u;

/** The ports between two local universes' universe ports: their six ports, rounded up. */
const PORT_BLOCK = 10;

/** The suffix of the file beside the local profile's directory with each universe's port. */
const UNIVERSES_SUFFIX = "-universes.json";

/** The file with a served universe's variables for `just local cli`. */
const VARIABLES_FILE = "variables.env";

/** The file recording the PID of the supervising `local universe` process for `local restart`. */
export const SUPERVISOR_PID_FILE = "supervisor.pid";

/** Each local universe's universe port by its stored name, followed by its other services. */
const Universes = schema.record(schema.string(), schema.number().int().positive());

/** The runtimes of a local universe's managed machines: Bun, or workerd as production. */
const LOCAL_RUNTIMES = ["bun", "workerd"] as const;

/** Where a local universe's managed machines run. */
export type LocalRuntime = (typeof LOCAL_RUNTIMES)[number];

/** The directory of a local universe's run under workerd: its files and storage. */
const WORKERD_DIRECTORY = "workerd";

/** The directory of the clones of the checkouts' HEADs a fresh universe publishes. */
const RELEASES_DIRECTORY = "releases";

/** How many times a local universe attempts to publish one package checkout. */
const PACKAGE_PUBLISH_ATTEMPTS = 2;

/** The state directories kept in a seeded snapshot, leaving out throwaway app clones. */
const SNAPSHOT_DIRECTORIES = ["universe", "machines", WORKERD_DIRECTORY] as const;

/** The directories of a local universe's state, removed by a reset. */
const STATE_DIRECTORIES = [...SNAPSHOT_DIRECTORIES, RELEASES_DIRECTORY] as const;

/** The directory holding a quiescent seeded snapshot for fast local resets. */
const SNAPSHOT_DIRECTORY = "snapshot";

/** The file naming the distribution and app commits a snapshot was captured from. */
const SNAPSHOT_KEY_FILE = "key.json";

/** The key identifying whether a seeded snapshot matches the current distribution and apps. */
const SnapshotKey = schema.object({
    /** The SHA-256 digest of the distribution manifest. */
    distribution: schema.string(),
    /** The git HEAD commit of each seeded app package, by package name. */
    apps: schema.record(schema.string(), schema.string()),
    /** Whether the snapshot includes the published apps. */
    hasApps: schema.literal(true),
    /** The clean checkout HEAD commit when the snapshot was captured, absent when dirty. */
    checkout: schema.string().exactOptional(),
});

/** The prefix of directories moved aside for background deletion during a reset. */
const TRASH_PREFIX = ".trash-";

/** The region a local Bun universe runs by default: the platform's own. */
const LOCAL_REGIONS = REGIONS.filter((region) => region.code === PLATFORM.regionId);

/** How often a slow local machine start logs what it is waiting for, in milliseconds. */
const MACHINE_WAIT_LOG_MILLISECONDS = 15_000;

/** The machine's liveness probe, answering after it runs. */
const LIVENESS = "/livez";

/** The machine's readiness probe, answering after it serves every space. */
const READINESS = "/readyz";

/** How long the universe's machines may take to serve every space. */
const READY_MILLISECONDS = 60_000;

/** The name of a stored space's directory, its identifier. */
const SPACE = schema.identifier("space");

/** How long a stored space may take to serve once its machine does, in milliseconds. */
const SPACE_MILLISECONDS = 20_000;

/** The longest pause between loopback readiness probes, in milliseconds. */
const LOOPBACK_POLL_MILLISECONDS = 100;

/**
 * How long a publish or restart waits for the universe to serve it, in milliseconds.
 *
 * A start and its readiness take up to 90 s by their own bounds.
 * The platform check and three app builds then take about 10 to 60 s each.
 */
const SERVE_MILLISECONDS = 300_000;

/** The file a serving universe records its start in, within its directory. */
const START_FILE = "start.json";

/** The last start of a universe: what it serves, or why it is down until the next restart. */
const Start = schema.union([
    schema.object({
        /** The distribution manifest the universe runs. */
        manifest: schema.string(),
        /** When the start began serving, in milliseconds since the epoch. */
        startedAt: schema.number(),
    }),
    schema.object({
        /** Why the start failed. */
        message: schema.string(),
    }),
]);

/** The last start of a universe: what it serves, or why it is down until the next restart. */
type Start = schema.Infer<typeof Start>;

/** How long a started managed machine may take to replicate its enabled status, in milliseconds. */
const MACHINE_SERVE_MILLISECONDS = 60_000;

/** The variables of this process the local universe's machine runs with. */
const INHERITED = [
    "HOME",
    "PATH",
    "TMPDIR",
    "XDG_RUNTIME_DIR",
    "LANG",
    "LC_ALL",
    "USER",
    LOG_LEVEL_VARIABLE,
    LOG_FORMAT_VARIABLE,
] as const;

/** The directory below a local universe's Worker storage where its Workers find each other. */
const WORKER_REGISTRY = "registry";

/** The identifier a run under workerd binds where a deployment's state has a real one. */
const PLACEHOLDER_IDENTIFIER = "0".repeat(32);

/** The offset of a script's inspector port from its own port, clear of the loopback ports. */
const INSPECTOR_OFFSET = 5000;

/** The configuration keys a run under workerd leaves out: routes and tails. */
const DEPLOYED_KEYS = new Set(["routes", "tail_consumers"]);

/** The password local Hyperdrive requires, ignored by the trusting local server. */
const HYPERDRIVE_PASSWORD = "local";

/** The prefix of wrangler's own information lines, such as its access log. */
const WRANGLER_INFO_PREFIX = "[wrangler:info]";

/** The region a run under workerd's files bucket signs for. */
const PLACEHOLDER_REGION = "local";

/** The access key a local run binds in place of a provisioned one. */
const PLACEHOLDER_KEY = { accessKeyId: "local", secretAccessKey: "local" };

/** What a local run's roots provision for a Worker, with a local custody envelope of nothing. */
const PLACEHOLDER_WORKER: WorkerOutputs = { envelope: { kind: "local" }, access: PLACEHOLDER_KEY };

/** A universe on this computer: its state, its loopback ports and its device. */
export class LocalUniverse {
    /** The universe's name as `--universe` gives it. */
    readonly name: string;
    /** Where the managed machines run. */
    readonly runtime: LocalRuntime;
    /** The directory keeping the universe's history and the managed machines' state. */
    readonly directory: string;
    /** The database keeping the account service's tables. */
    readonly database: string;
    /** The loopback port each of the universe's services listens on. */
    readonly ports: LocalPorts;
    /** The device the universe's machine, desktop app and cli share. */
    readonly home: MachineHome;
    /** The platform deployed at the universe's loopback ports. */
    readonly deployment: Deployment;
    /** The host the universe and the machines run on. */
    readonly environment: Environment<HostCapability>;
    /** The universe's telemetry, its records printed as status lines. */
    readonly scope: TelemetryScope;

    /** Lay a local universe out, its workerd state apart from the Bun state of its name. */
    private constructor(
        name: string,
        runtime: LocalRuntime,
        ports: LocalPorts,
        environment: Environment<HostCapability>,
    ) {
        // keep the default Bun universe's device in its own home directory, any other below its directory
        const stored = LocalUniverse.#stored(name, runtime);
        const directory = resolve(CHECKOUT, "target", stored);
        const profile = new Profile("local");
        const origin = `http://${LOCAL_DOMAIN}:${ports.universe}`;
        const user = environment.host.home;
        this.name = name;
        this.runtime = runtime;
        this.directory = directory;
        this.database = `destack_${stored}`;
        this.ports = ports;
        this.home =
            stored === DEFAULT_NAME
                ? new MachineHome(profile, origin, user)
                : new MachineHome(profile, origin, user, resolve(directory, "device"));

        // deploy the platform at the universe's ports, one region on Bun and every region on workerd
        const regions = runtime === "bun" ? LOCAL_REGIONS : REGIONS;
        this.deployment = Deployment.local(ports, environment, regions);
        this.environment = environment;
        this.scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    }

    /** Read a local universe from `[--runtime <runtime>] [--universe <name>]`, refusing more. */
    static async of(
        arguments_: readonly string[],
        environment: Environment<HostCapability>,
    ): Promise<LocalUniverse> {
        // read each leading flag and its value, refusing a flag given twice or without a value
        const flags = new Map<string, string>();
        let index = 0;
        for (
            let flag = arguments_[index];
            flag === "--runtime" || flag === "--universe";
            flag = arguments_[index]
        ) {
            const value = arguments_[index + 1];
            if (value === undefined || flags.has(flag)) {
                throw new Error(USAGE);
            }
            flags.set(flag, value);
            index += 2;
        }

        // refuse a word after the flags, and a runtime or a name outside their sets
        const runtime = LOCAL_RUNTIMES.find((known) => known === (flags.get("--runtime") ?? "bun"));
        const name = flags.get("--universe") ?? DEFAULT_NAME;
        if (index < arguments_.length || runtime === undefined || !NAME.test(name)) {
            throw new Error(USAGE);
        }

        // lay it out from its universe's port
        const port = await LocalUniverse.#port(LocalUniverse.#stored(name, runtime), environment);

        return new LocalUniverse(name, runtime, LocalPorts.at(port), environment);
    }

    /** The flags that select the universe, empty for the default Bun universe. */
    get flags(): string {
        const runtime = this.runtime === "bun" ? "" : ` --runtime ${this.runtime}`;
        const name = this.name === DEFAULT_NAME ? "" : ` --universe ${this.name}`;

        return `${runtime}${name}`;
    }

    /** The directory of the distribution the universe's machines ship. */
    get distribution(): string {
        return join(this.directory, "distribution");
    }

    /** The file with the universe's printed mail. */
    get mail(): string {
        return join(this.directory, "mail.txt");
    }

    /** The variables that run the desktop app and the cli on the universe's device and version. */
    get variables(): Record<string, string> {
        return {
            DESTACK_VERSION: import.meta.destack.package.version,
            DESTACK_PROFILE: this.home.profile.name,
            DESTACK_UNIVERSE_ORIGIN: this.home.universe,
            ...(this.home.isCustom ? { DESTACK_DIRECTORY: this.home.directory } : {}),
            DESTACK_PORT: String(this.ports.machine),
            DESTACK_DISTRIBUTION: this.distribution,
        };
    }

    /** Record the universe's variables as `KEY=value` lines for `just local cli`. */
    async record(): Promise<void> {
        // write them in the universe's directory
        const { files } = this.environment;
        const lines = Object.entries(this.variables).map(([key, value]) => `${key}=${value}\n`);
        await files.mkdir(this.directory, { recursive: true });
        await files.writeTextFile(join(this.directory, VARIABLES_FILE), lines.join(""));
    }

    /** Run a cli command in process on the universe's device, answering its output. */
    async cli(
        command: readonly string[],
        shared?: ComputerDevice,
        stdin?: ReadableStream<Uint8Array>,
    ): Promise<string> {
        // capture stdout and stderr with the universe's environment variables
        const stdout: string[] = [];
        const stderr: string[] = [];
        const decoder = new TextDecoder();
        const capture = (target: string[]) => ({
            write: async (chunk: string | Uint8Array) => {
                target.push(typeof chunk === "string" ? chunk : decoder.decode(chunk));
            },
            writeSync: (chunk: string | Uint8Array) => {
                target.push(typeof chunk === "string" ? chunk : decoder.decode(chunk));
            },
            isTerminal: false,
            columns: undefined,
            rows: undefined,
        });
        const environment = {
            ...this.environment,
            process: Process.with(this.environment.process, {
                variables: { ...this.environment.process.variables, ...this.variables },
                ...(stdin === undefined
                    ? {}
                    : {
                          stdin: {
                              readable: stdin,
                              isTerminal: false,
                              setRawMode: () => {},
                          },
                      }),
                stdout: capture(stdout),
                stderr: capture(stderr),
            }),
        };

        // reuse a shared device, else open one for this command
        await using opened = new AsyncDisposableStack();
        let own: ComputerDevice | undefined;
        const open = async () => {
            if (shared !== undefined) {
                return shared;
            }
            own ??= opened.use(
                await ComputerDevice.open({
                    home: this.home.directory,
                    environment: this.environment,
                    universe: this.home.universe,
                }),
            );

            return own;
        };
        const { CommandLine } = await import("@destack/cli/command");
        const code = await CommandLine.run(
            command,
            open,
            async () => this.home.directory,
            environment,
        );

        // refuse a failed run with its error output
        if (code !== 0) {
            throw new Error(`cli '${command.join(" ")}' failed: '${stderr.join("").trim()}'`);
        }

        return stdout.join("");
    }

    /** Print a status line under the name of the process it concerns. */
    print(name: string, line: string): void {
        this.environment.process.stdout.writeSync(`${name.padEnd(15)}| ${line}\n`);
    }

    /** Serve the universe until a signal or another distribution, which the next worker serves. */
    async *serve(signal: AbortSignal, isRestored: boolean): AsyncGenerator<void, void, undefined> {
        // create the database once, and record the universe's cli variables
        const { deployment, environment } = this;
        await this.#administer((pool) => pool.create(this.database, environment));
        await this.record();

        // read the fixed keys
        const custody = await this.custody();
        await using stack = new AsyncDisposableStack();

        // issue the local release client's assertions
        const publisher = await this.#publisher();
        const issuing = environment.server.http({
            hostname: LOOPBACK,
            port: this.ports.publisher,
            fetch: (request) => publisher.fetch(request),
        });
        stack.defer(async () => issuing.stop(true));

        // declare the universe trusting that client to publish
        const declared = deployment.definition(OPERATOR.email, custody);
        const definition = {
            ...declared,
            platform: { ...declared.platform, clients: [publisher.client] },
        };
        const mail = LocalTransport.file(this.mail, environment.files);

        // ship the checkout's build unless the last one is served again, and publish it once it serves
        await using building = new AsyncDisposableStack();
        let build: PlatformBuild | undefined;
        let latest: ReadonlyMap<string, PackageRelease> = new Map();
        if (!isRestored) {
            latest = await this.#shipped();
            build = building.use(
                await this.#phase("build distribution", () => this.#build(latest)),
            );
            await this.#linkDistribution(build);
        }

        // watch the distribution before starting
        const watching = new AbortController();
        stack.defer(() => watching.abort());
        const watched = await environment.files.watch(this.distribution, {
            signal: AbortSignal.any([signal, watching.signal]),
        });
        const changes = watched[Symbol.asyncIterator]();
        let shipped = await this.manifest();

        // start the universe on the distribution
        let isFresh = false;
        {
            await using _started = await this.#phase("start", () =>
                this.#start(definition, custody, mail, signal, build),
            );

            // set a fresh universe up, then wait until every machine serves
            isFresh = await this.#setUp(signal, build);
            await this.#phase("readiness", () =>
                this.#wait(READINESS, [...this.#regions(), this.#computer()], signal),
            );

            // publish the platform unless its setup did, by the forges' releases once the distribution is lost
            if (build !== undefined && !signal.aborted) {
                const built = build;
                if (!isFresh) {
                    await this.#phase("platform publish", () =>
                        latest.size === 0 ? this.publish(signal) : this.#release(built, signal),
                    );
                }

                // release the build before publishing packages and serving
                await building.disposeAsync();

                // publish the packages against the serving platform
                await this.#phase("packages publish", () => this.#publishPackages(signal));
                shipped = await this.manifest();
            }

            // serve until a manifest ships other releases, recording the start for publish and restart
            if (!isFresh && !signal.aborted) {
                await using _start = await this.recordStart({
                    manifest: shipped,
                    startedAt: this.environment.clock.now(),
                });
                yield;
                await this.#waitManifest(changes, shipped);
            }
        }

        // snapshot the seeded state of a fresh universe
        if (isFresh && !signal.aborted) {
            await this.#phase("snapshot", () => this.#saveSnapshot());
        }
        this.scope.log.info("platform.universe.signaled", {
            "platform.signal": String(signal.reason),
        });
    }

    /** Start the universe, its machines and this computer's machine on the distribution. */
    async #start(
        definition: UniverseDefinition,
        custody: Custody,
        mail: LocalTransport,
        signal: AbortSignal,
        build?: PlatformBuild,
    ): Promise<AsyncDisposableStack> {
        // hold started resources so a partial failure disposes every other one
        await using stack = new AsyncDisposableStack();

        // start the Bun universe and local machine together so the machine boots while the universe binds
        if (this.runtime === "bun") {
            const results = await Promise.allSettled([
                this.#startBun(definition, custody, mail),
                this.#startMachine(signal),
            ]);

            // register every started resource before rethrowing any failure
            for (const result of results) {
                if (result.status === "fulfilled") {
                    stack.use(result.value);
                }
            }
            for (const result of results) {
                if (result.status === "rejected") {
                    throw result.reason;
                }
            }
        }
        // start the workerd universe first, then this computer's machine
        else {
            stack.use(await this.#startWorkerd(definition, custody, mail, build));
            stack.use(await this.#startMachine(signal));
        }

        return stack.move();
    }

    /** Set up a universe without a signed-in device, answering whether it ran fresh setup. */
    async #setUp(signal: AbortSignal, build: PlatformBuild | undefined): Promise<boolean> {
        // skip a signed-in universe, else wait for the regions' machines
        if (await this.#isSignedIn()) {
            return false;
        }
        await this.#phase("liveness", () => this.#wait(LIVENESS, this.#regions(), signal));

        // sign the operator in, then reuse one device for invitations, seeding and observability
        await this.#phase("login", () => this.#login());
        await using device = await ComputerDevice.open({
            home: this.home.directory,
            environment: this.environment,
            universe: this.home.universe,
        });
        await this.#phase("accept owner", () => this.#acceptOwner(device));
        await this.#seed(device, present(build, "a fresh universe's build"), signal);

        return true;
    }

    /** Publish the packages from their checkouts' HEADs against the serving platform. */
    async #publishPackages(signal: AbortSignal): Promise<void> {
        // read the main universe's package checkouts
        const main = LocalUniverse.#main(this.environment);
        const packages = await LocalUniverse.packages(this.environment);

        // open the signed-in operator's device
        await using device = await ComputerDevice.open({
            home: this.home.directory,
            environment: this.environment,
            universe: this.home.universe,
        });

        // publish each package's HEAD, retrying once before reporting a failure
        await Promise.all(
            packages.map(async ({ name, commit }) => {
                // skip a new package before its first commit
                if (commit === undefined) {
                    this.print("packages", `skipped ${name}: has no commit`);

                    return;
                }

                // publish from a clone without taking down the serving universe
                const head = await this.#clone(name, main.checkout(`/${name}.git`));
                for (let attempt = 1; attempt <= PACKAGE_PUBLISH_ATTEMPTS; attempt += 1) {
                    if (signal.aborted) {
                        return;
                    }
                    try {
                        await this.cli(["publish", head, "--yes"], device);
                        this.print("packages", `published ${name}`);

                        return;
                    } catch (error: unknown) {
                        const message = error instanceof Error ? error.message : String(error);
                        if (attempt < PACKAGE_PUBLISH_ATTEMPTS) {
                            this.print("packages", `retrying ${name}: ${message}`);
                        } else {
                            this.print("packages", `failed ${name}: ${message}`);
                        }
                    }
                }
            }),
        );
    }

    /** Read the main universe's home, which holds the package checkouts. */
    static #main(environment: Environment<HostCapability>): MachineHome {
        const release = new Profile("release");

        return new MachineHome(release, release.universe, environment.host.home);
    }

    /** Read the main universe's package checkouts, each with its HEAD commit if any. */
    static async packages(
        environment: Environment<HostCapability>,
    ): Promise<readonly { readonly name: string; readonly commit: string | undefined }[]> {
        // list the checkouts of each platform handle
        const { files } = environment;
        const main = LocalUniverse.#main(environment);
        const listed = await Promise.all(
            [PLATFORM.handle, ...PLATFORM.publishers].map(async (handle) => {
                // skip a missing directory
                const directory = main.checkout(`/@${handle}`);
                const entries = (await files.exists(directory))
                    ? await files.readDirectory(directory)
                    : [];

                return entries
                    .filter((entry) => entry.kind === "directory")
                    .map((entry) => `@${handle}/${entry.name}`);
            }),
        );
        const names = listed.flat().toSorted();

        // read each commit, none in a folder without a repository or a first commit
        return await Promise.all(
            names.map(async (name) => {
                // ask git, which exits with 128 without one
                const repository = join(main.checkout(`/${name}.git`), ".git");
                const read = ["git", "--git-dir", repository, "rev-parse", "--verify", "HEAD"];
                const { code, output } = await Command.run(environment, read, { outcomes: [128] });

                return { name, commit: code === 0 ? output.trim() : undefined };
            }),
        );
    }

    /** Clone an app's committed HEAD into the universe's releases, or update its clone. */
    async #clone(name: string, checkout: string): Promise<string> {
        // update an earlier clone in place, as the machine's warm compilers run in it
        const path = join(this.directory, RELEASES_DIRECTORY, name);
        if (await this.environment.files.exists(path)) {
            const fetch = ["git", "-C", path, "fetch", "--quiet", checkout, "HEAD"];
            await Command.run(this.environment, fetch, {});
            const reset = ["git", "-C", path, "reset", "--quiet", "--hard", "FETCH_HEAD"];
            await Command.run(this.environment, reset, {});
        }
        // else clone it
        else {
            const clone = ["git", "clone", "--quiet", checkout, path];
            await Command.run(this.environment, clone, {});
        }

        return path;
    }

    /** Report whether someone is signed in on the universe's device. */
    async #isSignedIn(): Promise<boolean> {
        const { home } = this;
        await using device = await ComputerDevice.open({
            home: home.directory,
            environment: this.environment,
            universe: home.universe,
        });

        return (await device.login()) !== undefined;
    }

    /** Sign the operator in on the universe's device, signing them up the first time. */
    async #login(): Promise<void> {
        // run the cli's login in process, feeding the mailed code on stdin once it arrives
        const { clock, files } = this.environment;
        const { email, handle, name, region } = OPERATOR;
        const mail = LocalTransport.file(this.mail, files);
        const before = (await mail.codes()).filter((code) => code.email === email).length;
        const login = [
            "login",
            "--email",
            email,
            "--handle",
            handle,
            "--name",
            name,
            "--region",
            region,
        ];
        const stdin = new ReadableStream<Uint8Array>({
            async pull(controller) {
                const code = await mail.code(email, before, clock);
                controller.enqueue(new TextEncoder().encode(`${code}\n`));
                controller.close();
            },
        });
        await this.cli(login, undefined, stdin);
    }

    /** Accept the universe's invitation to own the platform's organization. */
    async #acceptOwner(device: ComputerDevice): Promise<void> {
        // list the operator's invitations to own an organization
        const words = ["user", "@me", "invitations", "--json"];
        const { items } = schema
            .object({ items: schema.array(Invitation.schema) })
            .parse(JSON.parse(await this.cli(words, device)));
        const owning = items.filter(
            ({ relationship }) =>
                relationship.object.type === "organization" &&
                "relation" in relationship &&
                relationship.relation === "owner",
        );

        // accept each one
        for (const invitation of owning) {
            await this.cli(["user", "@me", "accept", "--invitation", invitation.id], device);
        }
    }

    /** Publish to the forges, then seed what the releases grant as the operator. */
    async #seed(
        device: ComputerDevice<LoopbackCredential>,
        build: PlatformBuild,
        signal: AbortSignal,
    ): Promise<void> {
        // publish to the forges, then seed
        await this.#phase("platform publish", () => this.#release(build, signal));
        await this.#phase("seed", () =>
            this.deployment.seed(device, this.environment.process.variables),
        );
    }

    /** List the origins of the regions' managed machines. */
    #regions(): string[] {
        return this.deployment.regions.map((region) => this.deployment.machineOrigin(region));
    }

    /** Describe how this universe builds the platform: browser on Bun, all runtimes on workerd. */
    #buildOptions(version: string): Extract<PlatformBuildOptions, { readonly mode: "release" }> {
        return this.runtime === "bun"
            ? { version, mode: "release", runtimes: ["browser"] }
            : { version, mode: "release" };
    }

    /** Read the origin of this computer's machine. */
    #computer(): string {
        return `http://${LOOPBACK}:${this.ports.machine}`;
    }

    /** Wait until each machine answers a probe, printing why one does not by the deadline. */
    async #wait(probe: string, origins: readonly string[], signal: AbortSignal): Promise<void> {
        // probe each machine in parallel on a short loopback interval until it answers or the deadline passes
        const { clock, network } = this.environment;
        const deadline = clock.now() + READY_MILLISECONDS;
        const poll = {
            now: () => clock.now(),
            sleep: (milliseconds: number, abort?: AbortSignal) =>
                clock.sleep(Math.min(milliseconds, LOOPBACK_POLL_MILLISECONDS), abort),
        };
        await Promise.all(
            origins.map(async (origin) => {
                // print why a machine does not answer, and serve anyway
                const send = () => network.fetch(new Request(`${origin}${probe}`, { signal }));
                const { status, reason } = await Health.poll(send, poll, deadline, signal);
                if (status !== "up") {
                    this.print(
                        "waiting",
                        `${origin} does not answer ${probe}: ${status}: ${reason}`,
                    );
                }
            }),
        );
    }

    /** Wait until the distribution ships other releases or its watch ends. */
    async #waitManifest(changes: AsyncIterator<FileEvent>, shipped: string): Promise<void> {
        // read the manifest on each change of it until it differs, stepping by hand so the watch stays open
        let manifest = shipped;
        while (manifest === shipped) {
            const change = await changes.next();
            if (change.done === true) {
                return;
            }
            if (change.value.path === DISTRIBUTION_MANIFEST) {
                manifest = await this.manifest();
            }
        }
        this.scope.log.info("platform.universe.restarted", { "file.path": this.distribution });
    }

    /** Build for release in a release universe, else in development for its machines. */
    async #options(version: string): Promise<PlatformBuildOptions> {
        // build a release universe for release
        const { releaseVersion } = await import("@platform/distribution");
        if (Version.isRelease(releaseVersion(this.environment))) {
            return { version, mode: "release" };
        }

        // build in development for the platform its managed machines run on
        const platform =
            this.runtime === "workerd" ? "workerd" : DistributionPlatform.of(this.environment.host);

        return { version, mode: "development", platform };
    }

    /** Read the version all the distribution's releases share. */
    async #version(): Promise<string> {
        const { releases } = await BunDistribution.read(this.distribution, this.environment.files);

        return present(releases[0], "the distribution's first release").package.version;
    }

    /** Read the distribution's manifest as written. */
    manifest(): Promise<string> {
        return this.environment.files.readTextFile(join(this.distribution, DISTRIBUTION_MANIFEST));
    }

    /** Link the distribution a build ships to its layer in the build store. */
    async #linkDistribution(build: PlatformBuild): Promise<void> {
        const platform = DistributionPlatform.of(this.environment.host);
        await build.linkDistribution(this.distribution, platform);
        this.scope.log.info("platform.distribution.linked", {
            "file.path": this.distribution,
        });
    }

    /** Publish the checkout's releases and wait until the spaces that served before serve them. */
    async ship(): Promise<boolean> {
        // publish the checkout's releases
        const before = await this.#refusals();
        const isReleased = await this.publish();
        const manifest = await this.manifest();

        // skip the wait for a universe nobody serves
        const isServed = await this.environment.files.exists(
            join(this.directory, SUPERVISOR_PID_FILE),
        );
        if (!isServed) {
            this.print("served", "no local universe runs");

            return isReleased;
        }

        // wait until the universe serves the new distribution
        await this.requireStart((start) => start.manifest === manifest);

        // fail for a space that served before and refuses now
        const refusals = [...(await this.#refusals())].filter(([space]) => !before.has(space));
        if (refusals.length > 0) {
            const reasons = refusals.map(([space, reason]) => `space '${space}': ${reason}`);
            throw new Error(
                `release cannot serve, correct it and run 'just local restart':\n${reasons.join("\n")}`,
            );
        }

        return isReleased;
    }

    /** Read why each stored space that does not serve refuses, by space. */
    async #refusals(): Promise<ReadonlyMap<string, string>> {
        // ask the spaces of each region's machine
        const { files } = this.environment;
        const refusals = new Map<string, string>();
        for (const region of this.deployment.regions) {
            // read the spaces the region's machine stores, none on workerd
            const directory = join(this.directory, "machines", region.code, "spaces");
            const entries = (await files.exists(directory))
                ? await files.readDirectory(directory)
                : [];
            const spaces = entries
                .map(({ name }) => name)
                .filter((name) => SPACE.safeParse(name).success);

            // ask each one
            const origin = this.deployment.machineOrigin(region);
            await Promise.all(
                spaces.map(async (space) => {
                    const refusal = await this.refusal(SpaceMount.url(origin, space));
                    if (refusal !== undefined) {
                        refusals.set(space, refusal);
                    }
                }),
            );
        }

        return refusals;
    }

    /** Ask a space until it serves, answering why it does not by the deadline. */
    async refusal(url: string): Promise<string | undefined> {
        // ask again while it starts, as a space starts on demand
        const { clock, network } = this.environment;
        const deadline = clock.now() + SPACE_MILLISECONDS;
        let refusal = "it was not asked";
        while (clock.now() < deadline) {
            const answered = await network
                .fetch(new Request(`${url}${READINESS}`))
                .catch((error: unknown) => String(error));
            if (typeof answered === "string") {
                refusal = answered;
            } else if (answered.ok) {
                await answered.body?.cancel();

                return undefined;
            } else {
                refusal = (await answered.text()).trim();
            }
            await clock.sleep(LOOPBACK_POLL_MILLISECONDS);
        }

        return refusal;
    }

    /** Publish the checkout's releases as a deploy does, answering whether it released any. */
    async publish(signal?: AbortSignal): Promise<boolean> {
        // read the forges' latest releases
        const { environment } = this;
        const { PlatformBuild } = await import("@platform/distribution");
        const packages = await PlatformBuild.releases(CHECKOUT, environment);
        const latest = await PlatformBuild.latest(await this.#session(), environment, packages);

        // publish the checkout's build, then ship it to the serving universe
        await using build = await this.#build(latest);
        const isReleased = await this.#release(build, signal);
        await this.#linkDistribution(build);

        return isReleased;
    }

    /** Read each package's release in the distribution on disk, none before the first. */
    async #shipped(): Promise<ReadonlyMap<string, PackageRelease>> {
        // read the distribution, if any
        const { files, host } = this.environment;
        if (!(await files.exists(join(this.distribution, DISTRIBUTION_MANIFEST)))) {
            return new Map();
        }
        const { releases } = await BunDistribution.read(this.distribution, files);

        // key each release by its package's name
        const platform = DistributionPlatform.of(host);

        return new Map(
            releases.map((release) => {
                const image = present(release.images[platform], "the release's image");

                return [release.package.name, { package: release.package, image }];
            }),
        );
    }

    /** Build the checkout after its source's version, reusing the releases that did not change. */
    async #build(latest: ReadonlyMap<string, PackageRelease>): Promise<PlatformBuild> {
        // leave out releases from before the source's version, as engines never go back
        const { PlatformBuild, releaseVersion } = await import("@platform/distribution");
        const given = releaseVersion(this.environment);
        const source = Version.parse(given);
        const reused = new Map(
            [...latest].filter(
                ([, each]) => Version.compare(each.package.version, Version.release(source)) > 0,
            ),
        );

        // release a new universe at the release's own version, else changed packages after the last
        const version =
            latest.size === 0 && Version.isRelease(given)
                ? given
                : PlatformBuild.next(reused, source, this.environment.clock.now());

        return await PlatformBuild.build(CHECKOUT, this.environment, {
            ...this.#buildOptions(version),
            latest: reused,
        });
    }

    /** Publish a build's changed releases to the forges, answering whether it released any. */
    async #release(build: PlatformBuild, signal?: AbortSignal): Promise<boolean> {
        const { readCommit } = await import("@platform/distribution");
        const commit = await readCommit(CHECKOUT, this.environment);

        return await build.publish(await this.#session(), { commit }, signal);
    }

    /** Sign in as the local release client. */
    async #session(): Promise<Session> {
        // call the universe as the client its definition trusts
        const { deployment, environment } = this;
        const publisher = await this.#publisher();
        const send = (request: Request) => environment.network.fetch(request);

        return new Session(
            new IssuerCredential(publisher.signer, deployment.universe.issuer, send, environment),
            { universe: deployment.universe.origin, send, bookmark: new Bookmark(), environment },
        );
    }

    /** Open the local release client's issuer at its loopback port. */
    #publisher(): Promise<LocalPublisher> {
        return LocalPublisher.open(`http://${LOOPBACK}:${this.ports.publisher}`, this.environment);
    }

    /** Record a start, removing the record once it stops or the next begins. */
    async recordStart(start: Start): Promise<AsyncDisposableStack> {
        // replace the file through a temporary one
        const { files, process } = this.environment;
        const path = join(this.directory, START_FILE);
        const temporary = `${path}.${process.id}`;
        await files.writeTextFile(temporary, JSON.stringify(start));
        await files.rename(temporary, path);

        // remove it with the start
        const stack = new AsyncDisposableStack();
        stack.defer(() => files.remove(path, { force: true }));

        return stack;
    }

    /** Remove the last start, for a wait to read the next alone. */
    async clearStart(): Promise<void> {
        const path = join(this.directory, START_FILE);
        await this.environment.files.remove(path, { force: true });
    }

    /** Read the last start, none while one begins or stops. */
    async startMaybe(): Promise<Start | undefined> {
        // read the file once, as a restart may remove it at any moment
        const path = join(this.directory, START_FILE);
        const text = await this.environment.files.readTextFile(path).catch(FileSystemError.absent);

        return text === undefined ? undefined : Start.parse(JSON.parse(text));
    }

    /** Wait until another process serves a matching start, refusing one that takes too long. */
    async requireStart(
        matches: (start: Extract<Start, { readonly manifest: string }>) => boolean,
    ): Promise<void> {
        // wait until the deadline
        const deadline = this.environment.clock.timeout(SERVE_MILLISECONDS);
        await this.awaitStart(matches, deadline).catch((error: unknown) => {
            if (!deadline.aborted) {
                throw error;
            }
            const seconds = SERVE_MILLISECONDS / 1000;
            throw new Error(
                `cannot wait for local universe '${this.deployment.name}': it did not serve within ${seconds} seconds`,
                { cause: error },
            );
        });
    }

    /** Wait until a universe serves a matching start or the signal aborts, refusing a failure. */
    async awaitStart(
        matches: (start: Extract<Start, { readonly manifest: string }>) => boolean,
        signal: AbortSignal,
    ): Promise<void> {
        // read the start on a short interval until it matches
        const { environment } = this;
        while (!signal.aborted) {
            const start = await this.startMaybe();
            if (start !== undefined && "message" in start) {
                throw new Error(
                    `cannot wait for local universe '${this.deployment.name}': ${start.message}, its terminal says why`,
                );
            } else if (start !== undefined && matches(start)) {
                this.print("served", `started at ${new Date(start.startedAt).toISOString()}`);

                return;
            }
            await environment.clock.sleep(LOOPBACK_POLL_MILLISECONDS, signal);
        }
        signal.throwIfAborted();
    }

    /** Signal a running local universe supervisor to respawn its worker on fresh engine code. */
    async restart(): Promise<void> {
        // read the supervising process's PID, failing loudly when no local universe is running
        const { environment } = this;
        const pidPath = join(this.directory, SUPERVISOR_PID_FILE);
        if (!(await environment.files.exists(pidPath))) {
            throw new Error(
                `cannot restart local universe '${this.deployment.name}': no supervisor PID at '${pidPath}'`,
            );
        }
        const pid = (await environment.files.readTextFile(pidPath)).trim();

        // remove the last start before the signal
        await this.clearStart();
        await Command.run(environment, ["kill", "-USR1", pid], {});
        this.print("restart", `signaled supervisor ${pid}`);
    }

    /** Run a setup or reset phase and print its elapsed seconds. */
    async #phase<Result>(name: string, work: () => Promise<Result>): Promise<Result> {
        // time the phase and report its elapsed seconds
        const startedAt = this.environment.clock.now();
        const result = await work();
        const elapsed = ((this.environment.clock.now() - startedAt) / 1000).toFixed(1);
        this.print("phase", `${name} in ${elapsed} s`);

        return result;
    }

    /** Drop the universe's state, answering whether a matching snapshot matches the checkout. */
    async reset(isFresh = false): Promise<boolean> {
        // restore the seeded snapshot when its stored formats and app commits still match
        const restored = isFresh
            ? "none"
            : await this.#phase("restore snapshot", () => this.#restoreSnapshot());
        if (restored !== "none") {
            return restored === "exact";
        }

        // erase the universe's machine, refused while it runs, then the database and stale snapshot
        await this.#phase("wipe", async () => {
            // erase the local machine and drop both databases
            const { environment } = this;
            const { directory } = this.home;
            const { origin } = this.deployment.universe;
            const store = Computer.keychainStore(directory, origin, environment);
            await Computer.erase(
                directory,
                (service) => new BunKeychain(service, environment.files, store),
                environment,
                (path) => this.#trash([path]),
            );
            await this.#administer(async (pool) => {
                await pool.drop(this.database, environment);
                await pool.drop(this.#snapshotDatabase, environment);
            });

            // move stale state directories aside immediately and remove them in the background
            const paths = [...STATE_DIRECTORIES, SNAPSHOT_DIRECTORY].map((state) =>
                join(this.directory, state),
            );
            await this.#trash(paths);
        });

        return false;
    }

    /** Rename existing paths aside on the same filesystem, then delete them in the background. */
    async #trash(paths: readonly string[]): Promise<void> {
        // schedule background deletion, logging any failure rather than swallowing it
        const { clock, files } = this.environment;
        const stamp = clock.now();
        const removeLater = (aside: string) => {
            void files.remove(aside, { recursive: true, force: true }).catch((error: unknown) => {
                this.scope.log.warn("platform.universe.trash.failed", {
                    "file.path": aside,
                    "error.message": String(error),
                });
            });
        };

        // sweep any leftover trash directories from an earlier interrupted reset
        if (await files.exists(this.directory)) {
            for (const entry of await files.readDirectory(this.directory)) {
                if (entry.name.startsWith(TRASH_PREFIX)) {
                    removeLater(join(this.directory, entry.name));
                }
            }
        }

        // rename each existing path aside for O(1) clearance, falling back to blocking removal on error
        await Promise.all(
            paths.map(async (path, index) => {
                if (!(await files.exists(path))) {
                    return;
                }
                const aside = join(
                    dirname(path),
                    `${TRASH_PREFIX}${stamp}-${index}-${basename(path)}`,
                );
                try {
                    await files.rename(path, aside);
                    removeLater(aside);
                } catch {
                    await files.remove(path, { recursive: true, force: true });
                }
            }),
        );
    }

    /** Read the checkout's HEAD commit when workspace packages are clean, else absent. */
    async #cleanCheckout(): Promise<string | undefined> {
        // check workspace packages and lockfile for uncommitted changes
        const result = await Command.run(
            this.environment,
            [
                "git",
                "-C",
                CHECKOUT,
                "status",
                "--porcelain",
                "--",
                "@destack",
                "@platform",
                "bun.lock",
            ],
            {},
        );
        if (result.output.trim() !== "") {
            return undefined;
        }

        // read the checkout's commit hash
        const { readCommit } = await import("@platform/distribution");

        return await readCommit(CHECKOUT, this.environment);
    }

    /** The template database storing this universe's seeded snapshot. */
    get #snapshotDatabase(): string {
        return `${this.database}_seed`;
    }

    /** Compute the key of the current distribution manifest and seeded app commits. */
    async #snapshotKey(): Promise<schema.Infer<typeof SnapshotKey> | undefined> {
        // require an existing distribution manifest
        const { environment } = this;
        const manifest = join(this.distribution, DISTRIBUTION_MANIFEST);
        if (!(await environment.files.exists(manifest))) {
            return undefined;
        }
        const distribution = await Digest.of(
            await environment.files.readFile(manifest),
            environment.crypto,
        );

        // read each seeded package's HEAD commit
        const packages = await LocalUniverse.packages(environment);
        const commits = packages.flatMap(({ name, commit }) =>
            commit === undefined ? [] : [[name, commit] as const],
        );

        // include the clean checkout commit so warm restores skip publishes only without local edits
        const checkout = await this.#cleanCheckout();

        return {
            distribution,
            apps: Object.fromEntries(commits),
            hasApps: true,
            ...(checkout === undefined ? {} : { checkout }),
        };
    }

    /** Snapshot the quiescent seeded database and state directories for fast resets. */
    async #saveSnapshot(): Promise<void> {
        // compute the key before writing the snapshot
        const { environment } = this;
        const key = await this.#snapshotKey();
        if (key === undefined) {
            return;
        }

        // clone the quiescent database into its template and copy state directories
        const snapshot = join(this.directory, SNAPSHOT_DIRECTORY);
        await environment.files.remove(snapshot, { recursive: true, force: true });
        await environment.files.mkdir(snapshot, { recursive: true });
        await this.#administer((pool) =>
            pool.clone(this.database, this.#snapshotDatabase, environment),
        );
        const directories = [
            ...SNAPSHOT_DIRECTORIES.map(
                (state) => [join(this.directory, state), join(snapshot, state)] as const,
            ),
            [this.home.directory, join(snapshot, "home")] as const,
        ];
        await Promise.all(
            directories.map(async ([source, target]) => {
                if (await environment.files.exists(source)) {
                    await environment.files.copy(source, target);
                }
            }),
        );
        await environment.files.writeTextFile(
            join(snapshot, SNAPSHOT_KEY_FILE),
            `${JSON.stringify(key, undefined, 4)}\n`,
        );
        this.scope.log.info("platform.universe.snapshotted", {
            "db.namespace": this.#snapshotDatabase,
            "file.path": snapshot,
        });
    }

    /** Restore a matching seeded snapshot into the universe's database and state directories. */
    async #restoreSnapshot(): Promise<"exact" | "restored" | "none"> {
        // verify the snapshot key, home directory and template database all exist and match
        const { environment } = this;
        const snapshot = join(this.directory, SNAPSHOT_DIRECTORY);
        const keyFile = join(snapshot, SNAPSHOT_KEY_FILE);
        if (
            !(await environment.files.exists(keyFile)) ||
            !(await environment.files.exists(this.home.directory))
        ) {
            return "none";
        }
        const current = await this.#snapshotKey();
        if (current === undefined) {
            return "none";
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(await environment.files.readTextFile(keyFile));
        } catch {
            return "none";
        }
        const stored = SnapshotKey.safeParse(parsed);
        const isMatching =
            stored.success &&
            stored.data.distribution === current.distribution &&
            JSON.stringify(stored.data.apps) === JSON.stringify(current.apps);
        if (!isMatching) {
            return "none";
        }
        let hasDatabase = false;
        await this.#administer(async (pool) => {
            hasDatabase = await pool.exists(this.#snapshotDatabase, environment);
        });
        if (!hasDatabase) {
            return "none";
        }

        // refuse restoring while the local machine is still running
        {
            await using lock = await environment.files.tryLock(
                join(this.home.directory, "machine.lock"),
                "exclusive",
            );
            if (lock === undefined) {
                throw new Error("cannot reset the local universe: running, so stop it first");
            }
        }

        // clone the template database and replace the state directories while keeping the keychain
        await this.#administer((pool) =>
            pool.clone(this.#snapshotDatabase, this.database, environment),
        );
        const directories = [
            ...STATE_DIRECTORIES.map(
                (state) => [join(snapshot, state), join(this.directory, state)] as const,
            ),
            [join(snapshot, "home"), this.home.directory] as const,
        ];
        await this.#trash(directories.map(([, target]) => target));
        await Promise.all(
            directories.map(async ([source, target]) => {
                // restore each snapshotted directory
                if (await environment.files.exists(source)) {
                    await environment.files.copy(source, target);
                }
            }),
        );
        this.scope.log.info("platform.universe.restored", {
            "db.namespace": this.database,
            "file.path": snapshot,
        });
        const isExact = current.checkout !== undefined && stored.data.checkout === current.checkout;

        return isExact ? "exact" : "restored";
    }

    /** Print how to open the universe in a browser and the cli. */
    printReady(): void {
        // show the runtime and the name in the commands of a universe other than the default
        const { flags } = this;
        this.print("ready", `${this.deployment.universe.origin}/ opens Destack in a browser`);
        this.print("ready", `just local cli${flags} <command> runs the cli`);
        this.print(
            "ready",
            `just local publish${flags} publishes checkout changes without resetting`,
        );
        this.print("ready", "Ctrl-C stops everything");
    }

    /** Keep the fixed local root keys in the clear with each managed machine's key they derive. */
    async custody(): Promise<Custody> {
        const { environment } = this;
        const machines = await Promise.all(
            this.deployment.regions.map(async (region) => {
                // derive the machine's key from its fixed root keys
                const { id } = region.machine;
                const rootKey = LocalUniverse.#rootKey(region);
                const keychain = new MemoryKeychain();
                await MachineKey.save(id, await LocalKeyring.read(rootKey, environment), keychain);
                const key = present(await keychain.load(id), `the key of ${id}`);
                const { publicKey } = await KeyPair.read(key, environment.crypto);

                return [id, { envelope: { kind: "local" }, rootKey, publicKey, key }] as const;
            }),
        );

        return new Custody({
            universe: { envelope: { kind: "local" }, rootKey: UNIVERSE_ROOT_KEY },
            machines: Object.fromEntries(machines),
        });
    }

    /** Start the universe and the managed machines on Bun in this process. */
    async #startBun(
        definition: UniverseDefinition,
        custody: Custody,
        mail: LocalTransport,
    ): Promise<AsyncDisposableStack> {
        // read the distribution bundled with the universe and its managed machines
        const { deployment, environment } = this;
        await using stack = new AsyncDisposableStack();
        const target = DistributionPlatform.of(environment.host);
        const manifest = await BunDistribution.read(this.distribution, environment.files);
        const layer = await BuildLayer.open(
            join(this.distribution, DISTRIBUTION_LAYER),
            environment,
        );

        // start the universe
        const universe = stack.use(
            await BunUniverse.start({
                environment,
                definition,
                origin: deployment.universe,
                database: `${SERVER}/${this.database}`,
                rootKey: custody.record.universe.rootKey,
                providers: deployment.providers(
                    (id) => environment.process.variables[Deployment.providerSecret(id)],
                ),
                mail: new PrintTransport(async (text) => {
                    this.print("mail", text);
                    await mail.push(text);
                }),
                directory: join(this.directory, "universe"),
                report: (error) => Computer.capture(environment.telemetry, "universe", error),
                distribution: DistributionManifest.releases(manifest, target),
                layer,
            }),
        );
        this.scope.log.info("platform.universe.started", {
            "url.full": deployment.universe.origin,
        });

        // start each managed machine of the platform's account in parallel on the distribution
        const distribution = {
            manifest,
            layer,
            templates: new Map<string, Promise<Uint8Array>>(),
        };
        const owner = await new Directory(universe.database.snapshot()).account(PLATFORM.handle);
        const accountId = present(owner, "the platform's account");
        await Promise.all(
            this.deployment.regions.map(async (region) => {
                // start the region's machine and wait until it answers healthy
                const served = region.code === PLATFORM.regionId ? universe.listening : undefined;
                const machine = await this.#startCloud(
                    region,
                    accountId,
                    distribution,
                    custody,
                    served,
                    stack,
                );
                const window = environment.clock.timeout(MACHINE_SERVE_MILLISECONDS);
                await machine.machine.health.waitUp(window);
                this.scope.log.info("platform.machine.started", {
                    "platform.machine.name": region.machine.name,
                    "url.full": deployment.machineOrigin(region),
                });
            }),
        );

        return stack.move();
    }

    /** Start a region's managed machine on Bun, serving the universe when given. */
    async #startCloud(
        region: PlatformRegion,
        accountId: Identifier<"account">,
        distribution: Pick<ComputerOptions, "manifest" | "layer" | "templates">,
        custody: Custody,
        universe: HostListening | undefined,
        stack: AsyncDisposableStack,
    ): Promise<Computer> {
        // keep the machine's root keys and its key in memory, one keychain per service
        const { deployment, environment } = this;
        const { id, name } = region.machine;
        const keys = custody.machine(id);
        const keychains = new Map<string, MemoryKeychain>();
        const keychain = (service: string): Keychain => {
            const kept = keychains.get(service) ?? new MemoryKeychain();
            keychains.set(service, kept);

            return kept;
        };
        await keychain(ROOT_KEYS).save(id, keys.rootKey);
        await keychain(MACHINE_KEYS).save(id, keys.key);

        // listen first, and stop listening after the computer closes
        let started: Computer | undefined;
        const origin = new URL(deployment.machineOrigin(region));
        const listener = environment.server.http({
            hostname: origin.hostname,
            port: Number(origin.port),
            idleTimeout: Computer.idleTimeout,
            ...this.#listen(() => started, universe),
        });
        stack.defer(async () => listener.stop(true));

        // start it enrolled as a managed machine of the platform's account in the region
        const directory = join(this.directory, "machines", name);
        await new MachineProcess(directory, environment).createDirectory();
        const enrollment: MachineEnrollment = {
            kind: "managed",
            accountId,
            universe: deployment.universe.toJSON(),
            status: "enrolled",
        };
        const located = await environment.files.realPath(directory);
        started = stack.use(
            await Computer.start({
                isolation: "sandbox",
                directory: located,
                universe: deployment.universe.origin,
                port: Number(origin.port),
                environment,
                localObjects: DESKTOP_OBJECTS,
                ...distribution,
                trees: Computer.ownedTrees(located),
                keychain,
                toolchain: async () =>
                    (await import("@destack/package/toolchain")).Toolchain.workspace(),
                configure: async (...args) =>
                    (await import("@destack/check")).configurePackage(...args),
                machineId: id,
                enrollment,
                process: {
                    version: deployment.name,
                    pid: environment.process.id,
                    startedAt: environment.clock.now(),
                },
                shutdown: () =>
                    this.scope.log.info("platform.machine.signaled", {
                        "platform.machine.name": name,
                    }),
            }),
        );

        return started;
    }

    /** Start the universe and managed machines as Workers under workerd, like production. */
    async #startWorkerd(
        definition: UniverseDefinition,
        custody: Custody,
        mail: LocalTransport,
        existing?: PlatformBuild,
    ): Promise<AsyncDisposableStack> {
        // reuse the build serve() already built, else build the checkout at the distribution's version
        const { deployment, environment } = this;
        await using owned = new AsyncDisposableStack();
        let build: PlatformBuild;
        if (existing !== undefined) {
            build = existing;
        } else {
            const { PlatformBuild } = await import("@platform/distribution");
            build = owned.use(
                await PlatformBuild.build(
                    CHECKOUT,
                    environment,
                    await this.#options(await this.#version()),
                ),
            );
        }

        // serve the universe's files from a local bucket over S3
        await using stack = new AsyncDisposableStack();
        const directory = join(this.directory, WORKERD_DIRECTORY);
        const files = stack.use(
            await LocalBucket.open(join(directory, "files"), "universe", environment),
        );
        const bucket = `destack-${deployment.name}-files-universe`;
        const s3 = new S3Server({
            region: PLACEHOLDER_REGION,
            credentials: async (id) =>
                id === PLACEHOLDER_KEY.accessKeyId ? PLACEHOLDER_KEY : undefined,
            open: async (name) => (name === bucket ? files : undefined),
            environment,
        });
        const listener = environment.server.http({
            hostname: LOOPBACK,
            port: 0,
            fetch: (request) => s3.fetch(request),
        });
        stack.defer(() => listener.stop(true));

        // configure the scripts over placeholder outputs, without the tails
        const releases = await build.writeAssets(join(directory, "assets"));
        const universe: UniverseOutputs = {
            account: PLACEHOLDER_IDENTIFIER,
            server: {
                host: LOOPBACK,
                user: PLACEHOLDER_IDENTIFIER,
                password: PLACEHOLDER_IDENTIFIER,
                authority: PLACEHOLDER_IDENTIFIER,
            },
            maintenance: PLACEHOLDER_IDENTIFIER,
            files: { endpoint: listener.url, bucket, region: PLACEHOLDER_REGION },
            ...PLACEHOLDER_WORKER,
        };
        const region = (served: PlatformRegion): RegionOutputs => ({
            account: PLACEHOLDER_IDENTIFIER,
            bucket: `destack-${deployment.name}-${served.code}`,
            host: new URL(deployment.machineOrigin(served)).host,
            ...PLACEHOLDER_WORKER,
        });
        const scripts = WorkerScript.all(deployment).filter(
            (script) => script.target.kind !== "tail",
        );
        const supply = await WorkerScript.supply(build, definition);

        // start every script at once, the universe reached through the platform region's machine
        await Promise.all(
            scripts.map((script) =>
                this.#startWorker(
                    script,
                    script.configure(universe, PLACEHOLDER_IDENTIFIER, region, releases),
                    supply,
                    custody,
                    mail,
                    stack,
                ),
            ),
        );

        return stack.move();
    }

    /** Start a script's local workerd and wait until it answers, recording its start. */
    async #startWorker(
        script: WorkerScript,
        configuration: WranglerConfiguration,
        supply: Supply,
        custody: Custody,
        mail: LocalTransport,
        stack: AsyncDisposableStack,
    ): Promise<void> {
        // start it in a span
        const { deployment, environment } = this;
        const storage = join(this.directory, WORKERD_DIRECTORY, "storage");
        await this.scope.span(
            "platform.worker.start",
            { "platform.worker.name": script.service, "url.full": script.origin },
            async () => {
                // write the configuration without what only a deployment binds, and placeholder secrets beside it
                const local = Object.fromEntries(
                    Object.entries(configuration).filter(([key]) => !DEPLOYED_KEYS.has(key)),
                );

                // log at this process's level
                const level = environment.process.variables[LOG_LEVEL_VARIABLE];
                const vars = schema.record(schema.string(), schema.unknown()).parse(local["vars"]);
                const leveled =
                    level === undefined
                        ? local
                        : { ...local, vars: { ...vars, [LOG_LEVEL_VARIABLE]: level } };
                const path = await script.write(leveled, supply);
                const placeholders = deployment.providers(() => PLACEHOLDER_KEY.secretAccessKey);
                const secrets = script.secrets(custody, PLACEHOLDER_KEY, placeholders);
                const variables = Object.entries(secrets).map(
                    ([name, value]) => `${name}=${value}\n`,
                );
                await environment.files.writeTextFile(
                    resolve(path, "..", ".dev.vars"),
                    variables.join(""),
                    { mode: 0o600 },
                );

                // connect local Hyperdrive to the universe's database, with the password it requires
                const hyperdrive = new URL(`${SERVER}/${this.database}`);
                hyperdrive.password ||= HYPERDRIVE_PASSWORD;

                // start local workerd through wrangler, the universe's on its own port, waiting until it serves or exits
                const port =
                    script.target.kind === "universe"
                        ? this.ports.worker
                        : Number(new URL(script.origin).port);
                const child = stack.use(
                    LocalProcess.start(
                        script.service,
                        {
                            command: [
                                "node",
                                resolve(ROOT, "src/local/wrangler.ts"),
                                // keep each Worker's storage in the state between runs, apart from its rebuilt bundle
                                "--persist-to",
                                join(storage, script.service),
                                "--config",
                                path,
                                // register the universe's Workers with each other alone, apart from any other universe on this computer
                                "--registry",
                                join(storage, WORKER_REGISTRY),
                                "--ip",
                                LOOPBACK,
                                "--port",
                                String(port),
                                "--inspector-port",
                                String(port + INSPECTOR_OFFSET),
                            ],
                            directory: ROOT,
                            variables: {
                                ...Root.inherited(
                                    environment.process.variables,
                                    WRANGLER_VARIABLES,
                                ),
                                CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DATABASE:
                                    hyperdrive.href,
                                WRANGLER_SEND_METRICS: "false",
                                X_LOCAL_OBSERVABILITY: "false",
                            },
                            print: (name, line) => {
                                // print every line but wrangler's access log
                                if (!line.startsWith(WRANGLER_INFO_PREFIX)) {
                                    this.print(name, line);
                                }

                                // read the universe's sign-in codes from its lines
                                if (script.target.kind === "universe") {
                                    mail.push(line).catch((error: unknown) => {
                                        this.print(
                                            name,
                                            `cannot keep the printed mail: ${String(error)}`,
                                        );
                                    });
                                }
                            },
                        },
                        environment,
                    ),
                );
                const answered = await Promise.race([
                    script.waitReady(),
                    child.exited.then(() => undefined),
                ]);
                if (answered === undefined) {
                    throw new Error(`'${script.name}' exited before it served`);
                }
            },
            { level: "info" },
        );
    }

    /** Start this computer's machine on loopback against the universe, until it answers. */
    async #startMachine(signal: AbortSignal): Promise<LocalProcess> {
        // address the machine of the universe's directory
        const { environment } = this;
        const { home } = this;
        const machine = new MachineProcess(home.directory, environment);
        const startedAt = environment.clock.now();
        const waiting = environment.clock.setInterval(() => {
            const elapsed = Math.round((environment.clock.now() - startedAt) / 1000);
            this.scope.log.warn("platform.machine.starting", {
                "platform.machine.elapsed_seconds": elapsed,
            });
        }, MACHINE_WAIT_LOG_MILLISECONDS);

        // pass on the variables the checkout's program reads
        const inherited = INHERITED.flatMap((variable) => {
            const value = environment.process.variables[variable];

            return value === undefined ? [] : [[variable, value] as const];
        });
        // start it in place of a client's, waiting until it serves, exits or the universe stops
        let child: LocalProcess | undefined;
        try {
            await machine.replace(signal, undefined, async () => {
                // run the checkout's program as its machine against the universe, printing its lines
                const started = LocalProcess.start(
                    "machine",
                    {
                        command: [
                            environment.process.executable,
                            "run",
                            "--preload",
                            fileURLToPath(import.meta.resolve("@destack/package/bun/preload")),
                            "--no-env-file",
                            join(CHECKOUT, "@destack/cli/src/main.ts"),
                            ...Release.arguments("machine"),
                        ],
                        directory: join(CHECKOUT, "@destack/cli"),
                        variables: {
                            ...Object.fromEntries(inherited),
                            ...this.variables,
                            DESTACK_DIRECTORY: home.directory,
                        },
                        print: (name, line) => this.print(name, line),
                    },
                    environment,
                );
                child = started;

                // end the wait once it exits
                const exited = new AbortController();
                started.exited.then(
                    () => exited.abort(),
                    () => exited.abort(),
                );

                return exited.signal;
            });
        } catch (error) {
            await child?.[Symbol.asyncDispose]();
            throw error;
        } finally {
            environment.clock.clearInterval(waiting);
        }
        this.print("machine", `http://${LOOPBACK}:${this.ports.machine}`);

        return present(child, "the local universe's machine");
    }

    /** Serve a computer's requests and sockets once it starts, and the universe's at its origin. */
    #listen(
        computer: () => Computer | undefined,
        universe: HostListening | undefined,
    ): HostListening {
        // listen through the computer's host
        const listening = () => {
            const started = computer();

            return started === undefined
                ? undefined
                : present(started.machine.hibernation, "the machine's sockets").listen((request) =>
                      started.fetch(request),
                  );
        };

        // take each socket's events where it was accepted
        const accepted = new WeakSet<object>();
        const handler = (attachment: object) =>
            universe !== undefined && accepted.has(attachment)
                ? universe.websocket
                : present(listening(), "the started machine's listening").websocket;

        return {
            fetch: async (request) => {
                // forward a provider's redirect to the universe
                const page = this.deployment.forward(request.url);
                if (page !== undefined) {
                    return Response.redirect(page, 303);
                }

                // send a request at the universe's origin to the universe
                if (
                    universe !== undefined &&
                    this.deployment.universe.serves(request.url) !== undefined
                ) {
                    const handed = await universe.fetch(request);
                    if (!(handed instanceof Response)) {
                        accepted.add(handed.attachment);
                    }

                    return handed;
                }

                // refuse with 503 while the computer starts
                const started = listening();
                if (started === undefined) {
                    return new Response("the machine is still starting", {
                        status: 503,
                        headers: { "retry-after": "1" },
                    });
                }

                return started.fetch(request);
            },
            // pass the accepted sockets their events
            websocket: {
                open: (socket) => handler(socket.attachment).open?.(socket),
                message: (socket, message) => handler(socket.attachment).message(socket, message),
                close: (socket, code, reason) =>
                    handler(socket.attachment).close?.(socket, code, reason),
            },
        };
    }

    /** Read the root keys of a region's local managed machine. */
    static #rootKey(region: PlatformRegion): string {
        return present(MACHINE_ROOT_KEYS.get(region.code), `the root keys of ${region.code}`);
    }

    /** Run work on the server's maintenance database over one connection, closed after it. */
    async #administer(work: (pool: PostgresPool) => Promise<void>): Promise<void> {
        const pool = new PostgresPool(`${SERVER}/postgres`, this.environment, { connections: 1 });
        try {
            await work(pool);
        } finally {
            await pool.end();
        }
    }

    /** Read the universe port a local universe took on this computer, else take its block. */
    static async #port(stored: string, environment: Environment<HostCapability>): Promise<number> {
        // read the ports this computer's local universes took
        const { files } = environment;
        const path = join(
            environment.host.home,
            `${new Profile("local").directory}${UNIVERSES_SUFFIX}`,
        );
        const text = await files.readTextFile(path).catch(FileSystemError.absent);
        const universes = text === undefined ? {} : Universes.parse(JSON.parse(text));
        const recorded = universes[stored];
        if (recorded !== undefined) {
            return recorded;
        }

        // take the default port for the default universe, else the first free block
        const taken = new Set(Object.values(universes));
        let port = UNIVERSE_PORT;
        if (stored !== DEFAULT_NAME) {
            port += PORT_BLOCK;
            while (taken.has(port)) {
                port += PORT_BLOCK;
            }
        }

        // record it for later opens from any checkout
        await files.writeTextFile(path, JSON.stringify({ ...universes, [stored]: port }));

        return port;
    }

    /** Join a universe's directory and database suffix: its name, and its runtime unless Bun. */
    static #stored(name: string, runtime: LocalRuntime): string {
        return runtime === "bun" ? name : `${name}_${runtime}`;
    }
}
