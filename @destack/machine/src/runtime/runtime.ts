import type { Telemetry } from "@destack/environment";
import { Failure } from "@destack/error";
import * as packageRuntime from "@destack/package/runtime";
import { TelemetryScope, type UpDownCounter } from "@destack/telemetry";
import type { Random } from "@destack/environment";
import { type Authentication, CALLER_HEADER, Caller } from "@destack/access";
import type { DirectoryGrant, PackageId, Sandbox } from "@destack/package";
import { type BuildReader, BuildManifest, type WorkloadKind } from "@destack/package/manifest";
import { BucketKind, S3_PROVIDER } from "@destack/bucket";
import { type ResourceId, type ResourceRecord } from "@destack/resource";
import type { Digest, Identifier, JsonValue } from "@destack/schema";
import {
    Egress,
    PackageMount,
    INSTALLATION_PROVIDER,
    InstallationKind,
    ObjectStorePath,
} from "@destack/object";
import type { Deriver } from "@destack/identity";
import {
    InstallationRoot,
    type WorkloadStart,
    WORKLOAD_FORMAT,
    WorkloadReady,
    WorkloadRefusal,
    type WorkloadTelemetry,
    type RunImport,
} from "@destack/object/workload";
import { InstallationError } from "@destack/installation/error";
import { CallError } from "@destack/object/error";
import { MachineError } from "../error/index.ts";

/** The bytes of an instance's or a call's secret: 256 bits, beyond guessing. */
export const SECRET_BYTES = 32;

/** How an instance's workload ended unasked: its exit code, its signal, or a failure. */
export type InstanceExit =
    | { readonly code: number }
    | { readonly signal: string | number }
    | { readonly failure: Failure };

/** Describe an instance's exit, as a condition states it. */
export const InstanceExit = {
    /** Describe an exit in one line. */
    describe(exit: InstanceExit): string {
        // describe a code, a signal, or a failure
        if ("code" in exit) {
            return `the workload exited with code ${exit.code}`;
        }
        // describe a signal
        else if ("signal" in exit) {
            return `the workload was killed by ${exit.signal}`;
        }
        // describe a failure
        else {
            return `the workload failed: ${exit.failure.message}`;
        }
    },
};

/** The instances a machine runs on one server runtime. */
export interface Runtime {
    /** The runtime, such as bun, or the machine's process. */
    readonly name: packageRuntime.Runtime;
    /** Start an instance's workload unless it serves, and resolve once it serves. */
    readonly start: (spec: InstanceSpec) => Promise<void>;

    /** Stop an instance, draining it first. */
    readonly stop: (instanceId: Identifier<"instance">) => Promise<void>;
    /** Report whether an instance serves now. */
    readonly isRunning: (instanceId: Identifier<"instance">) => boolean;
    /** Wait until a started instance's workload ends unasked, refusing one never started. */
    readonly exited: (instanceId: Identifier<"instance">) => Promise<InstanceExit>;
    /** Find the run of the instance a secret proves, absent for any other secret. */
    readonly identify: (secret: string) => InstanceSpec | undefined;
    /** Forward a request below an instance's installation, as its verified caller or anonymous. */
    readonly fetch: (
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
        authentication: Authentication | undefined,
    ) => Promise<Response>;
    /**
     * Run an export of an image's root module once, with the imports it may call.
     *
     * Runs of one account in one space may share an isolate, and all runs without an account.
     */
    readonly run: (
        image: Digest,
        path: string,
        name: string,
        input: readonly JsonValue[],
        imports: Readonly<Record<string, RunImport>>,
        account: string | null,
    ) => Promise<JsonValue>;
    /** Hand an instance a webhook delivery or socket event from its machine. */
    readonly deliver: (
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
    ) => Promise<Response>;
    /** Check that a sandbox starts. */
    readonly probe?: (signal: AbortSignal) => Promise<void>;
}

