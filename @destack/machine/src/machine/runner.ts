import { principal } from "@destack/access";
import { assignment, placement } from "@destack/account/object";
import { job } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import type { LocalGitEnvironment } from "@destack/git/local";
import type { Select } from "@destack/db";
import { type Controller, Reconciliation } from "@destack/db/database";
import { Failure } from "@destack/error";
import { SPAN_CAUSE_ATTRIBUTE } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { CallError, ObjectRemote, type RowShape, Shape } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { type Identifier, type JsonValue, present, schema } from "@destack/schema";
import { ReplicaSet, Scope, Subject } from "@destack/sync";
import type * as sync from "@destack/sync";
import type { StepType, Workflow } from "@destack/workflow";
import type { Machine } from "./machine.ts";
import { MachineError } from "../error/index.ts";
import type { Builder } from "../computer/build.ts";

/** The placed steps this machine runs at once, two beside a laptop's other work. */
const RUN_CONCURRENCY = 2;

/** What a placed step's function runs with on this machine. */
export interface RunnerContext {
    /** The machine running it. */
    readonly machine: Machine;
    /** The space the step's run is in. */
    readonly scope: Identifier<"space">;
    /** The builder compiling on this machine. */
    readonly builder: Builder;
    /** A new directory the function works in, removed after it. */
    readonly directory: string;
    /** The host the function works on. */
    readonly environment: LocalGitEnvironment & Pick<Machine["environment"], "scheduler">;
    /** Make one call as the run's actor, through the run's space. */
    readonly call: (call: sync.Call) => Promise<JsonValue>;
    /** Refuse the step's work for a subject who does not operate the machine. */
    readonly consent: (subject: Subject) => Promise<void>;
    /** The signal stopping the function once its step ended elsewhere. */
    readonly signal: AbortSignal;
}

/** A function placed steps run by name: the workflow placing it, and its run. */
export interface RunnerFunction {
    /** The workflow whose steps place the function: its parts free of its input and output. */
    readonly workflow: Pick<Workflow, "name" | "package" | "step">;
    /** Run it from its recorded input to its output. */
    readonly run: (input: JsonValue, context: RunnerContext) => Promise<JsonValue>;
}

/** What a space job handler runs with on this machine. */
export interface JobContext {
    /** The machine running it. */
    readonly machine: Machine;
    /** The space the job belongs to. */
    readonly scope: Identifier<"space">;
    /** The builder compiling on this machine. */
    readonly builder: Builder;
    /** A new directory the handler works in, removed after it. */
    readonly directory: string;
    /** The host the handler works on. */
    readonly environment: LocalGitEnvironment & Pick<Machine["environment"], "scheduler">;
    /** The signal stopping the handler once its job ended elsewhere. */
    readonly signal: AbortSignal;
}

/** A handler running a space job by name, from its input to its output. */
export type JobHandler = (input: JsonValue, context: JobContext) => Promise<JsonValue>;

/** The machine's runner: it follows steps and jobs placed on it and runs each by name. */
export class MachineRunner {
    /** The machine whose replicas list the steps and jobs. */
    readonly #machine: Machine;
    /** The functions the workflow steps run, by name. */
    readonly #functions: Readonly<Record<string, RunnerFunction>>;
    /** The handlers the space jobs run, by name. */
    readonly #jobs: Readonly<Record<string, JobHandler>>;
    /** What the functions run with, apart from the step's own call, directory and signal. */
    readonly #context: Pick<RunnerContext, "builder" | "environment">;
    /** The directory of the functions' working directories. */
    readonly #directory: string;

    /** The builder compiling on this machine. */
    get builder(): Builder {
        return this.#context.builder;
    }

