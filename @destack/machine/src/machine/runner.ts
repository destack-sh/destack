import { principal } from "@destack/access";
import { assignment, placement } from "@destack/account/object";
import type { LocalGitEnvironment } from "@destack/git/local";
import type { Select } from "@destack/db";
import { type Controller, Reconciliation } from "@destack/db/database";
import { Failure } from "@destack/error";
import { SPAN_CAUSE_ATTRIBUTE } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { CallError, ObjectRemote, type RowShape, Shape } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { type Identifier, type JsonValue, schema } from "@destack/schema";
import { ReplicaSet, Scope, Subject } from "@destack/sync";
import type * as sync from "@destack/sync";
import { job } from "@destack/workflow";
import workflowPackage from "@destack/workflow/package";
import type { Machine } from "./machine.ts";
import { MachineError } from "../error/index.ts";
import type { Builder } from "../computer/build.ts";

/** The placed jobs this machine runs at once, two beside a laptop's other work. */
const RUN_CONCURRENCY = 2;

/** What a placed job handler runs with on this machine. */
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
    /** Make one call as the job's actor, through the job's space. */
    readonly call: (call: sync.Call) => Promise<JsonValue>;
    /** Refuse the job's work for a subject who does not operate the machine. */
    readonly consent: (subject: Subject) => Promise<void>;
    /** The signal stopping the handler once its job ended elsewhere. */
    readonly signal: AbortSignal;
}

/** A handler running a space job by name, from its input to its output. */
export type JobHandler = (input: JsonValue, context: JobContext) => Promise<JsonValue>;

/** The machine's runner: it follows jobs placed on it and runs each by name. */
export class MachineRunner {
    /** The machine whose replicas list the jobs. */
    readonly #machine: Machine;
    /** The handlers the space jobs run, by name. */
    readonly #jobs: Readonly<Record<string, JobHandler>>;
    /** What the handlers run with, apart from the job's own call, directory and signal. */
    readonly #context: Pick<JobContext, "builder" | "environment">;
    /** The directory of the handlers' working directories. */
    readonly #directory: string;

    /** The builder compiling on this machine. */
    get builder(): Builder {
        return this.#context.builder;
    }

    /** Whether the runner handles space jobs. */
    get hasJobs(): boolean {
        return Object.keys(this.#jobs).length > 0;
    }

    /** Run the jobs a machine replicates through the handlers it has. */
    constructor(
        machine: Machine,
        jobs: Readonly<Record<string, JobHandler>>,
        context: Pick<JobContext, "builder" | "environment">,
        directory: string,
    ) {
        // set the machine, the job handlers, their context and their directory
        this.#machine = machine;
        this.#jobs = jobs;
        this.#context = context;
        this.#directory = directory;
    }

    /** Follow jobs placed on a machine, in the spaces it serves or has work in. */
    static shapes(machineId: Identifier<"machine">, includeJobs = true): RowShape[] {
        // skip shapes when this machine handles no jobs
        if (!includeJobs) {
            return [];
        }
        const runner = Subject.object(principal.machine.reference(Scope.universe.id, machineId));
        const queries = [job.query({ scopes: "every", where: { runner } })];

        return [
            // follow the jobs in each space the machine serves
            Shape.per(placement, {
                parameters: async () => undefined,
                where: () => ({ machine: { id: machineId } }),
                shape: async (row) => ({ scope: row.space.id, queries }),
            }),
            // follow the jobs in the space of each placement the machine has work in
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

    /** Build the controller running open placed jobs, two at once. */
    controllers(store: Pick<ObjectStore, "authorizer" | "database" | "waitAccess">): Controller[] {
        // return no controllers when this runner has no job handlers
        if (!this.hasJobs) {
            return [];
        }

        return [
            {
                name: "destack.runner.job",
                table: job.table,
                when: { completedAt: { isNull: true } },
                concurrency: RUN_CONCURRENCY,
                reconcile: (
                    rows: readonly Select<typeof job.table>[],
                    reconciliation: Reconciliation,
                ) => this.reconcile(rows, reconciliation, store),
            },
        ];
    }

    /** Run an open placed job once, ending it with its handler's output or failure. */
    async reconcile(
        rows: readonly Select<typeof job.table>[],
        reconciliation: Reconciliation,
        store: Pick<ObjectStore, "authorizer" | "database" | "waitAccess">,
    ): Promise<void> {
        // take the reconciled job
        const [row] = rows;
        if (row === undefined) {
            return;
        }

        // wait for the writes this job follows and skip one its space already ended
        const spaceId = schema.identifier("space").parse(row.scope);
        const remote = await this.#machine.connection({ id: workflowPackage.id }, spaceId);
        const { environment } = this.#machine;
        const callJob = (name: string, input: Record<string, JsonValue>) =>
            ObjectRemote.run(remote, job, name, { id: row.id, ...input }, spaceId, environment);
        const replicas = new ReplicaSet(this.#machine.database);
        await replicas.waitAfter(reconciliation.after, reconciliation.signal);
        const current = schema
            .looseObject({ completedAt: schema.number().nullable() })
            .parse(await callJob("get", {}));
        if (current.completedAt !== null) {
            return;
        }

        // run until ended elsewhere, recording output or failure and removing the working directory
        await Reconciliation.runUntil(
            reconciliation,
            async () => {
                const replicated = await this.#machine.database
                    .snapshot()
                    .read(job.table)
                    .findFirst({ where: { id: row.id } });

                return replicated !== undefined && replicated.completedAt === null
                    ? undefined
                    : MachineError.of("STEP_CANCELLED", `job '${row.id}' was cancelled`);
            },
            async (signal) => {
                const directory = this.#context.environment.files.join(this.#directory, row.id);
                try {
                    // refuse an unknown job handler name
                    const handler = this.#jobs[row.function];
                    if (handler === undefined) {
                        throw MachineError.of(
                            "FUNCTION_NOT_FOUND",
                            `function '${row.function}' not found`,
                        );
                    }
                    const output = await handler(row.input, {
                        ...this.#context,
                        machine: this.#machine,
                        scope: spaceId,
                        directory,
                        signal,
                        call: (call) =>
                            callJob("forward", { call: schema.jsonObject().parse(call) }),
                        consent: (subject) =>
                            this.#machine.consent(subject, spaceId, store, signal),
                    });
                    await callJob("complete", { output });
                } catch (error) {
                    // leave aborted jobs open, and retry jobs whose space is unavailable
                    if (signal.aborted || CallError.of(error)?.code === "SERVICE_UNAVAILABLE") {
                        throw error;
                    }

                    // record failure telemetry and fail the job in its space
                    const failure = Failure.of(error);
                    const scope = TelemetryScope.of(
                        import.meta.destack.package,
                        this.#context.environment.telemetry,
                    );
                    const attributes = {
                        "destack.step.id": row.id,
                        "destack.space.id": spaceId,
                    };

                    // record an undeclared failure with its stack
                    if (!Failure.isDeclared(error)) {
                        scope.captureException(error, {
                            tags: { "destack.step.function": row.function },
                            attributes,
                        });
                    }
                    // log a declared failure with its causes
                    else {
                        const causes = Failure.causes(error).slice(1);
                        scope.log.warn("destack.step.failed", {
                            ...attributes,
                            "destack.step.function": row.function,
                            "error.type": failure.code,
                            "error.message": failure.message,
                            [SPAN_CAUSE_ATTRIBUTE]: causes.map((each) => each.message),
                        });
                    }
                    await callJob("fail", { failure });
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