/** What a runtime runs for one instance. */
export interface InstanceSpec {
    /** The instance. */
    readonly instanceId: Identifier<"instance">;
    /** The installation the workload runs for. */
    readonly installationId: Identifier<"installation">;
    /** The installation's name in its space, its address there. */
    readonly name: string;
    /** The space the installation serves. */
    readonly scope: Identifier<"space">;
    /** The deployment the instance runs. */
    readonly deploymentId: Identifier<"deployment">;
    /** The build the deployment runs. */
    readonly build: BuildReader;
    /** Where the workload's code comes from: its build's image, or its checkout's server. */
    readonly code: "image" | "development";
    /** The digest of the build's image. */
    readonly image: Digest;
    /** The build output with the workload. */
    readonly output: string;
    /** The package-local workload. */
    readonly workload: string;
    /** The requests the workload answers. */
    readonly kind: WorkloadKind;
    /** Whether it starts with its first request, as one that ran before may. */
    readonly isStandby?: boolean;
    /** What the workload may use beyond the bare sandbox. */
    readonly sandbox: Sandbox;
    /** The directories its installation grants the `fs` capability. */
    readonly directories: readonly DirectoryGrant[];
    /** The resources the workload's declarations are bound to. */
    readonly resources: readonly WorkloadResource[];
    /** The served objects, such as secret versions, bound to the workload's declarations. */
    readonly served: readonly WorkloadServed[];
    /** The installations of other spaces the workload's installation declarations are bound to. */
    readonly installations: readonly WorkloadInstallation[];
    /** The installation's value of each setting its build declares, by `<package>/<name>`. */
    readonly settings: Readonly<Record<string, JsonValue>>;
}

/** An installation calling out through its machine's egress, from an instance or its store. */
export interface EgressCaller {
    /** The space of the installation. */
    readonly scope: Identifier<"space">;
    /** The installation calling. */
    readonly installationId: Identifier<"installation">;
    /** The resources its declarations are bound to. */
    readonly resources: readonly WorkloadResource[];
    /** The installations of other spaces its declarations are bound to. */
    readonly installations: readonly WorkloadInstallation[];
    /** Where its code runs: an instance of a deployment, or the space's store as one. */
    readonly runs:
        | {
              readonly kind: "instance";
              /** The instance. */
              readonly instanceId: Identifier<"instance">;
              /** The deployment the instance runs. */
              readonly deploymentId: Identifier<"deployment">;
              /** The kind of the instance's workload. */
              readonly workload: WorkloadKind;
          }
        | {
              readonly kind: "store";
              /** The revision whose server the store runs. */
              readonly revisionId: Identifier<"installation-revision">;
          };
}

/** The installations calling out through a machine's egress. */
export const EgressCaller = {
    /** Read an instance's workload as the caller of its egress. */
    of(spec: InstanceSpec): EgressCaller {
        const { scope, installationId, resources, installations, instanceId, deploymentId, kind } =
            spec;

        return {
            scope,
            installationId,
            resources,
            installations,
            runs: { kind: "instance", instanceId, deploymentId, workload: kind },
        };
    },

    /** Report whether a caller may call a peer's path: its store's connection, else once bound. */
    binds(
        caller: Pick<EgressCaller, "installations">,
        peer: { readonly name: string; readonly spaceId: string },
        path: string,
    ): boolean {
        const isBound = caller.installations.some(
            (bound) => bound.installation === peer.name && bound.scope === peer.spaceId,
        );

        return isBound || path === ObjectStorePath.connect || path === ObjectStorePath.push;
    },
};

