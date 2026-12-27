import { TelemetryScope } from "@destack/telemetry";
import type { RunImport, WorkloadTelemetry } from "@destack/object/workload";
import { abortable, Deadline, type Random, type Telemetry } from "@destack/environment";
import { Authentication } from "@destack/access";
import { Bearer } from "@destack/access/token";
import { Digest, type Identifier, JsonValue, present } from "@destack/schema";
import { BuildBundle } from "@destack/build/bundle";
import { WorkloadPath } from "@destack/package";
import { Tarball, TarballEntry } from "@destack/package/archive";
import type { Deriver } from "@destack/identity";
import {
    type InstanceExit,
    InstanceSpec,
    InstanceRegistry,
    type Runtime,
    SECRET_BYTES,
    WorkloadRequest,
} from "../../runtime/runtime.ts";
import {
    type DurableObjectInstanceStart,
    type DurableObjectNamespace,
    PartitionName,
    type WorkerLoader,
} from "./instance.ts";
import { WORKERD_COMPATIBILITY_DATE, WORKERD_COMPATIBILITY_FLAGS } from "@destack/package/runtime";
import { BuildManifest } from "@destack/package/manifest";
import type { SpacePartition } from "../../space/partition.ts";
import { MachineError } from "../../error/index.ts";
import { ExportRun } from "../../runtime/run.ts";

/** The origin of the requests an instance's object serves, which its stub alone routes. */
const INSTANCE_ORIGIN = "https://instance";

/** The runtime the Cloudflare machine's instances run on. */
const WORKERD_RUNTIME = "workerd";

/** The name of the module that a run's isolate starts from. */
const RUN_MODULE = "destack-run.js";

/** The most CPU time of one run: ten times the second that parsing its 64 MiB of answers takes. */
const RUN_CPU_MILLISECONDS = 10_000;

