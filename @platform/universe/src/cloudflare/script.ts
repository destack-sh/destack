import type { ProviderClients } from "@destack/account/better-auth";
import { WORKERD_COMPATIBILITY_DATE, WORKERD_COMPATIBILITY_FLAGS } from "@destack/package/runtime";
import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Plugin, rolldown } from "rolldown";
import { LOOPBACK_DOMAIN, UniverseOrigin } from "@destack/account/address";
import type { Custody } from "../deployment/custody.ts";
import {
    Root,
    ROOT,
    type RegionOutputs,
    type AccessKey,
    type UniverseOutputs,
    WRANGLER_VARIABLES,
} from "../deployment/root.ts";
import type { Deployment } from "../deployment/deployment.ts";
import type { PlatformBuild } from "@platform/distribution";
import type { UniverseDefinition } from "@destack/universe";
import { DISTRIBUTION_MODULE, IMPORTS_MODULE } from "@destack/package";
import { MACHINE_IMPORTS } from "@destack/machine";
import { ImportMap, RELATIVE_SPECIFIER } from "@destack/package/manifest";
import { PLATFORM, type PlatformRegion, REGIONS } from "../platform/index.ts";
import { CloudflareCredentials } from "./credential.ts";
import type { CloudflareApi } from "./api.ts";
import { present, schema } from "@destack/schema";
import { FileSystemError, HostAddress, HttpTransport, Telemetry } from "@destack/environment";

/** The name of the universe's database on its server. */
export const UNIVERSE_DATABASE = "destack";

/** The pause before asking again when nothing listens at a Worker's origin yet: 0.2 s. */
const CONNECT_RETRY_MILLISECONDS = 200;

/** The status of a Worker that cannot serve yet, such as one whose bound Worker has not started. */
const UNAVAILABLE_STATUS = 503;

/** The status workers.dev answers for a script it does not route yet. */
const UNROUTED_STATUS = 404;

/** How long a Worker may take to answer: four times the slowest local start measured, 15 s. */
const ANSWER_MILLISECONDS = 60_000;

/** The file beside a bundled script with the digests of every input it was bundled from. */
const INPUTS_FILE = "inputs.json";

/** The manifests the module transformer reads of each bundled module's package. */
const MANIFESTS = ["package.json", "destack.json"];

/** The digests of a bundle's inputs: its supplied modules, and each file by path. */
const BundleInputs = schema.object({
    supplied: schema.string(),
    files: schema.record(schema.string(), schema.string()),
});
/** The digests of a bundle's inputs. */
type BundleInputs = schema.Infer<typeof BundleInputs>;

/** The runtime's own modules, which a bundle leaves as imports. */
const EXTERNAL = [/^cloudflare:/u, /^node:/u, /^bun(?::|$)/u, ...builtinModules];

/** The universe's object, near its database in eu-central. */
const UNIVERSE_LOCATION = "weur";

/** The class of the universe's one object. */
const UNIVERSE_CLASS = "DurableObjectUniverse";

/** The universe Worker's Durable Object migrations, which each deploy applies up to the last. */
const UNIVERSE_MIGRATIONS = [{ tag: "v1", new_sqlite_classes: [UNIVERSE_CLASS] }];

/** The binding of the releases a Worker ships as its static assets. */
const RELEASES_BINDING = "RELEASES";

/** The classes of a managed machine's objects. */
const MACHINE_CLASSES = {
    partition: "PartitionObject",
    database: "DurableObjectDatabase",
    graph: "GraphIndexObject",
} as const;

/** The machine Workers' Durable Object migrations, which each deploy applies up to the last. */
const MACHINE_MIGRATIONS = [{ tag: "v1", new_sqlite_classes: Object.values(MACHINE_CLASSES) }];

/** The release, export and Durable Object classes each kind of script runs. */
const SCRIPT_ENTRIES = {
    database: { name: "@destack/universe", subpath: "./cloudflare/database", classes: [] },
    universe: {
        name: "@destack/universe",
        subpath: "./cloudflare/worker",
        classes: [UNIVERSE_CLASS],
    },
    machine: {
        name: "@destack/machine",
        subpath: "./cloudflare/worker",
        classes: Object.values(MACHINE_CLASSES),
    },
    tail: { name: "@destack/machine", subpath: "./cloudflare/tail", classes: [] },
} as const;

/** A Worker's wrangler configuration, as `wrangler.json` takes it. */
export type WranglerConfiguration = Readonly<Record<string, unknown>>;