/** The starts of instances' workloads. */
export const InstanceSpec = {
    /** Describe the start message of an instance's runner. */
    async start(
        spec: InstanceSpec,
        options: {
            /** The machine's egress, below which the instance calls addresses. */
            readonly egress: string;
            /** The URL callers call the installation at, with its packages mounted below. */
            readonly url: string;
            /** The origin of the universe the installation lives in. */
            readonly universe: string;
            /** How the instance samples and batches its telemetry. */
            readonly telemetry: WorkloadTelemetry;
            /** The identity of the instance's space, which the installation's root derives from. */
            readonly identity: Pick<Deriver, "derive">;
            /** The randomness the instance's secret draws from. */
            readonly random: Random;
            /** The development the workload loads live, null to run its build. */
            readonly development: WorkloadStart["development"];
        },
    ): Promise<WorkloadStart> {
        const secret = options.random.bytes(SECRET_BYTES).toHex();

        return {
            format: WORKLOAD_FORMAT.tag,
            instance: spec.instanceId,
            scope: spec.scope,
            installation: spec.installationId,
            name: spec.name,
            bindings: bindings(spec, options.egress, secret),
            settings: spec.settings,
            secret,
            egress: options.egress,
            url: options.url,
            universe: options.universe,
            telemetry: options.telemetry,
            root: (await InstallationRoot.derive(options.identity, spec.installationId)).toHex(),
            development: options.development,
        };
    },

    /** Read the development a workload loads live: a Bun workload of a checkout, else none. */
    development(spec: InstanceSpec, directory: string): WorkloadStart["development"] {
        // run an image's build
        if (spec.code === "image") {
            return null;
        }
        const { output, entrypoint } = InstanceSpec.entry(spec);

        return output.runtime === "bun"
            ? { environment: output.runtime, entrypoint, directory }
            : null;
    },

    /** Find the output of an instance's workload and its entry's export. */
    entry(spec: InstanceSpec): {
        readonly output: BuildManifest["outputs"][string];
        readonly entrypoint: string;
    } {
        // find the workload's entry in the output
        const output = spec.build.manifest.outputs[spec.output];
        const entrypoint = output?.workloads[spec.workload]?.entrypoint;
        if (output === undefined || entrypoint === undefined) {
            throw InstallationError.of(
                "OUTPUT_ENTRY_BLOCKED",
                `cannot start workload '${spec.workload}': missing entry in output '${spec.output}'`,
            );
        }

        return { output, entrypoint };
    },

    /** Read the path of the file an instance's workload starts at. */
    async path(spec: InstanceSpec): Promise<string> {
        // find the entry's file among the output's exports
        const { entrypoint } = InstanceSpec.entry(spec);
        const path = (await spec.build.output(spec.output)).exports[entrypoint]?.path;
        if (path === undefined) {
            throw InstallationError.of(
                "OUTPUT_ENTRY_BLOCKED",
                `cannot start workload '${spec.workload}': missing entry in output '${spec.output}'`,
            );
        }

        return path;
    },
};