/** The origin that an isolate calls its host at. */
const HOST_ORIGIN = "https://host";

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
    /** The runs of exports now, by identifier. */
    readonly #runs = new Map<string, ExportRun>();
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
    /** Read the space's builds, which map a build's imports and open its dependencies. */
    readonly #host: () => Pick<SpacePartition, "machine" | "builds">;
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
        /** The telemetry the runtime's instances are counted on. */
        readonly telemetry: Telemetry;
        /** Read the space's builds, which map a build's imports and open its dependencies. */
        readonly host: () => Pick<SpacePartition, "machine" | "builds">;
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
            async (span) => {
                // read the workload's chunks
                const bundle = await this.#bundle(identified.image);
                const { entrypoint } = InstanceSpec.entry(identified);
                const key = WorkerdRuntime.#key(identified.build.manifest, entrypoint);
                const modules = await bundle.modules(key);

                // count them and their characters
                const sources = [...modules.values()];
                span.setAttribute("destack.runtime.modules.count", sources.length);
                span.setAttribute(
                    "destack.runtime.modules.characters",
                    sources.reduce((total, source) => total + source.length, 0),
                );

                return Tarball.stream(WorkerdRuntime.#entries(modules));
            },
            { level: "info" },
        );
    }

    /** Encode modules as entries of an archive, one at a time. */
    static async *#entries(modules: ReadonlyMap<string, string>): AsyncGenerator<TarballEntry> {
        const encoder = new TextEncoder();
        for (const [name, source] of modules) {
            yield TarballEntry.of(name, encoder.encode(source));
        }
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

    /** Run an export of an image's root module once, in an isolate of its own beside the space. */
    async run(
        image: Digest,
        path: string,
        name: string,
        input: readonly JsonValue[],
        imports: Readonly<Record<string, RunImport>>,
    ): Promise<JsonValue> {
        // find the module's export
        const root = await this.#host().builds.root(image);
        const exports = Object.entries(await root.exports(WORKERD_RUNTIME));
        const [subpath] = present(
            exports.find(([, exported]) => exported.path === path),
            `the export of '${path}'`,
        );

        // call it with its chunks
        const bundle = await this.#bundle(image);
        const modules = await bundle.modules(WorkerdRuntime.#key(root.manifest, subpath));
        const main = present([...modules.keys()][0], `module '${path}'`);

        return await this.runModule({ modules, main, path }, name, input, imports);
    }

    /** Run an export of a module once in an isolate of its own, with the imports it may call. */
    async runModule(
        program: {
            /** The JavaScript of each module, by name. */
            readonly modules: ReadonlyMap<string, string>;
            /** The name of the module that exports it. */
            readonly main: string;
            /** The path of the export, for its failures. */
            readonly path: string;
        },
        name: string,
        input: readonly JsonValue[],
        imports: Readonly<Record<string, RunImport>>,
    ): Promise<JsonValue> {
        // let a run with imports call the space's object, and any other nothing
        const { modules, main, path } = program;
        const isCalling = Object.keys(imports).length > 0;
        const outbound = isCalling
            ? this.#instances.get(
                  this.#instances.idFromName(PartitionName.of({ space: this.#space })),
              )
            : null;

        // load the module with one that runs its export
        const run = new ExportRun(this.#random.bytes(SECRET_BYTES).toHex(), name, imports);
        const isolate = this.#loader.load({
            compatibilityDate: WORKERD_COMPATIBILITY_DATE,
            compatibilityFlags: WORKERD_COMPATIBILITY_FLAGS,
            mainModule: RUN_MODULE,
            modules: {
                ...Object.fromEntries([...modules].map(([module, js]) => [module, { js }])),
                [RUN_MODULE]: { js: WorkerdRuntime.#program(main) },
            },
            env: {},
            globalOutbound: outbound,
            limits: { cpuMs: RUN_CPU_MILLISECONDS },
        });

        // run the export, ending it at the deadline or a limit
        this.#runs.set(run.id, run);
        const { context, clock } = this.#telemetry;
        const deadline = Deadline.request(context.active(), clock);
        const ending = AbortSignal.any([deadline.signal, run.signal]);
        try {
            const request = new Request("https://run", {
                method: "POST",
                body: run.encode({ name, input, run: run.id }),
                signal: ending,
            });
            const called = isolate.getEntrypoint().fetch(request);
            const answering = called.then(
                async (answered) =>
                    [answered.status, await WorkerdRuntime.#text(run, answered)] as const,
            );
            const [status, text] = await deadline.race(
                abortable(answering, run.signal),
                `run of '${name}' exceeded its deadline`,
            );
            if (status !== 200) {
                throw MachineError.peer(
                    "RUNTIME",
                    status,
                    `could not run '${name}' of '${path}': ${status} '${text}'`,
                );
            }

            return JsonValue.of(JSON.parse(text));
        } finally {
            await run.close();
            this.#runs.delete(run.id);
        }
    }

    /** Call an import for a run, refusing a call of no run here. */
    async call(request: Request): Promise<Response> {
        // find the run by its identifier before reading the call
        const run = this.#runs.get(Bearer.require(request.headers));
        if (run === undefined) {
            throw MachineError.of("CALL_DENIED", "call is forbidden: no such run");
        }

        // call it within the size of the exchange
        const call: unknown = JSON.parse(await WorkerdRuntime.#text(run, request));
        const outcome = await run.call(call);

        return new Response(run.encode(outcome), {
            headers: { "content-type": "application/json" },
        });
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
        const running = this.#registry.require(instanceId);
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
        const running = this.#registry.require(instanceId);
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

    /** Read the whole body a run sends, within the size of its exchange. */
    static async #text(run: ExportRun, { body }: Pick<Response, "body">): Promise<string> {
        return body === null ? "" : (await Array.fromAsync(run.read(body))).join("");
    }

    /** Write the module that runs an export, whose calls go to the space's object. */
    static #program(main: string): string {
        const address = JSON.stringify(`${HOST_ORIGIN}${WorkloadPath.import}`);

        return `import * as module from ${JSON.stringify(`./${main}`)};
export default {
    async fetch(request) {
        const { name, input, run } = await request.json();
        const call = async (called, given) => {
            const body = JSON.stringify({ name: called, input: given });
            const headers = { authorization: \`Bearer \${run}\` };
            const response = await fetch(${address}, { method: "POST", headers, body });
            const outcome = await response.json();
            if (!response.ok || "error" in outcome) {
                const { message, ...failure } = outcome.error ?? outcome;
                throw Object.assign(new Error(message), failure);
            }
            return outcome.result;
        };
        return Response.json((await module[name](...input, call)) ?? null);
    },
};
`;
    }
}