/** A module a deploy supplies to a bundle. */
export type SuppliedModule =
    | {
          /** A script's entry, exporting its handler and its Durable Object classes. */
          readonly kind: "entry";
          /** The specifier of the built module. */
          readonly specifier: string;
          /** The Durable Object classes. */
          readonly classes: readonly string[];
      }
    | {
          /** A module of generated code. */
          readonly kind: "source";
          /** The module's code. */
          readonly code: string;
      }
    | {
          /** A table of lazy imports. */
          readonly kind: "imports";
          /** The specifiers of the imported modules. */
          readonly specifiers: readonly string[];
      };

/** What a deploy supplies to its scripts' bundles. */
export interface Supply {
    /** The supplied modules, by specifier. */
    readonly modules: Readonly<Record<string, SuppliedModule>>;
    /** The import map of the releases' modules. */
    readonly map: ImportMap;
}

/** The module the universe's bundle reads its declaration from, supplied by its deploy. */
export const UNIVERSE_MODULE = "destack:universe";

/** What a Worker script deploys: the universe or its database, or a region's machine or tail. */
export type ScriptTarget =
    | {
          /** The universe's Worker. */
          readonly kind: "universe";
      }
    | {
          /** The Worker a deploy runs once to create the universe's database. */
          readonly kind: "database";
      }
    | {
          /** A managed machine's Worker, or the Tail Worker metering its traces. */
          readonly kind: "machine" | "tail";
          /** The region the machine serves. */
          readonly region: PlatformRegion;
      };

/** One of the Worker scripts a universe deploys. */
export class WorkerScript {
    /** The universe the script deploys to. */
    readonly deployment: Deployment;
    /** What the script deploys. */
    readonly target: ScriptTarget;

    /** Describe the script deploying a target to a universe. */
    constructor(deployment: Deployment, target: ScriptTarget) {
        this.deployment = deployment;
        this.target = target;
    }

    /** List a universe's scripts in deploy order: the universe, then each machine and tail. */
    static all(deployment: Deployment): WorkerScript[] {
        return [
            new WorkerScript(deployment, { kind: "universe" }),
            ...REGIONS.flatMap((region) => [
                new WorkerScript(deployment, { kind: "machine", region }),
                new WorkerScript(deployment, { kind: "tail", region }),
            ]),
        ];
    }

    /** Configure the universe, a machine binding its region, or a tail binding its objects. */
    configure(
        universe: UniverseOutputs,
        hyperdrive: string,
        region: (region: PlatformRegion) => RegionOutputs,
        releases: string,
    ): WranglerConfiguration {
        const { target } = this;
        if (target.kind === "universe") {
            return this.universe(universe, hyperdrive, releases);
        } else if (target.kind === "machine") {
            return this.machine(region(target.region), target.region, releases);
        } else if (target.kind === "tail") {
            return this.tail(target.region);
        } else {
            return this.database(universe, UNIVERSE_DATABASE);
        }
    }

    /** Supply the bundles' modules. */
    static async supply(build: PlatformBuild, definition: UniverseDefinition): Promise<Supply> {
        // map the releases' workerd modules
        const map = await build.imports("workerd");

        // supply each script's entry from its release
        const entries = Object.entries(SCRIPT_ENTRIES).map(([kind, { name, subpath, classes }]) => {
            const specifier = WorkerScript.#specifier(name, subpath);
            present(map.imports[specifier], `${name} at ${subpath}`);

            return [`destack:entry/${kind}`, { kind: "entry", specifier, classes }] as const;
        });

        // import each release's machine exports on demand
        const imported = [...build.releases.keys()].flatMap((name) =>
            MACHINE_IMPORTS.map((subpath) => WorkerScript.#specifier(name, subpath)).filter(
                (specifier) => map.imports[specifier] !== undefined,
            ),
        );

        // supply the generated modules
        const packages = Object.entries(await build.packages()).map(
            ([specifier, code]) => [specifier, { kind: "source", code }] as const,
        );
        const modules = {
            ...Object.fromEntries(entries),
            ...Object.fromEntries(packages),
            [DISTRIBUTION_MODULE]: {
                kind: "source",
                code: `export default ${JSON.stringify(build.distribution("workerd"))};`,
            },
            [UNIVERSE_MODULE]: {
                kind: "source",
                code: `export default ${JSON.stringify(definition)};`,
            },
            [IMPORTS_MODULE]: { kind: "imports", specifiers: imported },
        } as const;

        return { modules, map };
    }