/** The requests a runtime forwards to an instance's workload at its origin. */
export const WorkloadRequest = {
    /** Read a runner's answer to a start, refusing a format either side does not read. */
    requireReady(answer: unknown): void {
        // read the runner's refusal of the start, else the host's refusal of its ready line
        const refused = WorkloadRefusal.safeParse(answer);
        const ready = WorkloadReady.safeParse(answer);
        const detail = refused.success
            ? refused.data.refusal
            : ready.error?.issues.map((issue) => issue.message).join(", ");
        if (detail !== undefined) {
            throw MachineError.of("RUNNER_UNSUPPORTED", `runner is not supported: ${detail}`);
        }
    },

    /** Forward a request at its path below the workload's origin. */
    forward(
        origin: string,
        path: string,
        request: Request,
        secret: string,
        authentication?: Authentication,
    ): Request {
        // replace the caller's credentials with the secret and the verified caller
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${secret}`);
        headers.delete(CALLER_HEADER);
        headers.delete("cookie");
        if (authentication !== undefined) {
            Caller.forward(authentication, headers);
        }

        // pass the query on and leave redirects to the caller
        const url = `${origin}${path}${new URL(request.url).search}`;

        return new Request(url, new Request(request, { headers, redirect: "manual" }));
    },
};

/** Launch an instance, telling its secret before it answers, until a stop aborts it. */
type InstanceLaunch<Running> = (
    identify: (secret: string) => void,
    signal: AbortSignal,
) => Promise<Running>;

/** Where an instance is between its start and its end. */
type InstanceState<Running> =
    /** It waits for its first request. */
    | { readonly kind: "standby"; readonly launch: InstanceLaunch<Running> }
    /** It starts, until a stop aborts it. */
    | {
          readonly kind: "starting";
          readonly started: Promise<void>;
          readonly abort: AbortController;
      }
    /** It answers requests. */
    | { readonly kind: "running"; readonly running: Running }
    /** Its workload ended unasked. */
    | { readonly kind: "exited" };

/** An instance of a registry. */
interface InstanceEntry<Running extends { readonly spec: unknown }> {
    /** What it runs. */
    readonly spec: Running["spec"];
    /** How to launch it, kept so a sleeping handler can wake on its next request. */
    readonly launch: InstanceLaunch<Running>;
    /** Its end, which an unasked exit resolves. */
    readonly end: PromiseWithResolvers<InstanceExit>;
    /** Where it is. */
    state: InstanceState<Running>;
}

/** The instances a runtime runs, each with its state, and their secrets. */
export class InstanceRegistry<
    Running extends {
        readonly spec: Pick<InstanceSpec, "instanceId" | "isStandby">;
        readonly secret: string;
    },
> {
    /** The instances by their identifier. */
    readonly #instances = new Map<string, InstanceEntry<Running>>();
    /** The specs of the starting and running instances, by the secret their requests prove. */
    readonly #secrets = new Map<string, Running["spec"]>();
    /** The running instances, counted by the runtime running them. */
    readonly #count: UpDownCounter<{ readonly "destack.runtime": string }>;
    /** The runtime's bounded attribute on the count and the durations. */
    readonly #runtime: { readonly "destack.runtime": string };
    /** The runner of the launches' and drains' spans. */
    readonly #span: TelemetryScope["span"];

    /** Keep a runtime's instances, counting them on its telemetry. */
    constructor(runtime: string, telemetry: Telemetry) {
        // time and count the instances by their runtime
        this.#runtime = { "destack.runtime": runtime };
        const scope = TelemetryScope.of(import.meta.destack.package, telemetry);
        this.#span = scope.span;
        this.#count = scope.metric.upDownCounter("destack.runtime.instance.count", {
            unit: "{instance}",
            attributes: { "destack.runtime": [runtime] },
        });
    }

    /** Start an instance unless it runs, a standby one with its first request. */
    start(spec: Running["spec"], launch: InstanceLaunch<Running>): Promise<void> {
        // join a start in progress, and leave a running or standby instance as it is
        const state = this.#instances.get(spec.instanceId)?.state;
        if (state?.kind === "starting") {
            return state.started;
        } else if (state?.kind === "running" || state?.kind === "standby") {
            return Promise.resolve();
        }

        // add it, and launch it unless it waits for a request
        const standby = { kind: "standby", launch } as const;
        const entry: InstanceEntry<Running> = {
            spec,
            launch,
            end: Promise.withResolvers(),
            state: standby,
        };
        this.#instances.set(spec.instanceId, entry);

        return spec.isStandby === true ? Promise.resolve() : this.#launch(entry, launch);
    }

    /** Launch an instance, whose secret proves requests from before it answers. */
    #launch(entry: InstanceEntry<Running>, launch: InstanceLaunch<Running>): Promise<void> {
        // take its secrets as it tells them
        const { spec, end } = entry;
        const secrets = new Set<string>();
        const identify = (secret: string) => {
            // prove requests by it from now on
            secrets.add(secret);
            this.#secrets.set(secret, spec);
        };

        // launch it in its span
        const abort = new AbortController();
        const attributes = { ...this.#runtime, "destack.instance.id": spec.instanceId };
        const launched = this.#span(
            "destack.runtime.start",
            attributes,
            () => launch(identify, abort.signal),
            { duration: { attributes: this.#runtime }, signal: abort.signal },
        );

        // run it, or drop it with its secrets
        const started = launched.then(
            (running) => {
                entry.state = { kind: "running", running };
                this.#count.add(1, this.#runtime);
            },
            (error: unknown) => {
                // end it with its failure
                entry.state = { kind: "exited" };
                secrets.forEach((secret) => this.#secrets.delete(secret));
                end.resolve({ failure: Failure.of(error) });
                throw error;
            },
        );
        entry.state = { kind: "starting", started, abort };

        return started;
    }

    /** Wait for an instance's start in progress to settle, whose own caller sees its failure. */
    async settle(instanceId: Identifier<"instance">): Promise<void> {
        const state = this.#instances.get(instanceId)?.state;
        await Promise.allSettled([state?.kind === "starting" ? state.started : undefined]);
    }

    /** Stop an instance after any start in progress, with its secret valid until it drains. */
    async stop(
        instanceId: Identifier<"instance">,
        drain: (running: Running) => Promise<void>,
    ): Promise<void> {
        // abort a start in progress
        const entry = this.#instances.get(instanceId);
        if (entry?.state.kind === "starting") {
            entry.state.abort.abort();
        }
        await this.settle(instanceId);

        // take the instance out, unless another one replaced it
        if (entry === undefined || this.#instances.get(instanceId) !== entry) {
            return;
        }
        this.#instances.delete(instanceId);
        if (entry.state.kind !== "running") {
            return;
        }
        const { running } = entry.state;
        this.#count.add(-1, this.#runtime);

        // drain it in its span, dropping its secret once it drains
        const attributes = { ...this.#runtime, "destack.instance.id": instanceId };
        try {
            await this.#span("destack.runtime.stop", attributes, () => drain(running), {
                duration: { attributes: this.#runtime },
            });
        } finally {
            this.#secrets.delete(running.secret);
        }
    }

    /** Put a running instance back on standby, draining its runner without ending it. */
    async sleep(
        instanceId: Identifier<"instance">,
        drain: (running: Running) => Promise<void>,
    ): Promise<boolean> {
        // leave an instance that is not running
        const entry = this.#instances.get(instanceId);
        if (entry?.state.kind !== "running") {
            return false;
        }
        const { running } = entry.state;

        // move to standby before draining so a concurrent open relaunches cleanly
        entry.state = { kind: "standby", launch: entry.launch };
        this.#count.add(-1, this.#runtime);
        const attributes = { ...this.#runtime, "destack.instance.id": instanceId };
        try {
            await this.#span("destack.runtime.stop", attributes, () => drain(running), {
                duration: { attributes: this.#runtime },
            });
        } finally {
            this.#secrets.delete(running.secret);
        }

        return true;
    }

    /** Forget an exited instance so its secret proves nothing, keeping why it exited. */
    forget(running: Running, exit: InstanceExit): boolean {
        // leave an instance a later start replaced
        const entry = this.#instances.get(running.spec.instanceId);
        if (entry?.state.kind !== "running" || entry.state.running !== running) {
            return false;
        }

        // drop its secret, keeping its exit
        entry.state = { kind: "exited" };
        entry.end.resolve(exit);
        this.#count.add(-1, this.#runtime);
        this.#secrets.delete(running.secret);

        return true;
    }

    /** Pass on an instance's answer, forgetting an instance whose workload is gone. */
    async observe(running: Running, answer: Response): Promise<Response> {
        // skip every other status without reading its body
        if (answer.status !== CallError.status("SERVICE_UNAVAILABLE")) {
            return answer;
        }

        // record the end of a workload that its host no longer runs
        const failure = await Failure.read(answer.clone());
        if (MachineError.is(Failure.error(failure), "WORKLOAD_UNAVAILABLE")) {
            this.forget(running, { failure });
        }

        return answer;
    }

    /** Report whether an instance runs, or starts with a request. */
    isRunning(instanceId: Identifier<"instance">): boolean {
        const entry = this.#instances.get(instanceId);
        const kind = entry?.state.kind;

        return (
            kind === "running" ||
            kind === "standby" ||
            (kind === "starting" && entry?.spec.isStandby === true)
        );
    }

    /** Wait until a started instance's workload ends unasked, refusing one never started. */
    exited(instanceId: Identifier<"instance">): Promise<InstanceExit> {
        const entry = this.#instances.get(instanceId);
        if (entry === undefined) {
            throw InstallationError.of(
                "INSTANCE_UNAVAILABLE",
                `instance '${instanceId}' is unavailable: never started`,
            );
        }

        return entry.end.promise;
    }

    /** Find the spec of the starting or running instance whose requests a secret proves. */
    identify(secret: string): Running["spec"] | undefined {
        return this.#secrets.get(secret);
    }

    /** Read a running instance, starting a standby one. */
    async open(instanceId: Identifier<"instance">): Promise<Running> {
        const entry = this.#instances.get(instanceId);
        if (entry?.state.kind === "standby") {
            await this.#launch(entry, entry.state.launch);
        } else if (entry?.state.kind === "starting") {
            await entry.state.started;
        }

        return this.require(instanceId);
    }

    /** Read a running instance, refusing one that does not run. */
    require(instanceId: Identifier<"instance">): Running {
        const state = this.#instances.get(instanceId)?.state;
        if (state?.kind !== "running") {
            throw InstallationError.of(
                "INSTANCE_UNAVAILABLE",
                `instance '${instanceId}' is unavailable: not running`,
            );
        }

        return state.running;
    }

    /** List the running instances. */
    list(): Running[] {
        return [...this.#instances.values()].flatMap(({ state }) =>
            state.kind === "running" ? [state.running] : [],
        );
    }
}

/** A resource one of a workload's declarations is bound to. */
export interface WorkloadResource extends ResourceRecord {
    /** The package declaring the binding. */
    readonly packageId: PackageId;
    /** The declaration's name within its package. */
    readonly name: string;
    /** The resource kind, such as database. */
    readonly kind: string;
    /** The provider of the resource. */
    readonly provider: string;
    /** The provider's reference of the provisioned resource. */
    readonly reference: string;
}

/** An object a package serves, such as a secret, bound to one of a workload's declarations. */
export interface WorkloadServed {
    /** The package declaring the binding. */
    readonly packageId: PackageId;
    /** The declaration's name within its package. */
    readonly name: string;
    /** The declaration kind, such as secret. */
    readonly kind: string;
    /** The provider workloads read the object through, such as vault. */
    readonly provider: string;
    /** The bound object. */
    readonly target: ResourceId;
    /** The version the deployment's revision binds. */
    readonly version: number;
    /** The address of the package serving the object. */
    readonly reference: string;
}

/** An installation of another space bound to one of a workload's installation declarations. */
export interface WorkloadInstallation {
    /** The package declaring the binding. */
    readonly packageId: PackageId;
    /** The declaration's name within its package. */
    readonly name: string;
    /** The package the declaration calls, which the installation mounts. */
    readonly package: PackageId;
    /** The bound installation's name in its space, its identity and address there. */
    readonly installation: string;
    /** The space of the installation. */
    readonly scope: Identifier<"space">;
}

/** Bind the running package's resources, secrets and other spaces' installations by their names. */
function bindings(spec: InstanceSpec, egress: string, secret: string): WorkloadStart["bindings"] {
    // bind each resource of the running package under its declared name
    const running = BuildManifest.package(spec.build.manifest);
    const bound: WorkloadStart["bindings"] = {};
    for (const resource of spec.resources) {
        // refuse a resource of another package
        if (resource.packageId !== running.id) {
            throw InstallationError.of(
                "RESOURCE_BLOCKED",
                `cannot bind resource '${resource.id}': does not bind a resource of '${running.name}'`,
            );
        }

        // bind a bucket over S3 at the egress, storing the host's reference on the machine
        if (resource.kind === BucketKind.name) {
            bound[resource.name] = {
                resource: resource.id,
                kind: resource.kind,
                provider: S3_PROVIDER,
                reference: Egress.url(egress, resource.id),
                credential: secret,
                scope: spec.scope,
            };
        }
        // bind an address at the machine's egress with the secret and a URL as it is
        else {
            const isAddress = !URL.canParse(resource.reference);
            bound[resource.name] = {
                resource: resource.id,
                kind: resource.kind,
                provider: resource.provider,
                reference: isAddress ? Egress.url(egress, resource.reference) : resource.reference,
                ...(isAddress ? { credential: secret, scope: spec.scope } : {}),
            };
        }
    }

    // bind each served object's bound version to the package serving it at the egress
    for (const entry of spec.served) {
        bound[entry.name] = {
            resource: entry.target,
            kind: entry.kind,
            provider: entry.provider,
            reference: Egress.url(egress, entry.reference),
            credential: secret,
            scope: spec.scope,
            version: entry.version,
        };
    }

    // bind each installation of another space at its address at the egress, below the called package's mount
    for (const entry of spec.installations) {
        const address = Egress.address(entry.installation, entry.scope);
        bound[entry.name] = {
            resource: entry.installation,
            kind: InstallationKind.name,
            provider: INSTALLATION_PROVIDER,
            reference: `${Egress.url(egress, address)}${PackageMount.path(entry.package)}`,
            credential: secret,
            scope: entry.scope,
        };
    }

    return bound;
}
