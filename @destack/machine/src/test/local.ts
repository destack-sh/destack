import { OtlpExporter } from "@destack/telemetry/otlp";
import type { Scheduler, Telemetry } from "@destack/environment";
import { startSilentTelemetry } from "@destack/telemetry/test";
import type { Authentication } from "@destack/access";
import type { Digest, Identifier, JsonValue } from "@destack/schema";
import type { BuildReader } from "@destack/package/manifest";
import { Egress, InstallationMount, CallError, VERSION_HEADER } from "@destack/object";
import type { Deriver } from "@destack/identity";
import {
    type RunFunction,
    type WorkloadRunnerOptions,
    WorkloadRunner,
} from "@destack/object/workload";
import {
    type InstanceExit,
    InstanceRegistry,
    InstanceSpec,
    type Runtime,
    WorkloadRequest,
} from "../runtime/index.ts";
import { runInProcess } from "./runtime.ts";

/** The origin a runner in this process answers forwarded requests at (RFC 6761 6.2). */
const RUNNER_ORIGIN = "http://runner.test";

/** A workload running in this process, with its spec. */
interface Running {
    /** The instance's spec. */
    readonly spec: InstanceSpec;
    /** The runner serving it. */
    readonly runner: WorkloadRunner;
    /** The secret the machine and the runner prove each other's requests with. */
    readonly secret: string;
}

/** Run instances' workloads in the test's own process, with each spec's runner options. */
export class LocalRuntime implements Runtime {
    /** The server runtime the workloads' builds target. */
    readonly name = "bun";
    /** Report a failure of a workload's background work. */
    readonly #report: (error: unknown) => void;
    /** The machine's egress of a space's instances, below which they call addresses. */
    readonly #egress: (scope: Identifier<"space">) => string;
    /** Read the identity of a space, which its installations' roots derive from. */
    readonly #identity: (scope: Identifier<"space">) => Promise<Pick<Deriver, "derive">>;
    /** Read the origin of the universe the installations live in. */
    readonly #universe: () => Promise<string>;
    /** Select the runner options of an instance's workload. */
    readonly #runner: (spec: InstanceSpec) => WorkloadRunnerOptions;
    /** The scheduler a call's module import runs on. */
    readonly #scheduler: Scheduler;
    /** Open an image's root build, whose module a call imports. */
    readonly #root: (image: Digest) => Promise<BuildReader>;
    /** The workloads starting and running. */
    readonly #registry: InstanceRegistry<Running>;

    /** Run workloads calling addresses through a machine's egress. */
    constructor(options: {
        /** The telemetry the runtime's instances are counted on. */
        readonly telemetry: Telemetry;
        /** Report a failure of a workload's background work. */
        readonly report: (error: unknown) => void;
        /** The machine's egress of a space's instances, below which they call addresses. */
        readonly egress: (scope: Identifier<"space">) => string;
        /** Read the identity of a space, which its installations' roots derive from. */
        readonly identity: (scope: Identifier<"space">) => Promise<Pick<Deriver, "derive">>;
        /** Read the origin of the universe the installations live in. */
        readonly universe: () => Promise<string>;
        /** Select the runner options of an instance's workload. */
        readonly runner: (spec: InstanceSpec) => WorkloadRunnerOptions;
        /** The scheduler a call's module import runs on. */
        readonly scheduler: Scheduler;
        /** Open an image's root build, whose module a call imports. */
        readonly root: (image: Digest) => Promise<BuildReader>;
    }) {
        // set the egress, the space identities and the workloads
        this.#egress = options.egress;
        this.#identity = options.identity;
        this.#universe = options.universe;
        this.#runner = options.runner;
        this.#report = options.report;
        this.#scheduler = options.scheduler;
        this.#root = options.root;
        this.#registry = new InstanceRegistry("local", options.telemetry);
    }