    /** Whether the runner handles space jobs. */
    get hasJobs(): boolean {
        return Object.keys(this.#jobs).length > 0;
    }

    /** Run the steps and jobs a machine replicates through the functions it has. */
    constructor(
        machine: Machine,
        functions: Readonly<Record<string, RunnerFunction>>,
        context: Pick<RunnerContext, "builder" | "environment">,
        directory: string,
        jobs: Readonly<Record<string, JobHandler>> = {},
    ) {
        // set the machine, the functions, the job handlers, their context and their directory
        this.#machine = machine;
        this.#functions = functions;
        this.#jobs = jobs;
        this.#context = context;
        this.#directory = directory;
    }

    /** Follow steps and jobs placed on a machine, in the spaces it serves or has work in. */
    static shapes(
        machineId: Identifier<"machine">,
        steps: readonly StepType[],
        includeJobs = false,
    ): RowShape[] {
        // follow each step type and space jobs this machine runs
        const runner = Subject.object(principal.machine.reference(Scope.universe.id, machineId));
        const queries = [
            ...steps.map((step) => step.query({ scopes: "every", where: { runner } })),
            ...(includeJobs ? [job.query({ scopes: "every", where: { runner } })] : []),
        ];
        if (queries.length === 0) {
            return [];
        }

        return [
            // follow the work in each space the machine serves
            Shape.per(placement, {
                parameters: async () => undefined,
                where: () => ({ machine: { id: machineId } }),
                shape: async (row) => ({ scope: row.space.id, queries }),
            }),
            // follow the work in the space of each placement the machine has work in
            Shape.per(assignment, {
                parameters: async () => undefined,
                where: () => ({ machine: { id: machineId } }),
                shape: async (row, _parameters, view) => {
                    const placed = await view
                        .read(placement.table)
                        .findFirst({ where: { id: row.placement.id } });

                    return placed === undefined ? undefined : { scope: placed.space.id, queries };
                },
            }),
        ];
    }

    /** The workflows placing the functions, each once. */
    get workflows(): readonly RunnerFunction["workflow"][] {
        return [...new Set(Object.values(this.#functions).map((entry) => entry.workflow))];
    }

    /** The step types of the workflows this machine runs. */
    get steps(): readonly StepType[] {
        return this.workflows.map((workflow) => workflow.step);
    }

    /** Build controllers running open placed steps and space jobs, two at once. */
    controllers(store: Pick<ObjectStore, "authorizer" | "database" | "waitAccess">): Controller[] {
        // build one controller per workflow step table
        const stepControllers: Controller[] = this.workflows.map((workflow) => ({
            name: `destack.runner.${workflow.name}`,
            table: workflow.step.table,
            when: { function: { isNotNull: true }, completedAt: { isNull: true } },
            concurrency: RUN_CONCURRENCY,
            reconcile: (
                rows: readonly Select<Workflow["step"]["table"]>[],
                reconciliation: Reconciliation,
            ) => this.reconcile(workflow, rows, reconciliation, store),
        }));
        if (!this.hasJobs) {
            return stepControllers;
        }

        // add the space job controller when this runner has job handlers
        const jobController: Controller = {
            name: "destack.runner.job",
            table: job.table,
            when: { completedAt: { isNull: true } },
            concurrency: RUN_CONCURRENCY,
            reconcile: (
                rows: readonly Select<typeof job.table>[],
                reconciliation: Reconciliation,
            ) => this.reconcileJob(rows, reconciliation),
        };

        return [...stepControllers, jobController];
    }

    /** Run an open space job once, ending it with its handler's output or failure. */
    async reconcileJob(
        rows: readonly Select<typeof job.table>[],
        reconciliation: Reconciliation,
    ): Promise<void> {
        // take the reconciled job
        const [row] = rows;
        if (row === undefined) {
            return;
        }

        // dispatch the job through the shared execution lifecycle
        const spaceId = schema.identifier("space").parse(row.scope);
        const remote = await this.#machine.connection({ id: installationPackage.id }, spaceId);
        const { environment } = this.#machine;
        await this.#execute({
            id: row.id,
            spaceId,
            functionName: row.function,
            reconciliation,
            run: (name, input) =>
                ObjectRemote.run(remote, job, name, { id: row.id, ...input }, spaceId, environment),
            isOpen: async () => {
                const replicated = await this.#machine.database
                    .snapshot()
                    .read(job.table)
                    .findFirst({ where: { id: row.id } });

                return replicated !== undefined && replicated.completedAt === null;
            },
            work: async (directory, signal) => {
                // refuse an unknown job handler name
                const handler = this.#jobs[row.function];
                if (handler === undefined) {
                    throw MachineError.of(
                        "FUNCTION_NOT_FOUND",
                        `function '${row.function}' not found`,
                    );
                }

                return await handler(row.input, {
                    ...this.#context,
                    machine: this.#machine,
                    scope: spaceId,
                    directory,
                    signal,
                });
            },
        });
    }

    /** Run an open placed step once, ending it with its function's output or failure. */
    async reconcile(
        workflow: RunnerFunction["workflow"],
        rows: readonly Select<Workflow["step"]["table"]>[],
        reconciliation: Reconciliation,
        store: Pick<ObjectStore, "authorizer" | "database" | "waitAccess">,
    ): Promise<void> {
        // take the reconciled step
        const [row] = rows;
        if (row === undefined) {
            return;
        }

        // dispatch the placed step through the shared execution lifecycle
        const spaceId = schema.identifier("space").parse(row.scope);
        const remote = await this.#machine.connection({ id: workflow.package.id }, spaceId);
        const { environment } = this.#machine;
        const callStep = (name: string, input: Record<string, JsonValue>) =>
            ObjectRemote.run(
                remote,
                workflow.step,
                name,
                { id: row.id, ...input },
                spaceId,
                environment,
            );
        await this.#execute({
            id: row.id,
            spaceId,
            functionName: String(row.function),
            reconciliation,
            run: callStep,
            isOpen: async () => {
                const replicated = await this.#machine.database
                    .snapshot()
                    .read(workflow.step.table)
                    .findFirst({ where: { id: row.id } });

                return replicated !== undefined && replicated.completedAt === null;
            },
            work: async (directory, signal) => {
                // refuse a function this workflow lacks
                const work =
                    this.#functions[present(row.function, `the function of step '${row.id}'`)];
                if (work?.workflow !== workflow) {
                    throw MachineError.of(
                        "FUNCTION_NOT_FOUND",
                        `function '${String(row.function)}' not found`,
                    );
                }

                return await work.run(row.input, {
                    ...this.#context,
                    machine: this.#machine,
                    scope: spaceId,
                    directory,
                    signal,
                    call: (call) => callStep("forward", { call: schema.jsonObject().parse(call) }),
                    consent: (subject) => this.#machine.consent(subject, spaceId, store, signal),
                });
            },
        });
    }

