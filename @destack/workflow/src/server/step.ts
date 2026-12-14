import {
    AccessContext,
    AccessError,
    Caller,
    Grant,
    principal,
    type PermissionReference,
} from "@destack/access";
import { Machine, machine, type MachineSelector } from "@destack/account/object";
import { t } from "@destack/locale";
import { Condition, eq, type JsonCondition, Namespace, TABLE } from "@destack/db";
import type { Transaction } from "@destack/db/database";
import {
    CallSite,
    MethodCall,
    type ObjectCall,
    ObjectType,
    type Approval,
    approval,
    ApprovalQuorum,
    type ApprovalState,
    CallError,
    grantRequest,
    GrantRequest,
    ObjectError,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { RequestId, ObjectReference, ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { Duration, type Identifier, type JsonValue, present, schema } from "@destack/schema";
import { Failure } from "@destack/error";
import type * as sync from "@destack/sync";
import { recorded } from "../workflow/workflow.ts";
import { WorkflowError } from "../error/index.ts";
import { TelemetryScope } from "@destack/telemetry";
import type {
    ApprovalRequest,
    InvokeOptions,
    PlaceOptions,
    StepRecord,
    Wait,
} from "../step/step.ts";
import type { Job } from "../job/job.ts";
import { job } from "../job/object.ts";
import type { Workflow } from "../workflow/workflow.ts";
import type { Run } from "./run.ts";

/** The ways a step answers: replayed from its record without a span, or taken now in one. */
const STEP_ANSWERS = ["replayed", "taken"] as const;

/** The steps a run traces, each a span `destack.workflow.step.<verb>`. */
type StepVerb = "call" | "query" | "run" | "invoke" | "place";

/** What steps read of their workflow: its name, the types it waits for, its run and step types. */
type WorkflowObjects = Pick<Workflow, "name" | "waits" | "run" | "step">;

/** A run as its steps read it: its workflow's objects, its row and its actor. */
type StepRun = Pick<Run, "row" | "actor"> & { readonly workflow: WorkflowObjects };

/** The interruption of a run's function at a step that waits, with when it wakes. */
export class Suspension extends Error {
    /** When the run wakes, absent while it waits for objects alone. */
    readonly at: number | undefined;
    /** The objects the run waits for, absent while it waits for a time alone. */
    readonly wait: Wait | undefined;

    /** Interrupt at a waiting step. */
    constructor(at: number | undefined, wait: Wait | undefined) {
        super("the run waits");
        this.at = at;
        this.wait = wait;
    }
}

/** The steps a workflow's function takes, each memoised by its name across its run's advances. */
export class Step<Waits extends ObjectType = ObjectType> {
    /** The suspension this advance threw, which the run waits at whatever the code catches. */
    suspension: Suspension | undefined;
    /** The run, of its workflow and acting for its actor. */
    readonly #run: StepRun;
    /** The store the steps act through. */
    readonly #store: ObjectStore;
    /** The caller the run's calls run as. */
    readonly #caller: AccessContext;
    /** The steps recorded before this advance, by name. */
    readonly #recorded: ReadonlyMap<string, StepRecord>;
    /** The names taken in this advance in order, which no two steps share. */
    readonly #taken: string[];
    /** The recorded failures this advance threw again, which a retry would throw the same. */
    readonly #replayed = new Set<unknown>();
    /** The recorded steps' names, by their place in the run. */
    readonly #positions: ReadonlyMap<number, string>;
    /** The spans and durations of the steps. */
    readonly #scope: TelemetryScope;
    /** The steps answered, by whether their record or the work answered them. */
    readonly #steps;

    /** Take a run's steps over its recorded step objects, acting as its actor through a caller. */
    constructor(
        run: StepRun,
        caller: AccessContext,
        store: ObjectStore,
        recordedSteps: readonly StepRecord[],
    ) {
        // take the run, its caller and its steps by name
        this.#run = run;
        this.#taken = [];
        this.#caller = caller;
        this.#store = store;
        this.#recorded = new Map(recordedSteps.map((step) => [step.name, step]));
        this.#positions = new Map(recordedSteps.map((step) => [step.position, step.name]));
        this.#scope = TelemetryScope.of(import.meta.destack.package, store.environment.telemetry);
        this.#steps = this.#scope.metric.counter("destack.workflow.steps", {
            unit: "{step}",
            attributes: { "destack.workflow.step.answer": STEP_ANSWERS },
        });
    }

    /** Run a step in its span, its duration by whether its record answered it. */
    async #trace<Result>(
        verb: StepVerb,
        name: string,
        run: () => Promise<Result>,
    ): Promise<Result> {
        // refuse every step after the advance suspended, as the run waits there whatever the code catches
        if (this.suspension !== undefined) {
            throw this.suspension;
        }

        // run the step, answering a suspension apart, as it pauses the run and fails nothing
        const ran = async (): Promise<{ readonly value: Result } | Suspension> => {
            try {
                return { value: await run() };
            } catch (error) {
                if (error instanceof Suspension) {
                    return error;
                }
                throw error;
            }
        };

        // count the step by how it answers, replaying a recorded one without a span
        const isReplayed = Step.#completed(this.#recorded.get(name)) !== undefined;
        this.#steps.add(1, { "destack.workflow.step.answer": isReplayed ? "replayed" : "taken" });
        const answered = isReplayed
            ? await ran()
            : await this.#scope.span(
                  `destack.workflow.step.${verb}`,
                  { "destack.workflow.step.name": name },
                  ran,
              );

        // keep the suspension a step answers for the rest of the advance
        if (answered instanceof Suspension) {
            this.suspension = answered;
            throw answered;
        }

        return answered.value;
    }

    /** Read the steps a run recorded. */
    static async load(store: ObjectStore, run: StepRun): Promise<StepRecord[]> {
        const table = run.workflow.step.table;

        return await store.database
            .snapshot()
            .read(table)
            .findMany({ where: { parent: { id: run.row.id } } });
    }

    /** Make an object method call once as the run's actor, waiting for any approval it needs. */
    call<Result>(name: string, call: sync.Call<Result>): Promise<Result> {
        return this.#trace("call", name, () => this.#call(name, call));
    }

    /** Answer a recorded call, or one awaiting approval, else make it once and record it. */
    async #call<Result>(name: string, call: sync.Call<Result>): Promise<Result> {
        // answer a recorded call again by its method's output schema, its failure thrown again
        const recordedStep = this.#take(name);
        const completed = Step.#completed(recordedStep);
        if (completed !== undefined) {
            return this.#answer(call, completed);
        }

        // call as the run's actor, or for the delegator once the step's grant request is approved
        const caller =
            recordedStep?.grantRequestId == null
                ? this.#caller
                : await this.#callerOf(recordedStep.grantRequestId);

        // make a served call preparing nothing in one transaction with its step's record, exactly once
        const now = this.#store.clock.now();
        const method = ObjectType.find(this.#store.objects, call)?.method(call.method);
        try {
            if (method !== undefined && method.prepare === undefined) {
                return await this.#store.database.commit(async (transaction) => {
                    const [made] = await this.#store.mutate(
                        caller,
                        { id: RequestId.create(this.#store.environment), calls: [call] },
                        { site: CallSite.store, transaction },
                    );
                    await this.#complete(name, { output: recorded(made) }, transaction);

                    return made;
                });
            }

            // make a preparing call, or one its rows' home runs, under a request its started step derives
            const started = recordedStep?.createdAt ?? now;
            await this.#wait(name, undefined, recordedStep);
            const id = await RequestId.derive(
                started,
                `${this.#run.row.id}:${name}`,
                this.#store.environment.crypto,
            );
            const [made] = await this.#store.mutate(
                caller,
                { id, calls: [call] },
                { site: CallSite.store },
            );
            await this.#complete(name, { output: recorded(made) });

            return made;
        } catch (error) {
            // open a grant request, which suspends the run
            const failed = await this.#open(name, error).catch((refused: unknown) => refused);

            // record a final refusal as the call's answer, and let anything else retry the advance
            if (CallError.refusal(failed) !== undefined) {
                await this.#complete(name, { failure: Failure.of(failed) });
            }

            throw failed;
        }
    }

    /** Build the grant request for a refused call. */
    #requestOf(
        error: unknown,
    ): ObjectCall<typeof grantRequest, { readonly id: string }> | undefined {
        // ask for the sender of the run's calls
        const delegate = Subject.object(Caller.sender(this.#caller));
        const ask = (
            scope: string,
            entry: {
                readonly permission: PermissionReference;
                readonly scope: string;
                readonly objectId?: string;
            },
        ) => ({
            ...grantRequest.in(scope),
            delegate,
            permissions: [entry],
            reason: t`Let a workflow step make its call`,
        });

        // ask the grant's delegator, or the scope for a role
        if (ObjectError.is(error, "APPROVAL_DENIED")) {
            const { delegator, permission, scope, objectId } = error.data;

            return grantRequest.call("create", ask(delegator.id, { permission, scope, objectId }));
        }
        // ask the person to widen their grant
        else if (ObjectError.is(error, "GRANT_DENIED")) {
            const { permission, scope, objectId } = error.data;

            return grantRequest.call(
                "create",
                ask(this.#caller.subject.id, {
                    permission,
                    scope,
                    ...(objectId === null ? {} : { objectId }),
                }),
            );
        }
        // ask the person to sign in again
        else if (AccessError.is(error, "ASSURANCE_UNAUTHENTICATED")) {
            const { permission, scope, objectId, ...stepUp } = error.data;

            return grantRequest.call("create", {
                ...ask(this.#caller.subject.id, {
                    permission,
                    scope,
                    ...(objectId === null ? {} : { objectId }),
                }),
                stepUp,
            });
        } else {
            return undefined;
        }
    }

    /** Open a grant request for a refusal and suspend. */
    async #open(name: string, error: unknown): Promise<unknown> {
        // return other refusals
        const opening = this.#requestOf(error);
        if (opening === undefined) {
            return error;
        }

        // open the grant request at its home, once per refusal
        const existing = await this.#started(name);
        const since = existing?.createdAt ?? this.#store.clock.now();
        const id = await RequestId.derive(
            since,
            `${this.#run.row.id}:${name}:${existing?.grantRequestId ?? ""}`,
            this.#store.environment.crypto,
        );
        const [opened] = await this.#store.mutate(
            this.#caller,
            { id, calls: [opening] },
            { site: CallSite.store },
        );

        // record the step waiting on it
        const values = { grantRequestId: opened.id };
        await this.#store.database.commit((transaction) =>
            this.#record(
                existing === undefined
                    ? this.#run.workflow.step.call("create", {
                          ...this.#run.workflow.step.in(this.#run.row.scope),
                          parent: { id: this.#run.row.id },
                          name,
                          position: this.#position(name),
                          ...values,
                      })
                    : this.#run.workflow.step.call("update", {
                          ...this.#run.workflow.step.target({
                              scope: this.#run.row.scope,
                              id: existing.id,
                          }),
                          ...values,
                      }),
                transaction,
            ),
        );

        // suspend the run until a decision
        throw new Suspension(undefined, this.#waitOn(grantRequest, { id: opened.id }));
    }

    /** Read the caller an approved grant request gives: its delegate acting for its delegator. */
    async #callerOf(grantRequestId: string): Promise<AccessContext> {
        // read the followed grant request
        const snapshot = this.#store.database.snapshot();
        const id = schema.identifier(grantRequest.name).parse(grantRequestId);
        const row = await snapshot.read(grantRequest.table).findFirst({ where: { id } });

        // act for the delegator once approved
        if (row?.state === "approved") {
            const now = this.#store.clock.now();
            const chain = { subject: new GrantRequest(row).delegator, actors: [row.delegate] };
            const caller = await Grant.chain(snapshot, chain, now);

            return AccessContext.of(caller, now);
        }
        // fail once rejected or withdrawn
        else if (row?.state === "rejected" || row?.state === "withdrawn") {
            throw WorkflowError.of(
                "GRANT_REQUEST_DENIED",
                `grant request '${grantRequestId}' is forbidden: was '${row.state}'`,
            );
        }
        // wait while open or not yet followed
        else {
            throw new Suspension(undefined, this.#waitOn(grantRequest, { id: grantRequestId }));
        }
    }

    /** Read an object query method once as the run's actor. */
    query<Result>(name: string, call: sync.Call<Result>): Promise<Result> {
        return this.#trace("query", name, async () => {
            // answer a recorded read again, else read once and record the answer
            const recordedStep = this.#take(name);
            const completed = Step.#completed(recordedStep);
            if (completed !== undefined) {
                return this.#answer(call, completed);
            }
            const result = await this.#store.query(this.#caller, call, CallSite.store);
            await this.#complete(name, { output: recorded(result) });

            return result;
        });
    }

    /** Run local code once, recording its output. */
    run<Output>(
        name: string,
        output: schema.Schema<Output>,
        work: () => Promise<Output>,
    ): Promise<Output> {
        return this.#trace("run", name, async () => {
            // answer recorded output again by its schema, else do the work once and record it
            const completed = Step.#completed(this.#take(name));
            if (completed !== undefined) {
                return output.parse(this.#replay(completed));
            }
            const done = output.parse(await work());
            await this.#complete(name, { output: recorded(done) });

            return done;
        });
    }

    /** Place a declared job on a runner machine and wait for its output. */
    place<Input, Output>(
        name: string,
        placed: Job<Input, Output>,
        options: PlaceOptions<Input>,
    ): Promise<Output> {
        return this.#trace("place", name, async () => {
            // answer a recorded output again by its schema, its failure thrown again
            const recordedStep = this.#take(name);
            const completed = Step.#completed(recordedStep);
            if (completed !== undefined) {
                return placed.output.parse(this.#replay(completed));
            }

            // check an already placed job for completion or timeout
            if (recordedStep?.jobId != null) {
                return await this.#settleJob(name, placed, recordedStep.jobId, recordedStep.wakeAt);
            }

            // resolve the target runner machine and create the job once
            const runner = await this.#resolveRunner(options.machine, placed.runtime);
            const now = this.#store.clock.now();
            const at =
                options.timeout === undefined
                    ? undefined
                    : now + Duration.milliseconds(options.timeout);
            const existing = await this.#started(name);
            const since = existing?.createdAt ?? now;
            const requestId = await RequestId.derive(
                since,
                `${this.#run.row.id}:${name}:job`,
                this.#store.environment.crypto,
            );
            const actor = AccessContext.of(Caller.of(this.#run.row.actor), now);
            const [created] = await this.#store.mutate(
                actor,
                {
                    id: requestId,
                    calls: [
                        job.call("create", {
                            ...job.in(this.#run.row.scope),
                            runner: Subject.object(runner),
                            ...(options.installation === undefined
                                ? {}
                                : { installation: options.installation }),
                            function: placed.name,
                            input: recorded(placed.input.parse(options.input)),
                            actor: this.#run.row.actor,
                        }),
                    ],
                },
                { site: CallSite.store },
            );

            // record the step waiting on the job and suspend until it completes or times out
            const values = {
                jobId: created.id,
                ...(at === undefined ? {} : { wakeAt: at }),
            };
            await this.#store.database.commit((transaction) =>
                this.#record(
                    existing === undefined
                        ? this.#run.workflow.step.call("create", {
                              ...this.#run.workflow.step.in(this.#run.row.scope),
                              parent: { id: this.#run.row.id },
                              name,
                              position: this.#position(name),
                              ...values,
                          })
                        : this.#run.workflow.step.call("update", {
                              ...this.#run.workflow.step.target({
                                  scope: this.#run.row.scope,
                                  id: existing.id,
                              }),
                              ...values,
                          }),
                    transaction,
                ),
            );
            throw new Suspension(at, this.#waitOn(job, { id: created.id }));
        });
    }

    /** Settle a placed job once it ends or passes its timeout, else keep waiting. */
    async #settleJob<Input, Output>(
        name: string,
        placed: Job<Input, Output>,
        jobId: string,
        wakeAt: number | null,
    ): Promise<Output> {
        // read the job row and settle it once completed
        const id = schema.identifier(job.name).parse(jobId);
        const row = await this.#store.database
            .snapshot()
            .read(job.table)
            .findFirst({ where: { id } });
        if (row !== undefined && row.completedAt !== null) {
            if (row.failure !== null) {
                await this.#complete(name, { failure: row.failure });
                const failed = Failure.error(row.failure);
                this.#replayed.add(failed);
                throw failed;
            }

            // record the step output and return it
            const output = row.output ?? null;
            await this.#complete(name, { output });

            return placed.output.parse(output);
        }

        // cancel the job and fail the step once its timeout passes
        if (wakeAt !== null && wakeAt <= this.#store.clock.now()) {
            await this.#cancelJob(name, id);
            const failure = Failure.http("GATEWAY_TIMEOUT", `job '${placed.name}' timed out`);
            await this.#complete(name, { failure });
            const failed = Failure.error(failure);
            this.#replayed.add(failed);
            throw failed;
        }

        // keep waiting until the job ends or the timeout passes
        throw new Suspension(wakeAt ?? undefined, this.#waitOn(job, { id }));
    }

    /** Resolve an explicit machine reference or a MachineSelector against replicated machines. */
    async #resolveRunner(
        target: ObjectReference | MachineSelector,
        runtime: Job["runtime"],
    ): Promise<ObjectReference> {
        // use an explicit machine reference directly
        if ("id" in target && "packageId" in target) {
            return target;
        }

        // select a matching runner machine from the space's replicated machine table
        const machines = await this.#store.database.snapshot().read(machine.table).findMany();
        const selector: MachineSelector = {
            role: "runner",
            ...(runtime === undefined ? {} : { runtime }),
            ...target,
        };
        const [selected] = Machine.select(machines, selector);
        if (selected === undefined) {
            throw WorkflowError.of("RUNNER_NOT_FOUND", "runner machine not found");
        }

        // read the selected machine's identifier
        const machineId = schema.identifier(machine.name).parse(selected.id);

        return principal.machine.reference(Scope.universe.id, machineId);
    }

    /** Cancel an open job when its placing step times out. */
    async #cancelJob(name: string, id: Identifier<"job">): Promise<void> {
        // derive a deterministic request identifier and cancel the open job
        const now = this.#store.clock.now();
        const requestId = await RequestId.derive(
            now,
            `${this.#run.row.id}:${name}:cancel:${id}`,
            this.#store.environment.crypto,
        );
        const actor = AccessContext.of(Caller.of(this.#run.row.actor), now);
        try {
            await this.#store.mutate(
                actor,
                {
                    id: requestId,
                    calls: [job.call("cancel", { ...job.in(this.#run.row.scope), id })],
                },
                { site: CallSite.store },
            );
        } catch (error) {
            // ignore a job that already ended in the race with its timeout
            if (!WorkflowError.is(error, "JOB_BLOCKED")) {
                throw error;
            }
        }
    }

    /** Wait for a duration from the step's first advance. */
    async sleep(name: string, duration: Duration): Promise<void> {
        const at =
            this.#recorded.get(name)?.wakeAt ??
            this.#store.clock.now() + Duration.milliseconds(duration);
        await this.sleepUntil(name, at);
    }

    /** Wait until a time. */
    async sleepUntil(name: string, at: number): Promise<void> {
        // pass a completed sleep, and complete one whose time came
        const recordedStep = this.#take(name);
        if (Step.#completed(recordedStep) !== undefined) {
            return;
        } else if (at <= this.#store.clock.now()) {
            await this.#complete(name, { output: null });

            return;
        }

        // wait until the time
        await this.#wait(name, at, recordedStep);
        throw new Suspension(at, undefined);
    }

    /** Wait for a listing's first object as the run's actor lists it. */
    async waitFor<Item>(
        name: string,
        listing: ObjectCall<Waits, { readonly items: readonly Item[] }>,
        options: { readonly timeout?: Duration } = {},
    ): Promise<Item | undefined> {
        // require a type the workflow declares it waits for
        const wait = this.#waitOn(this.#waited(listing.type), Step.#where(listing));

        // answer a recorded wait again: its listing's first object, or none past its timeout
        const recordedStep = this.#take(name);
        const first = (page: JsonValue): Item | undefined =>
            MethodCall.results(this.#store.objects, [listing], [page])[0].items[0];
        const completed = Step.#completed(recordedStep);
        if (completed !== undefined) {
            const replayed = this.#replay(completed);

            return replayed === null ? undefined : first(replayed);
        }

        // answer the listing's first object, recording its page
        const page = recorded(await this.#store.query(this.#caller, listing, CallSite.store));
        const found = first(page);
        if (found !== undefined) {
            await this.#complete(name, { output: page });

            return found;
        }

        // answer nothing once the timeout passed, else wait for a change of the type or the timeout
        const now = this.#store.clock.now();
        const at =
            recordedStep?.wakeAt ??
            (options.timeout === undefined
                ? undefined
                : now + Duration.milliseconds(options.timeout));
        if (at !== undefined && at <= now) {
            await this.#complete(name, { output: null });

            return undefined;
        }
        await this.#wait(name, at, recordedStep);
        throw new Suspension(at, wait);
    }

    /** Ask approvers to decide on an object, and return the decision, requested past a timeout. */
    async approve(
        name: string,
        subject: ObjectReference,
        request: ApprovalRequest,
        ..._undeclared: typeof approval extends Waits ? [] : [never]
    ): Promise<ApprovalState> {
        // answer a recorded decision again
        const wait = this.#waitOn(approval, { parent: { id: subject.id } });
        const recordedStep = this.#take(name);
        const completed = Step.#completed(recordedStep);
        if (completed !== undefined) {
            return schema
                .enum(["requested", "approved", "rejected"])
                .parse(this.#replay(completed));
        }

        // ask each approver once with the waiting step, asking again those who decided before
        const now = this.#store.clock.now();
        const { approvers, count = 1, timeout } = request;
        ApprovalQuorum.require(count, approvers.length);
        const quorum = new ApprovalQuorum(count);
        const at =
            recordedStep?.wakeAt ??
            (timeout === undefined ? undefined : now + Duration.milliseconds(timeout));
        if (recordedStep === undefined) {
            await this.#store.database.commit(async (transaction) => {
                // ask the new approvers and again those who decided, recording the waiting step
                const asked = await this.#asked(subject, approvers);
                const calls = asked.flatMap(({ approver, row }) =>
                    Step.#ask(subject, approver, row),
                );
                if (calls.length > 0) {
                    await this.#store.mutate(
                        this.#caller,
                        { id: RequestId.create(this.#store.environment), calls },
                        { site: CallSite.store, transaction },
                    );
                }
                await this.#wait(name, at, recordedStep, transaction);
            });
        }

        // answer the approvers' decision, requested once the timeout passed, else wait for approvals
        const decided = quorum.decide(
            (await this.#asked(subject, approvers)).flatMap(({ row }) =>
                row === undefined ? [] : [row],
            ),
        );
        if (decided !== "requested" || (at !== undefined && at <= now)) {
            await this.#complete(name, { output: decided });

            return decided;
        }
        throw new Suspension(at, wait);
    }

    /** Start a run of a workflow the store serves once, and return its output once it ends. */
    invoke<Input, Output>(
        name: string,
        workflow: Workflow<Input, Output> & { readonly run: Waits },
        input: Input,
        options: InvokeOptions = {},
    ): Promise<Output> {
        return this.#trace("invoke", name, () => this.#invoke(name, workflow, input, options));
    }

    /** Answer a recorded child run's output, else start the child once and wait for its end. */
    async #invoke<Input, Output>(
        name: string,
        workflow: Workflow<Input, Output> & { readonly run: Waits },
        input: Input,
        options: InvokeOptions,
    ): Promise<Output> {
        // answer a recorded run's output again
        const waited = this.#waited(workflow.run.typeReference);
        const output = workflow.output;
        const recordedStep = this.#take(name);
        const completed = Step.#completed(recordedStep);
        if (completed !== undefined) {
            return output.parse(this.#replay(completed));
        }

        // start the run as this run's actor under a key the step derives, recording it with the waiting step
        if (recordedStep === undefined) {
            // start it once by its key, recording the child with the waiting step
            const key = `${this.#run.row.id}/${name}`;
            const childId = await this.#store.database.commit(async (transaction) => {
                // start the child as the run's type
                const [started] = await this.#store.mutate(
                    this.#store.as(workflow.run),
                    {
                        id: RequestId.create(this.#store.environment),
                        calls: [workflow.start(input, { key, actor: this.#run.actor })],
                    },
                    { scope: this.#run.row.scope, transaction },
                );
                const child = {
                    run: {
                        ...workflow.run.typeReference,
                        scope: this.#run.row.scope,
                        id: schema.looseObject({ id: schema.string() }).parse(started).id,
                    },
                    onParentClose: options.onParentClose ?? "cancel",
                };
                await this.#wait(name, undefined, recordedStep, transaction, child);

                return child.run.id;
            });
            throw new Suspension(undefined, this.#waitOn(waited, { id: childId }));
        }

        // answer the child run the step recorded once it ends
        const child = present(recordedStep.child, `the child run of step '${name}'`);
        const table = workflow.run.table;
        const [invoked] = await this.#store.database
            .select()
            .from(table)
            .where(eq(table[TABLE].column("id"), child.id));
        const run = present(invoked, `child run ${child.id}`);
        if (run.state === "completed") {
            const answered = present(run.output, `the output of completed run ${run.id}`);
            await this.#complete(name, { output: answered });

            return output.parse(answered);
        } else if (run.state === "failed") {
            const failure = present(run.failure, `the failure of failed run ${run.id}`);
            await this.#complete(name, { failure });
            throw Failure.error(failure);
        } else if (run.state === "cancelled") {
            const failure = Failure.of(
                WorkflowError.of("RUN_CANCELLED", `run '${run.id}' was cancelled`),
            );
            await this.#complete(name, { failure });
            throw Failure.error(failure);
        }
        throw new Suspension(undefined, this.#waitOn(waited, { id: child.id }));
    }

    /** Find a type the workflow declares it waits for, refusing one it does not. */
    #waited(type: sync.ObjectTypeReference): ObjectType {
        // find the declared type by its reference key
        const key = ObjectTypeReference.key(type);
        const waited = this.#run.workflow.waits.find(
            (each) => ObjectTypeReference.key(each.typeReference) === key,
        );
        if (waited === undefined) {
            throw new TypeError(
                `'${this.#run.workflow.name}' waits for '${key}', which it does not declare`,
            );
        }

        return waited;
    }

    /** Wait for a declared type's rows meeting a condition on their fields. */
    #waitOn(type: ObjectType, condition: JsonCondition): Wait {
        // refuse a type the workflow does not declare, and a condition on fields its records lack
        const waited = this.#waited(type.typeReference);
        Condition.resolve(waited.table[TABLE].condition(condition), Namespace.fields(waited.table));

        return { type: ObjectTypeReference.key(waited.typeReference), condition };
    }

    /** Read a listing's condition on its type's rows, every row without one. */
    static #where(listing: sync.Call): JsonCondition {
        const where = listing.input["where"];

        return where === undefined ? {} : Condition.schema.parse(where);
    }

    /** Read each approver's approval of an object, absent for one never asked. */
    async #asked(
        subject: ObjectReference,
        approvers: readonly ObjectReference[],
    ): Promise<{ readonly approver: Subject; readonly row: Approval | undefined }[]> {
        const table = approval.table;
        const records = await this.#store.database
            .snapshot()
            .read(table)
            .findMany({
                where: {
                    parent: { packageId: subject.packageId, type: subject.type, id: subject.id },
                },
            });

        return approvers.map((approver) => ({
            approver,
            row: records.find((row) => Subject.same(row.approver, Subject.parse(approver))),
        }));
    }

    /** Build the call asking an approver: a new approval, or one asking again after a decision. */
    static #ask(
        subject: ObjectReference,
        approver: Subject,
        row: Approval | undefined,
    ): readonly sync.Call[] {
        // ask a new approver
        if (row === undefined) {
            return [
                approval.call("create", {
                    ...approval.in(subject.scope),
                    parent: { packageId: subject.packageId, type: subject.type, id: subject.id },
                    approver: Subject.object(approver),
                }),
            ];
        }
        // ask again an approver who decided
        else if (row.state !== "requested") {
            return [approval.call("request", approval.target(row))];
        }
        // leave a pending approval as it is
        else {
            return [];
        }
    }

    /** Take a step's name for this advance, refusing a repeated name and a replay that diverges. */
    #take(name: string): StepRecord | undefined {
        // refuse a second step of the same name
        if (this.#taken.includes(name)) {
            throw WorkflowError.of(
                "STEP_INVALID",
                `step '${name}' is invalid: run '${this.#run.row.id}' has two steps with this name`,
            );
        }
        this.#taken.push(name);

        // refuse a step at another place than the run recorded, as the function took other steps
        const position = this.#taken.length - 1;
        const recordedStep = this.#recorded.get(name);
        const recordedAt = this.#positions.get(position);
        if (
            (recordedStep !== undefined && recordedStep.position !== position) ||
            (recordedAt !== undefined && recordedAt !== name)
        ) {
            throw WorkflowError.of(
                "RUN_NONDETERMINISTIC_INVALID",
                `step '${name}' is invalid: run '${this.#run.row.id}' recorded '${recordedAt ?? "nothing"}' at this point`,
            );
        }

        return recordedStep;
    }

    /** Answer a recorded call or read again by its method's output, its failure thrown again. */
    #answer<Result>(call: sync.Call<Result>, recordedStep: StepRecord): Result {
        const [result] = MethodCall.results(
            this.#store.objects,
            [call],
            [this.#replay(recordedStep)],
        );

        return result;
    }

    /** Record a step's output or failure as it completes, in a transaction when given. */
    async #complete(
        name: string,
        answer: { readonly output: JsonValue } | { readonly failure: Failure },
        transaction?: Transaction,
    ): Promise<void> {
        // update a waiting or started step, else create the completed one
        const existing = this.#recorded.get(name) ?? (await this.#started(name));
        const values = {
            ...("output" in answer ? { output: answer.output } : { failure: answer.failure }),
            completedAt: this.#store.clock.now(),
        };
        const call =
            existing === undefined
                ? this.#run.workflow.step.call("create", {
                      ...this.#run.workflow.step.in(this.#run.row.scope),
                      parent: { id: this.#run.row.id },
                      name,
                      position: this.#position(name),
                      ...values,
                  })
                : this.#run.workflow.step.call("update", {
                      ...this.#run.workflow.step.target({
                          scope: this.#run.row.scope,
                          id: existing.id,
                      }),
                      ...values,
                  });
        await this.#record(call, transaction);
    }

    /** Record a step waiting until a time or for an object, in a transaction when given. */
    async #wait(
        name: string,
        at: number | undefined,
        existing: StepRecord | undefined,
        transaction?: Transaction,
        child?: { readonly run: ObjectReference; readonly onParentClose: "cancel" | "abandon" },
    ): Promise<void> {
        // record a new wait once
        if (existing !== undefined) {
            return;
        }
        await this.#record(
            this.#run.workflow.step.call("create", {
                ...this.#run.workflow.step.in(this.#run.row.scope),
                parent: { id: this.#run.row.id },
                name,
                position: this.#position(name),
                ...(at === undefined ? {} : { wakeAt: at }),
                ...(child === undefined
                    ? {}
                    : {
                          child: child.run,
                          onParentClose: child.onParentClose,
                      }),
            }),
            transaction,
        );
    }

    /** Write a step record as the store, the run's lease making it the only writer. */
    async #record(call: sync.Call, transaction?: Transaction): Promise<void> {
        await this.#store.mutate(
            this.#store.as(this.#run.workflow.step),
            { id: RequestId.create(this.#store.environment), calls: [call] },
            transaction === undefined ? {} : { transaction },
        );
    }

    /** Read a step this advance started, absent before. */
    async #started(name: string): Promise<StepRecord | undefined> {
        const table = this.#run.workflow.step.table;

        return await this.#store.database
            .snapshot()
            .read(table)
            .findFirst({ where: { parent: { id: this.#run.row.id }, name } });
    }

    /** Read a step's place in its run: the order this advance took it in. */
    #position(name: string): number {
        return this.#taken.indexOf(name);
    }

    /** Read whether a recorded step completed. */
    static #completed(recordedStep: StepRecord | undefined): StepRecord | undefined {
        return recordedStep?.completedAt === null ? undefined : recordedStep;
    }

    /** Report whether an error is a recorded failure this advance threw again. */
    isReplayed(error: unknown): boolean {
        return this.#replayed.has(error);
    }

    /** Answer a recorded step: its output, or its final failure thrown again and remembered. */
    #replay(recordedStep: StepRecord): JsonValue {
        if (recordedStep.failure !== null) {
            const failed = Failure.error(recordedStep.failure);
            this.#replayed.add(failed);
            throw failed;
        }

        return recordedStep.output;
    }
}