    /** Start an instance's workload in this process. */
    start(spec: InstanceSpec): Promise<void> {
        return this.#registry.start(spec, (identify, signal) =>
            this.#start(spec, identify, signal),
        );
    }

    /** Stop an instance after any start in progress, draining its workload. */
    async stop(instanceId: Identifier<"instance">): Promise<void> {
        await this.#registry.stop(instanceId, (running) => running.runner.close());
    }

    /** Report whether an instance's workload runs. */
    isRunning(instanceId: Identifier<"instance">): boolean {
        return this.#registry.isRunning(instanceId);
    }

    /** Wait until a started instance's workload ends unasked. */
    exited(instanceId: Identifier<"instance">): Promise<InstanceExit> {
        return this.#registry.exited(instanceId);
    }

    /** Find the spec of the instance whose workload has a secret. */
    identify(secret: string): InstanceSpec | undefined {
        return this.#registry.identify(secret);
    }

    /** Run an export of an image's root module in this process, as the workspace installs it. */
    async run(
        image: Digest,
        path: string,
        name: string,
        input: readonly JsonValue[],
        functions: Readonly<Record<string, RunFunction>>,
    ): Promise<JsonValue> {
        const build = await this.#root(image);

        return await runInProcess(build, path, name, input, functions, this.#scheduler);
    }

    /** Stop every instance. */
    async close(): Promise<void> {
        for (const running of this.#registry.list()) {
            await this.stop(running.spec.instanceId);
        }
    }

    /** Forward a request below an instance's installation to its workload, as its caller. */
    async fetch(
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
        authentication: Authentication | undefined,
    ): Promise<Response> {
        // forward at the path below the installation with the runner's secret and the verified caller
        const { runner, secret } = this.#registry.require(instanceId);

        return runner.fetch(
            WorkloadRequest.forward(RUNNER_ORIGIN, path, request, secret, authentication),
        );
    }

    /** Hand an instance's workload a request the machine makes at a path below its origin. */
    async deliver(
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
    ): Promise<Response> {
        // hand it over at its path with the runner's secret alone
        const { runner, secret } = this.#registry.require(instanceId);

        return runner.fetch(WorkloadRequest.forward(RUNNER_ORIGIN, path, request, secret));
    }

    /** Call an address through the machine's egress as an installation's running instance. */
    async request(
        installationId: Identifier<"installation">,
        address: string,
        path: string,
        init: RequestInit = {},
    ): Promise<Response> {
        // find the installation's running workload
        const running = this.#registry
            .list()
            .find((entry) => entry.spec.installationId === installationId);
        if (running === undefined) {
            throw CallError.http("SERVICE_UNAVAILABLE", {
                message: "this installation runs no instance here",
            });
        }

        // call with its secret
        const headers = new Headers(init.headers);
        headers.set("authorization", `Bearer ${running.secret}`);
        headers.set(VERSION_HEADER, running.spec.build.manifest.package.version);

        // call through the egress of the instance's space, on the network its workload runs on
        const egress = this.#egress(running.spec.scope);
        const { network } = this.#runner(running.spec).environment;

        return network.fetch(
            new Request(`${Egress.url(egress, address)}${path}`, { ...init, headers }),
        );
    }

    /** Start an instance's workload from its start message, identifying its secret. */
    async #start(
        spec: InstanceSpec,
        identify: (secret: string) => void,
        signal: AbortSignal,
    ): Promise<Running> {
        // describe the start with a fresh secret
        const start = await InstanceSpec.start(spec, {
            egress: this.#egress(spec.scope),
            url: InstallationMount.url(RUNNER_ORIGIN, spec.scope, spec.installationId),
            universe: await this.#universe(),
            telemetry: { delay: OtlpExporter.DEFAULT_DELAY },
            identity: await this.#identity(spec.scope),
            random: this.#runner(spec).environment.random,
            development: null,
        });
        identify(start.secret);

        // run the workload in this process
        const runner = await WorkloadRunner.start(
            { ...this.#runner(spec), signal },
            start,
            spec.build,
            startSilentTelemetry,
            (error) => this.#report(error),
        );

        return { spec, runner, secret: start.secret };
    }
}