    /** Execute a placed step or space job once, ending it with output or failure. */
    async #execute(task: {
        readonly id: string;
        readonly spaceId: Identifier<"space">;
        readonly functionName: string;
        readonly reconciliation: Reconciliation;
        readonly run: (name: string, input: Record<string, JsonValue>) => Promise<JsonValue>;
        readonly isOpen: () => Promise<boolean>;
        readonly work: (directory: string, signal: AbortSignal) => Promise<JsonValue>;
    }): Promise<void> {
        // wait for the writes this work follows
        const replicas = new ReplicaSet(this.#machine.database);
        await replicas.waitAfter(task.reconciliation.after, task.reconciliation.signal);

        // leave work its space ended already, which a lagging replica still shows open
        const current = schema
            .looseObject({ completedAt: schema.number().nullable() })
            .parse(await task.run("get", {}));
        if (current.completedAt !== null) {
            return;
        }

        // run until ended elsewhere, recording output or failure and removing the working directory
        await Reconciliation.runUntil(
            task.reconciliation,
            async () =>
                (await task.isOpen())
                    ? undefined
                    : MachineError.of("STEP_CANCELLED", `step '${task.id}' was cancelled`),
            async (signal) => {
                const directory = this.#context.environment.files.join(this.#directory, task.id);
                try {
                    const output = await task.work(directory, signal);
                    await task.run("complete", { output });
                } catch (error) {
                    // leave aborted work open, and retry work its space refuses
                    if (signal.aborted || CallError.of(error)?.code === "SERVICE_UNAVAILABLE") {
                        throw error;
                    }

                    // record failure telemetry and fail the work in its space
                    const failure = Failure.of(error);
                    const scope = TelemetryScope.of(
                        import.meta.destack.package,
                        this.#context.environment.telemetry,
                    );
                    const attributes = {
                        "destack.step.id": task.id,
                        "destack.space.id": task.spaceId,
                    };

                    // record an undeclared failure with its stack
                    if (!Failure.isDeclared(error)) {
                        scope.captureException(error, {
                            tags: { "destack.step.function": task.functionName },
                            attributes,
                        });
                    }
                    // log a declared failure with its causes
                    else {
                        const causes = Failure.causes(error).slice(1);
                        scope.log.warn("destack.step.failed", {
                            ...attributes,
                            "destack.step.function": task.functionName,
                            "error.type": failure.code,
                            "error.message": failure.message,
                            [SPAN_CAUSE_ATTRIBUTE]: causes.map((each) => each.message),
                        });
                    }
                    await task.run("fail", { failure });
                } finally {
                    await this.#context.environment.files.remove(directory, {
                        recursive: true,
                        force: true,
                    });
                }
            },
        );
    }
}