    /** The service a universe prints the script's lines under: its kind, or a machine's name. */
    get service(): string {
        // name the universe, its database Worker, a region's machine, or the Tail Worker beside it
        const { target } = this;
        if (target.kind === "universe" || target.kind === "database") {
            return target.kind;
        } else if (target.kind === "machine") {
            return target.region.machine.name;
        } else {
            return `${target.region.machine.name}-tail`;
        }
    }

    /** The script's name. */
    get name(): string {
        const target = this.target;

        return target.kind === "universe" || target.kind === "database"
            ? `destack-${this.deployment.name}-${target.kind}`
            : `destack-${this.deployment.name}-${target.kind}-${target.region.code}`;
    }

    /** The specifier of the script's entry module. */
    get entry(): string {
        return `destack:entry/${this.target.kind}`;
    }

    /** Join a package's name and an export's subpath into a specifier. */
    static #specifier(name: string, subpath: string): string {
        return `${name}${subpath.slice(1)}`;
    }

    /** Write the script's secrets by binding: its sealed keys, its AWS access key and providers. */
    secrets(
        custody: Custody,
        access: AccessKey,
        providers: ProviderClients,
    ): Readonly<Record<string, string>> {
        // keep no keys in a tail or the database Worker
        const target = this.target;
        if (target.kind === "tail" || target.kind === "database") {
            return {};
        }

        // bind the sealed keys, a managed machine's own key among them
        const keys =
            target.kind === "universe"
                ? custody.record.universe
                : custody.machine(target.region.machine.id);
        const machineKey =
            target.kind === "universe"
                ? {}
                : { DESTACK_MACHINE_KEY: custody.machine(target.region.machine.id).key };
        const sealed = {
            DESTACK_ENVELOPE: JSON.stringify(keys.envelope),
            DESTACK_ROOT_KEY: keys.rootKey,
            ...machineKey,
        };

        // sign people in through the providers at the universe
        const signIn =
            target.kind === "universe" ? { DESTACK_PROVIDERS: JSON.stringify(providers) } : {};

        // bind the Worker's AWS access key
        return {
            ...sealed,
            ...signIn,
            AWS_ACCESS_KEY_ID: access.accessKeyId,
            AWS_SECRET_ACCESS_KEY: access.secretAccessKey,
        };
    }

    /** The origin the script answers at, refused for a tail and the database Worker. */
    get origin(): string {
        const target = this.target;
        if (target.kind === "tail" || target.kind === "database") {
            throw new Error(`'${this.name}' answers at no origin`);
        }

        return target.kind === "universe"
            ? this.deployment.universe.origin
            : this.deployment.machineOrigin(target.region);
    }

    /** Write the universe's configuration over its outputs, Hyperdrive and releases layer. */
    universe(
        outputs: UniverseOutputs,
        hyperdrive: string,
        releases: string,
    ): WranglerConfiguration {
        return {
            ...this.#shared(),
            assets: WorkerScript.#releases(releases),
            durable_objects: { bindings: [{ name: "INSTANCE", class_name: UNIVERSE_CLASS }] },
            migrations: UNIVERSE_MIGRATIONS,
            hyperdrive: [{ binding: "DATABASE", id: hyperdrive }],
            vars: {
                DESTACK_LOG_FORMAT: this.deployment.logFormat,
                DESTACK_UNIVERSE: JSON.stringify(this.deployment.universe),
                DESTACK_LOCATION: UNIVERSE_LOCATION,
                DESTACK_BUCKET: JSON.stringify(outputs.files),
                DESTACK_MAIL: JSON.stringify(this.deployment.mail),
            },
        };
    }

    /** Write the database Worker's configuration, answering on workers.dev for the deploy alone. */
    database(outputs: UniverseOutputs, name: string): WranglerConfiguration {
        return {
            ...this.#shared(),
            workers_dev: true,
            hyperdrive: [{ binding: "MAINTENANCE", id: outputs.maintenance }],
            vars: { DESTACK_DATABASE: name },
        };
    }

    /** Write a managed machine's configuration over its region's outputs and shipped releases. */
    machine(
        outputs: RegionOutputs,
        region: PlatformRegion,
        releases: string,
    ): WranglerConfiguration {
        // keep the objects, the files and the builds in the region's jurisdiction
        const kept = this.deployment.jurisdiction(region);
        const jurisdiction = kept === "none" ? {} : { jurisdiction: kept };
        const universe = new WorkerScript(this.deployment, { kind: "universe" });
        const tail = new WorkerScript(this.deployment, { kind: "tail", region });

        // reach every managed machine and its relay through a service binding, never their public hosts
        const peers = REGIONS.map((peer) => ({
            binding: `MACHINE_${peer.code.toUpperCase()}`,
            script: new WorkerScript(this.deployment, { kind: "machine", region: peer }),
            hosts: [
                new URL(this.deployment.machineOrigin(peer)).host,
                new URL(this.deployment.relayOrigin(peer)).host,
            ],
        }));

        return {
            ...this.#shared(),
            assets: WorkerScript.#releases(releases),
            durable_objects: {
                bindings: [
                    { name: "PARTITION", class_name: MACHINE_CLASSES.partition },
                    { name: "GRAPH", class_name: MACHINE_CLASSES.graph },
                ],
            },
            tail_consumers: [{ service: tail.name }],
            migrations: MACHINE_MIGRATIONS,
            worker_loaders: [{ binding: "LOADER" }],
            r2_buckets: [{ binding: "BUCKET", bucket_name: outputs.bucket, ...jurisdiction }],
            artifacts: [
                {
                    binding: "ARTIFACTS",
                    namespace: `destack-${this.deployment.name}-repositories-${region.code}`,
                },
            ],
            services: [
                { binding: "UNIVERSE", service: universe.name },
                ...peers.map(({ binding, script }) => ({ binding, service: script.name })),
            ],
            routes: this.#routes(outputs, region),
            vars: {
                DESTACK_LOG_FORMAT: this.deployment.logFormat,
                DESTACK_UNIVERSE: JSON.stringify(this.deployment.universe),
                DESTACK_JURISDICTION: kept,
                DESTACK_BUCKET: outputs.bucket,
                DESTACK_MAIL: JSON.stringify(this.deployment.mail),
                DESTACK_MACHINE_ID: region.machine.id,
                DESTACK_ORIGIN: this.deployment.machineOrigin(region),
                DESTACK_SPACE_DOMAIN: this.#spaceDomain(region),
                DESTACK_PUBLISHERS: JSON.stringify([PLATFORM.handle, ...PLATFORM.publishers]),
                DESTACK_PEERS: JSON.stringify(
                    Object.fromEntries(
                        peers.flatMap(({ binding, hosts }) => hosts.map((host) => [host, binding])),
                    ),
                ),
            },
        };
    }

    /** Read the domain a machine's installation origins answer below: loopback's on loopback. */
    #spaceDomain(region: PlatformRegion): string {
        const { hostname } = new URL(this.deployment.machineOrigin(region));

        return hostname === LOOPBACK_DOMAIN || HostAddress.isLoopback(hostname)
            ? LOOPBACK_DOMAIN
            : this.deployment.universe.domains.space;
    }

    /** Route a machine's host and relay host, and at the platform region the domains. */
    #routes(outputs: RegionOutputs, region: PlatformRegion) {
        // route the machine's host and its relay's host
        const { domain, domains } = this.deployment.universe;
        const relay = new URL(this.deployment.relayOrigin(region)).host;
        const own = [outputs.host, relay].map((name) => ({
            pattern: `${name}/*`,
            zone_name: domains.machine,
        }));
        if (region.code !== PLATFORM.regionId) {
            return own;
        }

        // take every other space and machine name, and the universe's, at the platform region's machine
        return [
            ...own,
            { pattern: `*.${domains.space}/*`, zone_name: domains.space },
            { pattern: `*.${domains.machine}/*`, zone_name: domains.machine },
            { pattern: `${domain}/*`, zone_name: domain },
        ];
    }

    /** Write a managed machine's Tail Worker configuration over the machine's objects. */
    tail(region: PlatformRegion): WranglerConfiguration {
        const machine = new WorkerScript(this.deployment, { kind: "machine", region });

        return {
            ...this.#shared(),
            durable_objects: {
                bindings: [
                    {
                        name: "PARTITION",
                        class_name: MACHINE_CLASSES.partition,
                        script_name: machine.name,
                    },
                ],
            },
            vars: {
                DESTACK_LOG_FORMAT: this.deployment.logFormat,
                DESTACK_JURISDICTION: this.deployment.jurisdiction(region),
            },
        };
    }

    /** Bundle the script for workerd into one module, answering the files it read. */
    async build(directory: string, supply: Supply): Promise<readonly string[]> {
        // bundle with module metadata, leaving workerd's own modules to the runtime
        const { environment } = this.deployment;
        const { files } = environment;
        await using bundle = await rolldown({
            input: this.entry,
            platform: "browser",
            // prefer ESM module entries (e.g. @opentelemetry/semantic-conventions) for tree-shaking
            resolve: { conditionNames: ["workerd", "worker", "browser", "module"] },
            // define the production mode as wrangler's bundler does
            transform: { define: { "process.env.NODE_ENV": JSON.stringify("production") } },
            // leave the runtime's modules as imports
            external: EXTERNAL,
            // refuse an unresolved import
            onLog: (level, log, handle) => {
                if (log.code === "UNRESOLVED_IMPORT") {
                    throw new Error(`'${this.name}' cannot bundle: ${log.message}`);
                }
                handle(level, log);
            },
            plugins: [supplyPlugin(supply)],
        });
        const { output } = await bundle.generate({
            format: "esm",
            // escape non-ASCII characters, so V8 stores the source at one byte a character
            charset: "ascii",
            // minify, keeping class and function names for stack traces and heap snapshots
            minify: { compress: true, mangle: { keepNames: true }, codegen: true },
            codeSplitting: false,
        });

        // require one module, refusing assets or chunks a single script cannot carry
        const [chunk, ...others] = output;
        if (chunk?.type !== "chunk" || others.length > 0) {
            throw new Error(
                `'${this.name}' bundles into ${output.length} outputs instead of one module`,
            );
        }

        // refuse a bundle still importing a Bun module, which workerd lacks
        const imported = /\bfrom\s*"(bun(?::[a-z]+)?)"/u.exec(chunk.code)?.[1];
        if (imported !== undefined) {
            throw new Error(`'${this.name}' imports '${imported}', which workerd lacks`);
        }

        // escape the characters the bundler leaves in tagged templates: one alone doubles the source
        const code = chunk.code.replaceAll(/[^\0-\x7f]/gu, (character) =>
            character
                .split("")
                .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
                .join(""),
        );

        // write the module
        await files.mkdir(directory, { recursive: true });
        await files.writeTextFile(resolve(directory, "index.js"), code);

        // answer the bundled files, leaving out the supplied virtual modules
        return chunk.moduleIds.filter((id) => !id.startsWith("\0"));
    }

    /** Bundle the script when an input changed, write its configuration, and answer its path. */
    async write(configuration: WranglerConfiguration, supply: Supply): Promise<string> {
        // bundle the script into a fresh directory unless its last bundle read the same inputs
        const { files } = this.deployment.environment;
        const directory = resolve(ROOT, ".wrangler", this.deployment.name, this.name);
        const inputs = resolve(directory, INPUTS_FILE);
        if (!(await this.#isBundled(directory, supply))) {
            await this.deployment.scope.span(
                "platform.worker.bundle",
                { "platform.worker.name": this.service },
                async () => {
                    // bundle into a fresh directory, recording the inputs it read
                    await files.remove(directory, { recursive: true, force: true });
                    const read = await this.build(directory, supply);
                    const digests = await this.#inputs(read, supply);
                    await files.writeTextFile(inputs, JSON.stringify(digests));
                },
                { level: "info" },
            );
        }

        // write the configuration, which changes without the bundle
        const path = resolve(directory, "wrangler.json");
        await files.writeTextFile(path, `${JSON.stringify(configuration, null, 4)}\n`);

        return path;
    }

    /** Decide whether the script's last bundle read the same inputs as now. */
    async #isBundled(directory: string, supply: Supply): Promise<boolean> {
        // read the last bundle's inputs, none before a first bundle
        const { files } = this.deployment.environment;
        const text = await files
            .readTextFile(resolve(directory, INPUTS_FILE))
            .catch((error: unknown) => {
                if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                    return undefined;
                }
                throw error;
            });
        if (text === undefined) {
            return false;
        }

        // compare them with the same files' digests now
        const recorded = BundleInputs.parse(JSON.parse(text));
        const current = await this.#inputs(Object.keys(recorded.files), supply);

        return (
            current.supplied === recorded.supplied &&
            Object.entries(recorded.files).every(([path, digest]) => current.files[path] === digest)
        );
    }

    /** Digest a bundle's files, their manifests, the bundler and the supplied modules. */
    async #inputs(read: readonly string[], supply: Supply): Promise<BundleInputs> {
        // add the manifests of each read file's package and the bundler's own code
        const { files, crypto } = this.deployment.environment;
        const roots = new Map<string, string | undefined>();
        const packages = new Set(
            (await Promise.all(read.map((path) => this.#root(dirname(path), roots)))).flatMap(
                (root) => root ?? [],
            ),
        );
        const paths = [
            ...new Set([
                ...read,
                ...[...packages].flatMap((root) => MANIFESTS.map((name) => resolve(root, name))),
                fileURLToPath(import.meta.url),
                fileURLToPath(import.meta.resolve("rolldown/package.json")),
            ]),
        ];

        // digest each file, a missing one as absent
        const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
            new Uint8Array(await crypto.digest("SHA-256", bytes)).toHex();
        const entries = await Promise.all(
            paths.map(async (path) => {
                const bytes = await files.readFile(path).catch((error: unknown) => {
                    if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                        return undefined;
                    }
                    throw error;
                });

                return [path, bytes === undefined ? "" : await digest(bytes)] as const;
            }),
        );
        const supplied = await digest(new TextEncoder().encode(JSON.stringify(supply)));

        return { supplied, files: Object.fromEntries(entries) };
    }

    /** Find the package directory a directory lies in, the nearest one with a package.json. */
    async #root(
        directory: string,
        roots: Map<string, string | undefined>,
    ): Promise<string | undefined> {
        // answer a directory looked up before, else look in it, then in its parent
        if (roots.has(directory)) {
            return roots.get(directory);
        }
        const parent = dirname(directory);
        const root = (await this.deployment.environment.files.exists(
            resolve(directory, "package.json"),
        ))
            ? directory
            : parent === directory
              ? undefined
              : await this.#root(parent, roots);
        roots.set(directory, root);

        return root;
    }

    /** Wait until the script answers at its origin without a server failure, in milliseconds. */
    async waitReady(): Promise<number> {
        // request the issuer's discovery document from the universe, and the origin from a managed machine
        const isUniverse = this.target.kind === "universe";
        const issuer = UniverseOrigin.issuer(this.origin);
        const url = isUniverse
            ? new URL(`${issuer}/.well-known/openid-configuration`)
            : new URL("/", this.origin);
        const { clock } = this.deployment.environment;
        const asked = clock.now();
        const response = await this.ask(url.href, { redirect: "manual" });

        // refuse a server failure, and any failure of the universe
        if (response.status >= 500 || (isUniverse && !response.ok)) {
            const body = await response.text();
            throw new Error(
                `'${this.name}' answered '${url.href}' with ${response.status}: '${body}'`,
            );
        }

        return clock.now() - asked;
    }

    /** Ask the script at an address in one span until it serves, within the deadline. */
    ask(url: string, request: RequestInit): Promise<Response> {
        const { scope } = this.deployment;

        return scope.span("platform.script.ask", { "url.full": url }, () =>
            this.#ask(url, request),
        );
    }

    /** Ask until the script answers, each attempt untraced but carrying the trace. */
    async #ask(url: string, request: RequestInit): Promise<Response> {
        // ask through the untraced network, as an attempt failing while the script starts is expected
        const { network, clock, telemetry } = this.deployment.environment;
        const source = HttpTransport.sourceOf(network);
        const headers = new Headers(request.headers);
        Telemetry.inject(headers, telemetry);

        // ask until the script answers, retrying a refused connection, a starting server and an unrouted workers.dev script
        const asked = clock.now();
        const isRouting = this.target.kind === "database";
        let reason = "nothing answered";
        while (clock.now() - asked <= ANSWER_MILLISECONDS) {
            // request the address, a refused connection meaning nothing listens yet
            const answered = await source
                .fetch(new Request(url, { ...request, headers }))
                .catch((error: unknown) => new Error(String(error)));
            if (answered instanceof Error) {
                reason = `the request failed with ${answered.message}`;
                await clock.sleep(CONNECT_RETRY_MILLISECONDS);
            }
            // wait as long as a starting server or one with an unavailable bound Worker states
            else if (answered.status === UNAVAILABLE_STATUS) {
                const stated = HttpTransport.retryAfter(answered, clock.now());
                reason = `it answered ${answered.status} with ${await answered.text()}`;
                await clock.sleep(stated ?? CONNECT_RETRY_MILLISECONDS);
            }
            // wait while workers.dev does not route a new script yet
            else if (isRouting && answered.status === UNROUTED_STATUS) {
                reason = `it answered ${answered.status} with ${await answered.text()}`;
                await clock.sleep(CONNECT_RETRY_MILLISECONDS);
            }
            // take any other answer
            else {
                return answered;
            }
        }

        // refuse a script that did not answer in time
        throw new Error(
            `'${this.name}' did not answer '${url}' within '${ANSWER_MILLISECONDS}' ms: '${reason}'`,
        );
    }

    /** Deploy the script with its configuration and its secrets. */
    async deploy(
        configuration: WranglerConfiguration,
        secrets: Readonly<Record<string, string>>,
        supply: Supply,
    ): Promise<void> {
        // write the configuration beside the bundle
        const path = await this.write(configuration, supply);

        // upload the secrets with the version from a private file, removed after the upload
        const { environment } = this.deployment;
        const directory = await environment.files.makeTemporaryDirectory("destack-secrets-");
        try {
            const file = resolve(directory, "secrets.json");
            await environment.files.writeTextFile(file, JSON.stringify(secrets), { mode: 0o600 });
            await Root.execute(
                resolve(ROOT, "node_modules/.bin/wrangler"),
                ["deploy", "--config", path, "--secrets-file", file],
                {
                    ...Root.inherited(environment.process.variables, WRANGLER_VARIABLES),
                    ...(await CloudflareCredentials.resolve(environment)).environment,
                    WRANGLER_SEND_METRICS: "false",
                },
                environment,
            );
        } finally {
            await environment.files.remove(directory, { recursive: true, force: true });
        }
    }

    /** Delete the script from its account. */
    async delete(api: CloudflareApi): Promise<void> {
        await api.request("DELETE", `workers/scripts/${this.name}?force=true`);
    }

    /** Ship a releases layer as static assets, which the Worker reads through their binding. */
    static #releases(directory: string): WranglerConfiguration {
        return {
            directory,
            binding: RELEASES_BINDING,
            run_worker_first: true,
        };
    }

    /** Write what every script shares: its name, bundled module, runtime and observability. */
    #shared(): WranglerConfiguration {
        return {
            name: this.name,
            main: "index.js",
            no_bundle: true,
            compatibility_date: WORKERD_COMPATIBILITY_DATE,
            compatibility_flags: WORKERD_COMPATIBILITY_FLAGS,
            workers_dev: false,
            preview_urls: false,
            observability: { enabled: true },
        };
    }
}

