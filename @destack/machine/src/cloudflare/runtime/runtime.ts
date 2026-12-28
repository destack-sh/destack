import { TelemetryScope } from "@destack/telemetry";
import type { RunImport, WorkloadTelemetry } from "@destack/object/workload";
import { abortable, Deadline, type Random, type Telemetry } from "@destack/environment";
import { Authentication } from "@destack/access";
import { Answer } from "@destack/object";
import {
    Digest,
    type DigestCrypto,
    type Identifier,
    type JsonValue,
    present,
} from "@destack/schema";
import { BuildBundle } from "@destack/build/bundle";
import type { BuildStore } from "@destack/build/store";
import { WorkloadPath } from "@destack/package";
import { Tarball, TarballEntry } from "@destack/package/archive";
import type { Deriver } from "@destack/identity";
import {
    type InstanceExit,
    InstanceSpec,
    InstanceRegistry,
    type Runtime,
    WorkloadRequest,
} from "../../runtime/runtime.ts";
import {
    type DurableObjectInstanceStart,
    type DurableObjectNamespace,
    PartitionName,
    type WorkerCode,
    type WorkerLoader,
} from "./instance.ts";
import { WORKERD_COMPATIBILITY_DATE, WORKERD_COMPATIBILITY_FLAGS } from "@destack/package/runtime";
import { BuildManifest } from "@destack/package/manifest";
import { MachineError } from "../../error/index.ts";
import { ExportRun, MAX_RESPONSE_BYTES } from "../../runtime/run.ts";

/** The origin of the requests an instance's object serves, which its stub alone routes. */
const INSTANCE_ORIGIN = "https://instance";

/** The runtime the Cloudflare machine's instances run on. */
const WORKERD_RUNTIME = "workerd";

/** The name of the module that a run's isolate starts from. */
const RUN_MODULE = "destack-run.js";

/** The most CPU time of one run: ten times the second that parsing its 64 MiB of answers takes. */
const RUN_CPU_MILLISECONDS = 10_000;

/** The most CPU time of a run beside other accounts' runs, which wait: twice that second. */
const SHARED_CPU_MILLISECONDS = 2000;

/**
 * The isolates that take turns under one name.
 *
 * A failed load stays under its name in workerd, so the runs after a failure take the next one.
 * Three isolates cost at most 0.6 cents a day, at 0.2 cents each, whatever their code does.
 */
const ISOLATE_COUNT = 3;

/** An instance this runtime started, with its facet and secret. */
interface Runner {
    /** The instance's spec. */
    readonly spec: InstanceSpec;
    /** The instance's facet in the space's object. */
    readonly object: { readonly fetch: (request: Request) => Promise<Response> };
    /** The secret the space and the instance prove each other's requests with. */
    readonly secret: string;
    /** The start its objects take: its root's, and each partition's with the partition. */
    readonly start: DurableObjectInstanceStart;
    /** The objects of the partitions below its root, by partition. */
    readonly partitions: Map<
        string,
        Promise<{ readonly fetch: (request: Request) => Promise<Response> }>
    >;
}

