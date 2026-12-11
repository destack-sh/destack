import { TelemetryScope } from "@destack/telemetry";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Directory, IssuerCredential, MachineKey, Session } from "@destack/account/client";
import { LocalBucket } from "@destack/bucket/bun";
import { S3Server } from "@destack/bucket/s3";
import { Toolchain } from "@destack/check/toolchain";
import { PostgresPool } from "@destack/db/postgres";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";
import {
    type Environment,
    type FileEvent,
    FileSystemError,
    type HostCapability,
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
import { ComputerDevice, type MachineEnrollment } from "@destack/machine/device";
import { UniverseHome } from "@destack/machine/home";
import { PrintTransport } from "@destack/mail/print";
import { Bookmark } from "@destack/object/client";
import { Health } from "@destack/object/server";
import type { HostListening } from "@destack/object/workload";
import {
    DISTRIBUTION_LAYER,
    DISTRIBUTION_MANIFEST,
    DistributionManifest,
    DistributionPlatform,
    PackageName,
} from "@destack/package";
import { BunDistribution } from "@destack/package/bun";
import { BuildLayer } from "@destack/package/manifest";
import { type Identifier, present, schema, Version } from "@destack/schema";
import type { UniverseDefinition } from "@destack/universe";
import { BunUniverse } from "@destack/universe/bun";
import { Profile, Release } from "@destack/update/release";
import {
    CHECKOUT,
    PlatformBuild,
    type PlatformBuildOptions,
    printStatus,
    readCommit,
    releaseVersion,
} from "@platform/distribution";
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
import { LocalTransport } from "@destack/mail/local";
import { LocalPublisher } from "./publisher.ts";
import { LocalProcess } from "./process.ts";
import { LocalPorts, LOCAL_DOMAIN } from "./ports.ts";

/** The local PostgreSQL server, the test server of `just postgres up`. */
export const SERVER = "postgres://postgres@127.0.0.1:55432";

/** The person a local universe declares as its organization's owner, as they sign up. */
export const OPERATOR = {
    email: "operator@destack.test",
    handle: "florian",
    name: "Florian",
    region: "eu",
} as const;

/** The root keys of the local universe, which only this computer uses. */
const UNIVERSE_ROOT_KEY =
    '{"active":1,"keys":{"1":"DHDaqs60kZjIDOmpchcC6lggMf8L+sHPgayD5fqCuN0="}}';

/** The root keys of the local managed machines, which only this computer uses, by region code. */
const MACHINE_ROOT_KEYS: ReadonlyMap<string, string> = new Map([
    ["eu", '{"active":1,"keys":{"1":"TO1o+AlghKysP7TyW2QfPhOJOOBa/NRh7/a02fsCgQs="}}'],
    ["us", '{"active":1,"keys":{"1":"w20+AFE9NraWIlc9hkKZfGfhO062wFMYkoG5HJo8K2o="}}'],
]);

/** The usage of a local universe's flags. */
export const USAGE =
    "use local <universe|reset|publish|seed|desktop> [--runtime <bun|workerd>] [--universe <name>], a name of a-z, 0-9 and _";

/** The default local universe's universe port, which its other ports follow. */
const UNIVERSE_PORT = 4100;

/** The local universe without `--universe`: database destack_local, target/local. */
const DEFAULT_NAME = "local";

/** A local universe's name, a PostgreSQL identifier's tail and a directory name. */
const NAME = /^[a-z][a-z0-9_]*$/u;

/** The ports between two local universes' universe ports: their five ports, rounded up. */
const PORT_BLOCK = 10;

/** The suffix of the file beside the local profile's directory with each universe's port. */
const UNIVERSES_SUFFIX = "-universes.json";

/** The file with a served universe's variables for `just local cli`. */
const VARIABLES_FILE = "variables.env";

/** Each local universe's universe port by its stored name, which its other services follow. */
const Universes = schema.record(schema.string(), schema.number().int().positive());

/** The runtimes of a local universe's managed machines: Bun, or workerd as production. */
const LOCAL_RUNTIMES = ["bun", "workerd"] as const;

/** Where a local universe's managed machines run. */
export type LocalRuntime = (typeof LOCAL_RUNTIMES)[number];

/** The apps a fresh universe publishes from their checkouts in the main universe's directory. */
const APPS = ["@destack/home", "@destack/tasks", "@destack/pages"] as const;

/** The apps a fresh universe installs in the operator's space, one trusted and one isolated. */
const INSTALLED = [
    { app: "@destack/tasks", trust: "--trusted" },
    { app: "@destack/pages", trust: "--untrusted" },
] as const;

/** The invitations the cli's `invited --json` lists, as the operator's login reads them. */
const Invited = schema.array(
    schema.looseObject({
        /** The invitation's identifier. */
        id: schema.string(),
        /** The relationship it offers: the relation or role on an object. */
        relationship: schema.looseObject({
            /** The relation it grants, absent for a role. */
            relation: schema.string().exactOptional(),
            /** The object it shares. */
            object: schema.looseObject({ type: schema.string() }),
        }),
    }),
);

/** The installations the cli's `installations --json` lists, by name. */
const Installations = schema.array(
    schema.looseObject({
        /** The installation's name in its space. */
        name: schema.string(),
    }),
);

/** The directory of a local universe's run under workerd: its files and storage. */
const WORKERD_DIRECTORY = "workerd";

/** The directories of a local universe's state, which a reset removes. */
const STATE_DIRECTORIES = ["universe", "machines", WORKERD_DIRECTORY, "distribution"] as const;

/** How long the local universe's machine may take to answer after it starts, in milliseconds. */
const MACHINE_START_MILLISECONDS = 30_000;

/** How long to wait between asks whether the local universe's machine answers, in milliseconds. */
const MACHINE_POLL_MILLISECONDS = 100;

/** The machine's liveness probe, which answers once it runs. */
const LIVENESS = "/livez";

/** The machine's convergence probe, which answers once each space serves every revision. */
const CONVERGENCE = "/convergez";

/** How long the universe's machines may take to converge. */
const READY_MILLISECONDS = 60_000;

/** How long a started managed machine may take to replicate its enabled status, in milliseconds. */
const MACHINE_SERVE_MILLISECONDS = 5_000;

/** The variables of this process the local universe's machine runs with. */
const INHERITED = [
    "HOME",
    "PATH",
    "TMPDIR",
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

/** The password local Hyperdrive requires, which the trusting local server ignores. */
const HYPERDRIVE_PASSWORD = "local";

/** The prefix of wrangler's own information lines, such as its access log. */
const WRANGLER_INFO_PREFIX = "[wrangler:info]";

/** The region a run under workerd's files bucket signs for. */
const PLACEHOLDER_REGION = "local";

/** The access key a local run binds in place of a provisioned one. */
const PLACEHOLDER_KEY = { accessKeyId: "local", secretAccessKey: "local" };

/** What a local run's roots provision for a Worker, whose local custody envelopes nothing. */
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
    readonly home: UniverseHome;
    /** The platform deployed at the universe's loopback ports. */
    readonly deployment: Deployment;
    /** The host the universe and the machines run on. */
    readonly environment: Environment<HostCapability>;
    /** The universe's telemetry, whose records print as status lines. */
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
                ? new UniverseHome(profile, origin, user)
                : new UniverseHome(profile, origin, user, resolve(directory, "device"));

        // deploy the platform at the universe's ports
        this.deployment = Deployment.local(ports, environment);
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

    /** Run a cli command from its sources on the universe's device, answering its output. */
    async cli(command: readonly string[]): Promise<string> {
        // run it as the device's signed-in person
        const { process } = this.environment;
        const ran = await process.run([process.executable, "run", "src/main.ts", ...command], {
            workingDirectory: join(CHECKOUT, "@destack/cli"),
            variables: { ...process.variables, ...this.variables },
        });

        // refuse a failed run with its error output
        const decoder = new TextDecoder();
        if (ran.code !== 0) {
            throw new Error(
                `cli '${command.join(" ")}' failed: '${decoder.decode(ran.stderr).trim()}'`,
            );
        }

        return decoder.decode(ran.stdout);
    }

    /** Print a status line under the name of the process it concerns. */
    print(name: string, line: string): void {
        printStatus(name, line, this.environment);
    }

    /** Serve the universe and its machines until aborted, yielding each time all of them serve. */
    async *serve(signal: AbortSignal): AsyncGenerator<void, void, undefined> {
        // create the database once, and record the universe's cli variables
        const { deployment, environment } = this;
        await this.#administer((pool) => pool.create(this.database, environment));
        await this.record();

        // read the fixed keys
        const custody = await this.custody();
        await using stack = new AsyncDisposableStack();

        // issue the local release client's assertions, as the release workflow's issuer does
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

        // write this checkout's development distribution unless a publish wrote one, as only setup's publish ships a release
        const manifest = join(this.distribution, DISTRIBUTION_MANIFEST);
        if (!(await environment.files.exists(manifest))) {
            // build source after a given release
            const given = releaseVersion(environment);
            const version = Version.isRelease(given)
                ? Version.source(given, environment.clock.now())
                : given;
            await using build = await PlatformBuild.build(
                CHECKOUT,
                environment,
                this.#options(version),
            );
            await this.#linkDistribution(build);
        }

        // watch the distribution before starting, so a publish while it starts rolls it too
        const watched = await environment.files.watch(this.distribution, { signal });
        const changes = watched[Symbol.asyncIterator]();
        let shipped = await this.#manifest();

        // serve the universe until a signal, rolling it onto each distribution a publish writes
        while (!signal.aborted) {
            // start the universe on the distribution
            await using started = await this.#start(definition, custody, mail);

            // set a fresh universe up, then wait until every machine converges
            await this.#setUp(signal);
            await this.#wait(CONVERGENCE, [...this.#regions(), this.#computer()], signal);
            if (signal.aborted) {
                break;
            }
            yield;

            // wait for a manifest that ships other releases, which rolls the universe, until the watch ends
            const next = await this.#nextManifest(changes, shipped);
            if (next === undefined) {
                break;
            }
            shipped = next;
            this.scope.log.info("platform.distribution.rolled", { "file.path": this.distribution });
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
    ): Promise<AsyncDisposableStack> {
        // start the universe and its machines in full, even when a signal comes, so the stack stops them
        await using stack = new AsyncDisposableStack();
        stack.use(
            this.runtime === "bun"
                ? await this.#startBun(definition, custody, mail)
                : await this.#startWorkerd(definition, custody, mail),
        );

        // start this computer's machine against the universe
        stack.use(await this.#startMachine());

        return stack.move();
    }

    /** Set up a universe in steps, each resumed after the roll a step before it ships. */
    async #setUp(signal: AbortSignal): Promise<void> {
        // wait until a signed-in universe's machines converge, else until the regions' machines answer
        const isSignedIn = await this.#isSignedIn();
        if (isSignedIn) {
            await this.#wait(CONVERGENCE, [...this.#regions(), this.#computer()], signal);
        } else {
            await this.#wait(LIVENESS, this.#regions(), signal);
        }

        // keep a universe whose apps are installed, else sign the operator in once
        if (isSignedIn && (await this.#isInstalled())) {
            return;
        }
        if (!isSignedIn) {
            await this.#login();
        }

        // ship only what the forges hold: publish the release and roll onto it
        if (!Version.isRelease(await this.#version())) {
            await this.#ship();
        }
        // seed the platform's home, then publish each app from its checkout and install them
        else {
            await this.#install();
        }
    }

    /** Install the forges, then publish the checkout's releases to them and ship those. */
    async #ship(): Promise<void> {
        // open the universe's device, signed in as the operator
        const { home } = this;
        await using device = await ComputerDevice.open({
            home: home.directory,
            environment: this.environment,
            universe: home.universe,
        });

        // install the forges, then publish to them, which writes the distribution the universe rolls onto
        await this.deployment.forge(device);
        if (!(await this.publish())) {
            throw new Error(
                "the forges hold the checkout's releases, which the universe does not ship",
            );
        }
    }

    /** Seed the platform's home, publish each app from its checkout, then install them. */
    async #install(): Promise<void> {
        // seed what the releases grant, as the operator
        await this.#seed();

        // publish each app from its checkout in the main universe's directory
        const release = new Profile("release");
        const main = new UniverseHome(release, release.universe, this.environment.host.home);
        for (const app of APPS) {
            await this.cli(["publish", main.checkout(`/${app}.git`), "--yes"]);
            this.print("setup", `published ${app}`);
        }

        // install the apps in the operator's space, so both trust paths run
        for (const { app, trust } of INSTALLED) {
            await this.cli(["install", app, trust]);
            this.print("setup", `installed ${app} ${trust}`);
        }
    }

    /** Seed what the releases grant on the platform's home, as the operator. */
    async #seed(): Promise<void> {
        // open the universe's device, signed in as the operator
        const { home } = this;
        await using device = await ComputerDevice.open({
            home: home.directory,
            environment: this.environment,
            universe: home.universe,
        });
        await this.deployment.seed(device);
    }

    /** Report whether the signed-in operator's space installs every app of a fresh universe. */
    async #isInstalled(): Promise<boolean> {
        // list the installations of the operator's space by name
        const listed = Installations.parse(JSON.parse(await this.cli(["installations", "--json"])));
        const names = new Set(listed.map((each) => each.name));

        return INSTALLED.every(({ app }) => names.has(PackageName.split(app).local));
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
        // run the cli's login as the operator
        const { process, clock, files } = this.environment;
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
        const child = process.spawn([process.executable, "run", "src/main.ts", ...login], {
            workingDirectory: join(CHECKOUT, "@destack/cli"),
            variables: { ...process.variables, ...this.variables },
            stdin: "pipe",
            stdout: "inherit",
            stderr: "inherit",
        });

        // answer the code the universe mails, refusing a failed login
        const code = await mail.code(email, before, clock);
        const writer = child.stdin.getWriter();
        await writer.write(new TextEncoder().encode(`${code}\n`));
        await writer.close();
        const exited = await child.exited;
        if (exited !== 0) {
            throw new Error(`login of '${email}' failed with code '${exited}'`);
        }

        // accept the universe's invitation to own the platform's organization, as the operator's email offers it
        const invited = Invited.parse(JSON.parse(await this.cli(["invited", "--json"])));
        const owning = invited.filter(
            (each) =>
                each.relationship.object.type === "organization" &&
                each.relationship.relation === "owner",
        );
        for (const invitation of owning) {
            await this.cli(["accept", invitation.id]);
        }
    }

    /** List the origins of the regions' managed machines. */
    #regions(): string[] {
        return REGIONS.map((region) => this.deployment.machineOrigin(region));
    }

    /** Read the origin of this computer's machine. */
    #computer(): string {
        return `http://${LOOPBACK}:${this.ports.machine}`;
    }

    /** Wait until each machine answers a probe, printing why one does not by the deadline. */
    async #wait(probe: string, origins: readonly string[], signal: AbortSignal): Promise<void> {
        // probe each machine until it answers or the deadline passes
        const { clock, network } = this.environment;
        const deadline = clock.now() + READY_MILLISECONDS;
        for (const origin of origins) {
            // print why a machine does not answer, and serve anyway
            const send = () => network.fetch(new Request(`${origin}${probe}`, { signal }));
            const { status, reason } = await Health.poll(send, clock, deadline, signal);
            if (status !== "up") {
                this.print("waiting", `${origin} does not answer ${probe}: ${status}: ${reason}`);
            }
        }
    }

    /** Wait for a manifest other than the one shipped, absent once the watch ends. */
    async #nextManifest(
        changes: AsyncIterator<FileEvent>,
        shipped: string,
    ): Promise<string | undefined> {
        // read the manifest on each change of it until it differs, stepping by hand so the watch stays open
        for (
            let change = await changes.next();
            change.done !== true;
            change = await changes.next()
        ) {
            const manifest =
                change.value.path === DISTRIBUTION_MANIFEST ? await this.#manifest() : shipped;
            if (manifest !== shipped) {
                return manifest;
            }
        }

        return undefined;
    }

    /** Build a release version for release, else source in development for the machines. */
    #options(version: string): PlatformBuildOptions {
        // build a release for release
        if (Version.isRelease(version)) {
            return { version, mode: "release" };
        }

        // build in development for the platform its managed machines run on
        const platform =
            this.runtime === "workerd" ? "workerd" : DistributionPlatform.of(this.environment.host);

        return { version, mode: "development", platform };
    }

    /** Read the version of the distribution's releases, which all share it. */
    async #version(): Promise<string> {
        const { releases } = await BunDistribution.read(this.distribution, this.environment.files);

        return present(releases[0], "the distribution's first release").package.version;
    }

    /** Read the distribution's manifest as written. */
    #manifest(): Promise<string> {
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

    /** Publish and ship the checkout's changed releases, answering whether any changed. */
    async publish(): Promise<boolean> {
        // sign in as the local release client, whose issuer the serving universe answers
        const { deployment, environment } = this;
        const publisher = await this.#publisher();
        const send = (request: Request) => environment.network.fetch(request);
        const session = new Session(
            new IssuerCredential(publisher.signer, deployment.universe.issuer, send, environment),
            { universe: deployment.universe.origin, send, bookmark: new Bookmark(), environment },
        );

        // build the checkout's releases for release at the version the forge releases next, as a deploy's prepare reads it
        const released = await PlatformBuild.releases(CHECKOUT, environment);
        const version = await PlatformBuild.next(
            session,
            deployment.universe.origin,
            environment,
            released,
        );
        await using build = await PlatformBuild.build(CHECKOUT, environment, {
            version,
            mode: "release",
        });

        // publish the changed ones at the checkout's commit, then ship only a build the forges hold
        const isReleased = await build.publish(session, deployment.universe.origin, {
            commit: await readCommit(CHECKOUT, environment),
        });
        if (isReleased) {
            await this.#linkDistribution(build);
        }

        return isReleased;
    }

    /** Open the local release client's issuer at its loopback port. */
    #publisher(): Promise<LocalPublisher> {
        return LocalPublisher.open(`http://${LOOPBACK}:${this.ports.publisher}`, this.environment);
    }

    /** Drop the universe's database, universe and managed machines, and erase its machine. */
    async reset(): Promise<void> {
        // refuse while the universe runs
        const { environment } = this;
        const isRunning = await environment.network
            .fetch(new Request(this.deployment.universe.issuer))
            .then(
                () => true,
                () => false,
            );
        if (isRunning) {
            throw new Error("stop just local before resetting it");
        }

        // erase the universe's machine, refused while it runs, then the database
        await Computer.erase(
            this.home.directory,
            (service) => new BunKeychain(service, environment.files, { kind: "system" }),
            environment,
        );
        await this.#administer((pool) => pool.drop(this.database, environment));

        // remove the universe's state and the distribution it ran, leaving the content-addressed build store
        for (const state of STATE_DIRECTORIES) {
            const path = join(this.directory, state);
            await environment.files.remove(path, { recursive: true, force: true });
        }
    }

    /** Print how to open the universe in a browser and the cli. */
    printReady(): void {
        // show the runtime and the name in the commands of a universe other than the default
        const { flags } = this;
        this.print("ready", `${this.deployment.universe.origin}/ opens Destack in a browser`);
        this.print("ready", `just local cli${flags} <command> runs the cli`);
        this.print("ready", "Ctrl-C stops everything");
    }

    /** Keep the fixed local root keys in the clear with each managed machine's key they derive. */
    async custody(): Promise<Custody> {
        const { environment } = this;
        const machines = await Promise.all(
            REGIONS.map(async (region) => {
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

        // start the universe, which the platform region's machine serves at its origin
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

        // start each managed machine of the platform's account on the distribution, and wait until it serves
        const distribution = { manifest, layer };
        const owner = await new Directory(universe.database.snapshot()).account(PLATFORM.handle);
        const accountId = present(owner, "the platform's account");
        for (const region of REGIONS) {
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
        }

        return stack.move();
    }

    /** Start a region's managed machine on Bun, serving the universe when given. */
    async #startCloud(
        region: PlatformRegion,
        accountId: Identifier<"account">,
        distribution: Pick<ComputerOptions, "manifest" | "layer">,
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

        // listen first, unavailable until it starts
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
                toolchain: async () => Toolchain.workspace(),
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

    /** Start the universe and managed machines as Workers under workerd, as production does. */
    async #startWorkerd(
        definition: UniverseDefinition,
        custody: Custody,
        mail: LocalTransport,
    ): Promise<AsyncDisposableStack> {
        // build the checkout at the distribution's version, which the Workers bundle and ship
        const { deployment, environment } = this;
        await using build = await PlatformBuild.build(
            CHECKOUT,
            environment,
            this.#options(await this.#version()),
        );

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

        // configure the scripts over placeholder outputs, leaving out the tails, which only Cloudflare runs
        const releases = await build.writeAssets(join(directory, "assets"));
        const universe: UniverseOutputs = {
            account: PLACEHOLDER_IDENTIFIER,
            hyperdrive: PLACEHOLDER_IDENTIFIER,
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
        const scripts = WorkerScript.all(deployment, universe, region, releases).filter(
            ([script]) => script.target.kind !== "tail",
        );
        const supply = await WorkerScript.supply(build, definition);

        // start every script at once, the universe reached through the platform region's machine
        await Promise.all(
            scripts.map(([script, configuration]) =>
                this.#startWorker(script, configuration, supply, custody, mail, stack),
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
        // start it in a span, which records the start once the Worker answers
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

                // log at this process's level, as the servers of a universe on Bun do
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

                // connect local Hyperdrive to the universe's database and the server's maintenance one, with the password it requires
                const hyperdrive = new URL(`${SERVER}/${this.database}`);
                hyperdrive.password ||= HYPERDRIVE_PASSWORD;
                const maintenance = new URL(`${SERVER}/postgres`);
                maintenance.password ||= HYPERDRIVE_PASSWORD;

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
                                CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_MAINTENANCE:
                                    maintenance.href,
                                WRANGLER_SEND_METRICS: "false",
                            },
                            print: (name, line) => {
                                // print every line but wrangler's access log, which spans record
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
    async #startMachine(): Promise<LocalProcess> {
        // stop a machine a client started on the universe's directory, which outlives a universe that stopped hard
        const { environment } = this;
        const { home } = this;
        if ((await ComputerDevice.inspect(home.directory, environment)).kind === "running") {
            await new MachineProcess(home.directory, environment).stop();
        }

        // run the checkout's program as its machine against the universe, printing its lines
        const inherited = INHERITED.flatMap((variable) => {
            const value = environment.process.variables[variable];

            return value === undefined ? [] : [[variable, value] as const];
        });
        const child = LocalProcess.start(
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
                    DESTACK_PORT: String(this.ports.machine),
                },
                print: (name, line) => this.print(name, line),
            },
            environment,
        );

        // wait until it answers, refusing a machine that exits or stays silent
        const { clock } = environment;
        const deadline = clock.now() + MACHINE_START_MILLISECONDS;
        while ((await ComputerDevice.inspect(home.directory, environment)).kind !== "running") {
            const code = await Promise.race([child.exited, clock.sleep(MACHINE_POLL_MILLISECONDS)]);
            if (typeof code === "number" || clock.now() > deadline) {
                await child[Symbol.asyncDispose]();
                throw new Error("the local universe's machine did not start: read its lines above");
            }
        }
        this.print("machine", `http://${LOOPBACK}:${this.ports.machine}`);

        return child;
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

        // take each socket's events where it was accepted: the universe, else the computer
        const accepted = new WeakSet<object>();
        const handler = (attachment: object) =>
            universe !== undefined && accepted.has(attachment)
                ? universe.websocket
                : present(listening(), "the started machine's listening").websocket;

        return {
            fetch: async (request) => {
                // hand a request at the universe's origin to the universe, as its binding does on Workers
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

        // take the default port for the default universe, else the first block no other holds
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