/** Resolve the modules a deploy supplies. */
function supplyPlugin(supply: Supply): Plugin {
    const { modules, map } = supply;

    return {
        name: "destack:supply",
        // resolve a supplied module, else a bare import through the releases' map
        resolveId: (specifier, importer) => {
            // take a supplied module
            if (Object.hasOwn(modules, specifier)) {
                return `\0${specifier}`;
            }
            // leave an entry, a relative import and a runtime module to the bundler
            else if (
                importer === undefined ||
                RELATIVE_SPECIFIER.test(specifier) ||
                EXTERNAL.some((external) =>
                    typeof external === "string"
                        ? external === specifier
                        : external.test(specifier),
                )
            ) {
                return null;
            }

            // refuse a bare import the map leaves out
            const resolved = ImportMap.resolve(map, specifier, importer);
            if (resolved === undefined) {
                throw new Error(
                    `cannot resolve '${specifier}' from '${importer}': the map leaves it out`,
                );
            }

            return resolved;
        },
        // export a supplied module
        load: (id) => {
            // take a supplied module
            const supplied = id.startsWith("\0") ? modules[id.slice(1)] : undefined;
            if (supplied === undefined) {
                return null;
            }
            // export only the handler and classes workerd runs
            else if (supplied.kind === "entry") {
                const exported = ["default", ...supplied.classes].join(", ");

                return `export { ${exported} } from ${JSON.stringify(supplied.specifier)};`;
            }
            // answer generated code
            else if (supplied.kind === "source") {
                return supplied.code;
            }

            // export a lazy import per module
            const table = supplied.specifiers.map(
                (specifier) =>
                    `${JSON.stringify(specifier)}: () => import(${JSON.stringify(specifier)})`,
            );

            return `export default { ${table.join(", ")} };`;
        },
    };
}