/** Run a space's instances on workerd, each in a facet of the space's object. */
export class WorkerdRuntime implements Runtime {
    /** The server runtime. */
    readonly name = WORKERD_RUNTIME;
    /** The partitions' objects, in the space's jurisdiction. */
    readonly #instances: DurableObjectNamespace;
    /** The facet of an installation in the space's object, beside the space. */
    readonly #facet: (installation: string) => {
        readonly fetch: (request: Request) => Promise<Response>;
    };
    /** The loader of the runs' isolates. */
    readonly #loader: WorkerLoader;
    /** The telemetry whose context has the caller's deadline. */
    readonly #telemetry: Telemetry;
    /** The space whose object serves the instances' egress and build files. */
    readonly #space: string;
    /** The space's egress, below which the instances call addresses. */
    readonly #egress: string;
    /** How each installation batches its telemetry. */
    readonly #workloadTelemetry: WorkloadTelemetry;
    /** Resolve the public URL an installation's instances serve at. */
    readonly #url: (
        scope: Identifier<"space">,
        installation: Identifier<"installation">,
    ) => Promise<string>;
    /** Read the origin of the universe the installations live in. */
    readonly #universe: () => Promise<string>;
    /** Read the identity of an instance's space, which its installation's root derives from. */
    readonly #identity: (scope: string) => Promise<Pick<Deriver, "derive">>;
    /** The randomness the instances' secrets draw from. */
    readonly #random: Random;
    /** The WebCrypto that digests the code of isolates. */
    readonly #crypto: DigestCrypto;
    /** Read the space's builds, which map a build's imports and open its dependencies. */
    readonly #host: ConstructorParameters<typeof WorkerdRuntime>[0]["host"];
    /** The number of the isolate that the next run takes, by name. */
    readonly #turns = new Map<string, number>();
    /** The instances starting and running. */
    readonly #registry: InstanceRegistry<Runner>;
    /** The runtime's spans, such as reading an instance's modules. */
    readonly #scope: TelemetryScope;

    /** Run a space's instances in its object's facets, calling out through the space's egress. */
    constructor(options: {
        /** The partitions' objects, in the space's jurisdiction. */
        readonly instances: DurableObjectNamespace;
        /** The facet of an installation in the space's object. */
        readonly facet: (installation: string) => {
            readonly fetch: (request: Request) => Promise<Response>;
        };
        /** The loader of the runs' isolates. */
        readonly loader: WorkerLoader;
        /** The space whose object serves the instances' egress and build files. */
        readonly space: string;
        /** The space's egress, below which the instances call addresses. */
        readonly egress: string;
        /** How each installation batches its telemetry. */
        readonly workloadTelemetry: WorkloadTelemetry;
        /** Resolve the public URL an installation's instances serve at. */
        readonly url: (
            scope: Identifier<"space">,
            installation: Identifier<"installation">,
        ) => Promise<string>;
        /** Read the origin of the universe the installations live in. */
        readonly universe: () => Promise<string>;
        /** Read the identity of an instance's space, which its installation's root derives from. */
        readonly identity: (scope: string) => Promise<Pick<Deriver, "derive">>;
        /** The randomness the instances' secrets draw from. */
        readonly random: Random;
        /** The WebCrypto that digests the code of isolates. */
        readonly crypto: DigestCrypto;
        /** The telemetry the runtime's instances are counted on. */
        readonly telemetry: Telemetry;
        /** Read the space's builds, which map a build's imports and open its dependencies. */
        readonly host: () => {
            /** The space's builds. */
            readonly builds: Pick<BuildStore, "root">;
            /** The machine, whose store has the bundles. */
            readonly machine: {
                /** The version of the engine. */
                readonly destack: string;
                /** The machine's builds. */
                readonly cache: { readonly store: Pick<BuildStore, "bundle"> };
            };
        };
    }) {
        // set the objects and facets, the space, its egress, the workload telemetry and the spaces' identities
        this.#instances = options.instances;
        this.#facet = options.facet;
        this.#loader = options.loader;
        this.#space = options.space;
        this.#egress = options.egress;
        this.#workloadTelemetry = options.workloadTelemetry;
        this.#url = options.url;
        this.#universe = options.universe;
        this.#identity = options.identity;
        this.#random = options.random;
        this.#crypto = options.crypto;
        this.#telemetry = options.telemetry;
        this.#host = options.host;
        this.#registry = new InstanceRegistry(WORKERD_RUNTIME, options.telemetry);
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.telemetry);
    }

    /** Start an instance in its installation's facet, replacing its previous deployment. */
    async start(spec: InstanceSpec): Promise<void> {
        return this.#registry.start(spec, (identify) => this.#start(spec, identify));
    }

    /** Report whether an instance this runtime started serves now. */
    isRunning(instanceId: Identifier<"instance">): boolean {
        return this.#registry.isRunning(instanceId);
    }

    /** Wait until a started instance's workload ends unasked. */
    exited(instanceId: Identifier<"instance">): Promise<InstanceExit> {
        return this.#registry.exited(instanceId);
    }

    /** Find the spec of the instance whose requests a secret proves. */
    identify(secret: string): InstanceSpec | undefined {
        return this.#registry.identify(secret);
    }

    /** Stop an instance after any start in progress, draining its workload in its object. */
    async stop(instanceId: Identifier<"instance">): Promise<void> {
        await this.#registry.stop(instanceId, (running) => WorkerdRuntime.#drain(running));
    }

    /** Drain a running instance's facet and each started partition's object. */
    static async #drain(running: Runner): Promise<void> {
        // read the root's object and each partition that started, skipping a failed start
        const started = await Promise.allSettled(running.partitions.values());
        const objects = [
            running.object,
            ...started.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
        ];

        // stop the root, then each started partition
        for (const object of objects) {
            await WorkerdRuntime.#requireAnswer(
                await object.fetch(
                    new Request(`${INSTANCE_ORIGIN}${WorkloadPath.stop}`, {
                        method: "POST",
                        headers: { authorization: `Bearer ${running.secret}` },
                    }),
                ),
                `stop ${running.spec.instanceId}`,
            );
        }
    }

    /** Archive a worker's modules by file name, encoding each as the archive is read. */
    async modules(secret: string): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
        // require the build a secret proves
        const identified = this.identify(secret);
        if (identified === undefined) {
            throw MachineError.of(
                "INSTANCE_SECRET_UNAUTHENTICATED",
                "authentication required: the instance secret is invalid",
            );
        }

        // read them in a span
        return this.#scope.span(
            "destack.runtime.modules",
            { "destack.build.image": identified.image },
            async () => {
                // stream the workload's chunks as a tarball
                const bundle = await this.#bundle(identified.image);
                const { entrypoint } = InstanceSpec.entry(identified);
                const key = WorkerdRuntime.#key(identified.build.manifest, entrypoint);

                return Tarball.stream(bundle.modules(key));
            },
            { level: "info" },
        );
    }

    /** Read an instance's main module. */
    async #main(spec: InstanceSpec): Promise<string> {
        const bundle = await this.#bundle(spec.image);
        const key = WorkerdRuntime.#key(spec.build.manifest, InstanceSpec.entry(spec).entrypoint);

        return `${present(bundle.exports.get(key), `export '${key}'`).chunk}.js`;
    }

    /** Read an image's worker bundle. */
    async #bundle(image: Digest): Promise<BuildBundle> {
        return await this.#host().machine.cache.store.bundle(image, WORKERD_RUNTIME);
    }

    /** Read the specifier of a root's export. */
    static #key(root: BuildManifest, subpath: string): string {
        return BuildBundle.specifier(BuildManifest.package(root).name, subpath);
    }

    /** Run an export of an image's root module once, in an isolate beside the space. */
    async run(
        image: Digest,
        path: string,
        name: string,
        input: readonly JsonValue[],
        imports: Readonly<Record<string, RunImport>>,
        account: string | null,
    ): Promise<JsonValue> {
        // find the export of the bundle
        const root = await this.#host().builds.root(image);
        const exports = Object.entries(await root.exports(WORKERD_RUNTIME));
        const [subpath] = present(
            exports.find(([, exported]) => exported.path === path),
            `export at '${path}' of '${image}'`,
        );
        const key = WorkerdRuntime.#key(root.manifest, subpath);

        return await this.runBundle(await this.#bundle(image), key, name, input, imports, account);
    }

    /** Run an export of a bundle once, with the imports it may call and no network. */
    async runBundle(
        bundle: Pick<BuildBundle, "exports" | "modules" | "stack">,
        key: string,
        name: string,
        input: readonly JsonValue[],
        imports: Readonly<Record<string, RunImport>>,
        account: string | null,
    ): Promise<JsonValue> {
        // take the isolate whose turn it is
        const isolate = await this.#isolate(bundle, account);
        const turn = this.#turns.get(isolate) ?? 0;
        const loaded = this.#loader.get(`${isolate} ${turn}`, async () => {
            // read the modules of every export, one after another
            const modules: Record<string, { readonly js: string }> = {};
            for (const each of bundle.exports.keys()) {
                for await (const entry of bundle.modules(each)) {
                    modules[entry.path] = { js: await TarballEntry.text(entry) };
                }
            }

            return WorkerdRuntime.#worker(bundle, account, modules);
        });

        // run the export with its own way to its imports, ending it at the deadline or a limit
        const run = new ExportRun(name, imports);
        const { context, clock } = this.#telemetry;
        const deadline = Deadline.request(context.active(), clock);
        try {
            using running = loaded
                .getEntrypoint()
                .run(run.encode({ key, name, input }), async (sent) => {
                    const call: unknown = JSON.parse(await WorkerdRuntime.#text(run, sent));
                    const answer = await run.open(call);

                    return answer instanceof Response ? answer : run.encode(answer);
                });
            const answering = running.catch((error: unknown) => {
                // the export returns its own errors, so the isolate itself failed
                throw MachineError.of(
                    "ISOLATE_UNAVAILABLE",
                    `isolate of '${key}' is unavailable: ended while '${name}' ran`,
                    { cause: error },
                );
            });
            const written = await deadline.race(
                abortable(answering, run.signal),
                `run of '${name}' exceeded its deadline`,
            );
            const answer = Answer.parse(JSON.parse(await WorkerdRuntime.#text(run, written)));

            // take only the message of an error, as its code could imitate an error of the machine
            if ("error" in answer) {
                throw MachineError.peer(
                    "RUNTIME",
                    500,
                    `could not run '${name}' of '${key}': ${answer.error.message}`,
                );
            }

            return answer.result;
        } catch (error) {
            // take the next isolate after a failure
            if (MachineError.is(error, "ISOLATE_UNAVAILABLE")) {
                this.#turns.set(isolate, (turn + 1) % ISOLATE_COUNT);
            }
            throw error;
        } finally {
            await run.close();
        }
    }

    /**
     * Name the isolate of an account's runs in the space, or of every space's runs without one.
     *
     * The name covers everything it is loaded with, so other code never answers for it.
     */
    async #isolate(
        bundle: Pick<BuildBundle, "exports" | "stack">,
        account: string | null,
    ): Promise<string> {
        // cover the chunks by the bundle and its host, and the host modules by their writer's version
        const digests = bundle.stack().map(({ digest }) => digest);
        const covered = [
            WorkerdRuntime.#worker(bundle, account, {}),
            digests,
            this.#host().machine.destack,
        ];
        const encoded = new TextEncoder().encode(JSON.stringify(covered));
        const digest = await Digest.of(encoded, this.#crypto);

        return JSON.stringify(account === null ? [digest] : [digest, this.#space, account]);
    }

    /** Describe an isolate that runs a bundle's exports with its modules, without a network. */
    static #worker(
        bundle: Pick<BuildBundle, "exports">,
        account: string | null,
        modules: WorkerCode["modules"],
    ): WorkerCode {
        return {
            compatibilityDate: WORKERD_COMPATIBILITY_DATE,
            compatibilityFlags: WORKERD_COMPATIBILITY_FLAGS,
            mainModule: RUN_MODULE,
            modules: { ...modules, [RUN_MODULE]: { js: WorkerdRuntime.#program(bundle) } },
            env: {},
            globalOutbound: null,
            limits: { cpuMs: account === null ? SHARED_CPU_MILLISECONDS : RUN_CPU_MILLISECONDS },
        };
    }

    /** Forward a request at its path below an instance's installation to its facet or partition. */
    async fetch(
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
        authentication: Authentication | undefined,
        partition?: string,
    ): Promise<Response> {
        // forward the request with its caller and secret to the partition's object
        const running = await this.#registry.open(instanceId);
        const object =
            partition === undefined || partition === running.spec.scope
                ? running.object
                : await this.#partition(running, partition);
        const answer = await object.fetch(
            WorkloadRequest.forward(INSTANCE_ORIGIN, path, request, running.secret, authentication),
        );

        return await this.#registry.observe(running, answer);
    }

    /** Hand an instance's facet a request the machine makes at a path below its origin. */
    async deliver(
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
    ): Promise<Response> {
        // hand the request over at its path with the secret
        const running = await this.#registry.open(instanceId);
        const answer = await running.object.fetch(
            WorkloadRequest.forward(INSTANCE_ORIGIN, path, request, running.secret),
        );

        return await this.#registry.observe(running, answer);
    }

    /** Start the object of a partition below an instance's root once. */
    #partition(
        running: Runner,
        partition: string,
    ): Promise<{ readonly fetch: (request: Request) => Promise<Response> }> {
        // join a start in progress or done
        const known = running.partitions.get(partition);
        if (known !== undefined) {
            return known;
        }

        // hand the partition's object the start with its partition
        const { spec, start } = running;
        const object = this.#instances.get(
            this.#instances.idFromName(
                PartitionName.of({
                    space: spec.scope,
                    installation: spec.installationId,
                    partition,
                }),
            ),
        );
        const body: DurableObjectInstanceStart = {
            ...start,
            workload: { ...start.workload, start: { ...start.workload.start, partition } },
        };
        const started = object
            .fetch(
                new Request(`${INSTANCE_ORIGIN}${WorkloadPath.start}`, {
                    method: "POST",
                    body: JSON.stringify(body),
                }),
            )
            .then(async (response) => {
                await WorkerdRuntime.#requireReady(
                    response,
                    `start partition ${partition} of ${spec.instanceId}`,
                );

                return object;
            });
        running.partitions.set(partition, started);

        // forget a failed start for the next call to retry
        started.catch(() => running.partitions.delete(partition));

        return started;
    }

    /** Hand an instance's facet its start. */
    async #start(spec: InstanceSpec, identify: (secret: string) => void): Promise<Runner> {
        // describe the start with a fresh secret
        const start = await InstanceSpec.start(spec, {
            egress: this.#egress,
            url: await this.#url(spec.scope, spec.installationId),
            universe: await this.#universe(),
            telemetry: this.#workloadTelemetry,
            identity: await this.#identity(spec.scope),
            random: this.#random,
            development: null,
        });
        const object = this.#facet(spec.installationId);

        // load the output's modules and run the workload's entry
        const body: DurableObjectInstanceStart = {
            workload: {
                start,
                manifest: new TextDecoder("utf-8", { fatal: true }).decode(spec.build.bytes),
            },
            space: this.#space,
            main: await this.#main(spec),
        };
        const running: Runner = {
            spec,
            object,
            secret: start.secret,
            start: body,
            partitions: new Map(),
        };
        identify(start.secret);
        const response = await object.fetch(
            new Request(`${INSTANCE_ORIGIN}${WorkloadPath.start}`, {
                method: "POST",
                body: JSON.stringify(body),
            }),
        );
        await WorkerdRuntime.#requireReady(response, `start ${spec.instanceId}`);

        return running;
    }

    /** Read an object's answer to the end, refusing a failed one. */
    static async #requireAnswer(response: Response, action: string): Promise<string> {
        const text = await response.text();
        if (!response.ok) {
            throw MachineError.peer(
                "RUNTIME",
                response.status,
                `could not run '${action}': ${response.status} '${text}'`,
            );
        }

        return text;
    }

    /** Read a runner's answer to a start, refusing a failed one and an unsupported runner. */
    static async #requireReady(response: Response, action: string): Promise<void> {
        const text = await WorkerdRuntime.#requireAnswer(response, action);
        WorkloadRequest.requireReady(JSON.parse(text));
    }

    /** Read the bytes a run sends as text, within the size of its exchange. */
    static async #text(run: ExportRun, sent: unknown): Promise<string> {
        // refuse anything else its code may send
        if (!(sent instanceof Uint8Array)) {
            throw MachineError.of("CALL_DENIED", "call is forbidden: a run sends bytes alone");
        }

        return (await Array.fromAsync(run.read([sent]))).join("");
    }

    /** Write the module that runs an export, calling its imports through the function it gets. */
    static #program({ exports }: Pick<BuildBundle, "exports">): string {
        const loaders = [...exports].map(
            ([key, { chunk }]) =>
                `[${JSON.stringify(key)}, () => import(${JSON.stringify(`./${chunk}.js`)})]`,
        );

        return `import { WorkerEntrypoint } from "cloudflare:workers";
const exports = new Map([${loaders.join(", ")}]);
const read = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
const write = (value) => new TextEncoder().encode(JSON.stringify(value));
const receive = async (response) => {
    const answered = { status: response.status, headers: Object.fromEntries(response.headers) };
    const decoder = new TextDecoder();
    let [body, size] = ["", 0];
    for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > ${MAX_RESPONSE_BYTES}) {
            return { ...answered, body: "", isTooLarge: true };
        }
        body += decoder.decode(chunk, { stream: true });
    }
    return { ...answered, body: body + decoder.decode() };
};
export default class extends WorkerEntrypoint {
    async run(run, send) {
        const { key, name, input } = read(run);
        try {
            const result = (await (await this.load(key))[name](...input, this.caller(send))) ?? null;
            return write({ result });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return write({ error: { code: "INTERNAL_SERVER_ERROR", domain: key, message } });
        }
    }
    caller(send) {
        return async (called, given) => {
            const answer = await send(write({ name: called, input: given }));
            if (answer instanceof Response) {
                return await receive(answer);
            }
            const outcome = read(answer);
            if ("error" in outcome) {
                const { message, ...failure } = outcome.error;
                throw Object.assign(new Error(message), failure);
            }
            return outcome.result;
        };
    }
    async load(key) {
        const load = exports.get(key);
        if (load === undefined) {
            throw new TypeError(\`export '\${key}' does not exist\`);
        }
        return await load();
    }
}
`;
    }
}
