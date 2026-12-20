import { AccessContext, AccessError, Attribution, Caller, Grant, principal } from "@destack/access";
import { Lease, LEASE_MILLISECONDS, type SelectRecord } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import {
    Limits,
    type MethodCall,
    type MethodCallOf,
    type NextOf,
    type ObjectReconciliation,
    type ObjectType,
    CallError,
    ObjectError,
} from "@destack/object";
import { RetryPolicy } from "@destack/environment";
import { canonicalize, Duration, present, schema } from "@destack/schema";
import { type Call, ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { Failure } from "@destack/error";
import type { ObjectStore } from "@destack/object/server";
import type { RunContext } from "../step/step.ts";
import { Step, Suspension } from "./step.ts";
import { recorded, type RunType, type WaitOf, type Workflow } from "../workflow/workflow.ts";
import { WorkflowError } from "../error/index.ts";
import { job } from "../job/object.ts";
import { TelemetryScope } from "@destack/telemetry";
import { type EndedState, LIVE_STATES, ENDED_STATES } from "../run/run.ts";

/** The milliseconds in a second, as OpenTelemetry records durations in seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** A run of a workflow: its state, input, attempts and wake times, advanced step by step. */
export class Run<Input = unknown, Output = unknown, Waits extends ObjectType = ObjectType> {
    /** The workflow the run belongs to. */
    readonly workflow: Workflow<Input, Output, Waits>;
    /** The run's row. */
    readonly row: SelectRecord<RunType["table"]>;

    /** Read a run of a workflow from its row. */
    constructor(workflow: Workflow<Input, Output, Waits>, row: SelectRecord<RunType["table"]>) {
        this.workflow = workflow;
        this.row = row;
    }

    /** The principal the run acts for. */
    get actor(): Subject {
        return this.row.actor;
    }

    /** The run's row as the workflow's run calls target it. */
    get target() {
        return this.workflow.run.target({ id: this.row.id, scope: this.row.scope });
    }

    /** Wait until the run ends, answering it as it ended. */
    async ended(
        database: DatabaseConnection,
        signal: AbortSignal,
    ): Promise<Run<Input, Output, Waits>> {
        // read the run again on each commit until it is in an ended state
        let ended: Run<Input, Output, Waits> | undefined;
        await database.log.waitUntil(async () => {
            // read the run, answering it once ended
            const row = await database
                .snapshot()
                .read(this.workflow.run.table)
                .findFirst({ where: { id: this.row.id } });
            const read = new Run(this.workflow, present(row, `run ${this.row.id}`));
            ended = ENDED_STATES.some((state) => state === read.row.state) ? read : undefined;

            return ended !== undefined;
        }, signal);

        return present(ended, `the end of run ${this.row.id}`);
    }

    /** Create a run, answering its key's live run or replacing it before it began. */
    static async create<Input, Output, Waits extends ObjectType>(
        workflow: Workflow<Input, Output, Waits>,
        context: MethodCallOf<RunType, "create">,
        next: NextOf<RunType, "create">,
    ): Promise<Run["row"]> {
        // find the live run of the key
        const creation = context.input;
        const { key } = creation;
        const [live] =
            key === undefined || key === null
                ? []
                : await context.read(workflow.run).findMany({
                      where: {
                          scope: schema.identifier("space").parse(context.scope),
                          key,
                          state: { in: [...LIVE_STATES] },
                      },
                  });

        // replace the input and start of a live run that has not begun
        const isBegun = live !== undefined && live.startedAt !== null;
        if (live !== undefined && creation.mode === "replace" && !isBegun) {
            const [replaced] = await context.mutate(context.self, [
                workflow.run.call("replace", {
                    ...workflow.run.target(live),
                    input: creation.input,
                    wakeAt: creation.wakeAt ?? null,
                }),
            ]);

            return replaced;
        }
        // refuse replacing a live run that has begun
        else if (live !== undefined && creation.mode === "replace") {
            throw WorkflowError.of(
                "RUN_BLOCKED",
                `cannot replace run '${live.id}' of key '${creation.key}': has begun`,
            );
        }
        // answer the live run of the key
        else if (live !== undefined) {
            return live;
        }

        // create the run, timing out a timeout after now
        const timeout = workflow.timeout;
        const deadline =
            timeout === undefined ? {} : { deadline: context.now + Duration.milliseconds(timeout) };

        return next(context.with({ input: { ...context.input, ...deadline } }));
    }

    /** Run the run again from a step, forgetting that step and every later one. */
    async reset(context: MethodCallOf<RunType, "reset">): Promise<{ readonly forgotten: number }> {
        // find the step the run starts again at
        const { step: name } = context.input;
        const [from] = await context
            .read(this.workflow.step)
            .findMany({ where: { parent: { id: this.row.id }, name } });
        if (from === undefined) {
            throw WorkflowError.of(
                "STEP_NOT_FOUND",
                `step '${name}' of run '${this.row.id}' not found`,
            );
        }

        // forget the step and every later one, and make the run due again from its first attempt
        const later = await context
            .read(this.workflow.step)
            .findMany({ where: { parent: { id: this.row.id }, position: { gte: from.position } } });
        const target = this.target;
        await context.mutate(context.self, [
            ...later.map((row) =>
                this.workflow.step.call("delete", this.workflow.step.target(row)),
            ),
            this.workflow.run.call("restart", {
                ...target,
                attempts: 0,
                wakeAt: null,
                failure: null,
                output: null,
                waitType: null,
                waitCondition: null,
            }),
        ]);

        return { forgotten: later.length };
    }

    /** End a run through a transition, cancelling in the same call the children ending with it. */
    static async end<Input, Output, Waits extends ObjectType, Ended>(
        workflow: Workflow<Input, Output, Waits>,
        context: Pick<MethodCall, "read" | "objects" | "mutate" | "self" | "now" | "environment">,
        target: Run["row"],
        state: EndedState,
        next: () => Promise<Ended>,
    ): Promise<Ended> {
        // end the run, counting it by the state it ends in, with its time since it began
        const ended = await next();
        Run.#count(context, target, state);

        // cancel its live children that end with it, and end the steps placed on runners
        const closing = await new Run(workflow, target).close(context);
        if (closing.length > 0) {
            await context.mutate(context.self, closing);
        }

        return ended;
    }

    /** Record a run ending by the state it ends in, with its time since it was created. */
    static #count(
        context: Pick<MethodCall, "now" | "environment">,
        target: Run["row"],
        state: EndedState,
    ): void {
        // record its time since it was created, the duration's count counting the runs by state
        const seconds = (context.now - target.createdAt) / MILLISECONDS_PER_SECOND;
        TelemetryScope.of(import.meta.destack.package, context.environment.telemetry)
            .metric.histogram("destack.workflow.run.duration", {
                unit: "s",
                attributes: { "destack.workflow.run.state": ENDED_STATES },
            })
            .record(seconds, { "destack.workflow.run.state": state });
    }

    /** Build the calls cancelling the run's live children and failing its open placed steps. */
    async close(context: Pick<MethodCall, "read" | "objects" | "now">): Promise<Call[]> {
        // read the run's steps
        const { step: stepType } = this.workflow;
        const steps = await context.read(this.workflow.step.table).findMany({
            where: { parent: { id: this.row.id } },
        });

        // cancel each step still open on its runner, and cancel its open job
        const placed: Call[] = [];
        for (const each of steps) {
            if (each.jobId === null || each.completedAt !== null) {
                continue;
            }
            placed.push(
                stepType.call("update", {
                    ...stepType.target({ scope: this.row.scope, id: each.id }),
                    failure: Failure.of(
                        WorkflowError.of("RUN_CANCELLED", `step '${each.name}' was cancelled`),
                    ),
                    completedAt: context.now,
                }),
            );
            const open = await context.read(job.table).findFirst({
                where: { id: schema.identifier(job.name).parse(each.jobId) },
            });
            if (open !== undefined && open.completedAt === null) {
                placed.push(job.call("cancel", { ...job.in(this.row.scope), id: open.id }));
            }
        }

        // read the children of the run's invoke steps that end with it
        const children = steps.flatMap((step) =>
            step.onParentClose === "cancel"
                ? [present(step.child, `the child run of step '${step.name}'`)]
                : [],
        );

        // cancel each child while it is live
        const calls: Call[] = [...placed];
        for (const child of children) {
            const key = ObjectTypeReference.key(child);
            const type = present(
                context.objects.find((each) => ObjectTypeReference.key(each.typeReference) === key),
                `the child run type ${key}`,
            );
            const live = await context.read(type.table).findMany({
                where: { id: child.id, state: { in: [...LIVE_STATES] } },
            });
            const target = type.target({ scope: this.row.scope, id: child.id });
            calls.push(...live.map(() => type.call("cancel", target)));
        }

        return calls;
    }

    /** Read the caller the run calls as: its serving code, or for others within their grant. */
    async caller(store: ObjectStore, now: number): Promise<AccessContext> {
        // call as the code serving the run when it is the actor
        const self = store.as(this.workflow.run, now);
        if (Subject.same(self.subject, this.actor)) {
            return self;
        }

        // call for the actor whose change started the run, within what its space lets it do for such actors
        const { cause } = this.row;
        if (cause !== null) {
            return AccessContext.of(await this.#invoked(store, cause, self.subject, now), now);
        }

        // call as an agent of the code serving the run, for its owner
        if (principal.agent.is(this.actor)) {
            return AccessContext.of(await this.#agent(store, self.subject, now), now);
        }

        // call for its space or a user as the code serving the run, within their live grant to it
        const parties = { delegator: this.actor, delegate: self.subject };
        const caller = await Grant.act(store.database.snapshot(), parties, now);

        return AccessContext.of(caller, now);
    }

    /** Act as the run's agent for its owner, through the owner's consent and the binding. */
    async #agent(store: ObjectStore, installation: Subject, now: number): Promise<Caller> {
        // read the agent's owner from its row
        const snapshot = store.database.snapshot();
        const agent = this.actor;
        const type = store.requireType(principal.agent.typeReference);
        const row = present(
            await snapshot.read(type.table).findFirst({ where: { id: agent.id } }),
            `agent '${agent.id}'`,
        );
        const owner = Subject.parse(row["owner"]);

        return Grant.chain(snapshot, { subject: owner, actors: [installation, agent] }, now);
    }

    /** Act for the actor of the run's cause, under the space's grant to act for actors. */
    async #invoked(
        store: ObjectStore,
        cause: string,
        delegate: Subject,
        now: number,
    ): Promise<Caller> {
        // require the log to attribute the cause to the run's actor
        const attributed = (await store.database.log.actors([cause])).get(cause);
        const attribution = attributed === undefined ? undefined : Attribution.parse(attributed);
        if (attribution === undefined || !Subject.same(attribution.subject, this.actor)) {
            throw AccessError.of(
                "GRANT_DENIED",
                `${this.actor.type} '${this.actor.id}' is forbidden: transaction '${cause}' was not its change`,
            );
        }

        // act within the space's grant to the code serving the run for the actors whose changes invoke it
        const space = principal.space.reference(Scope.universe.id, delegate.scope);
        const snapshot = store.database.snapshot();
        const granted = await Grant.find(snapshot, { delegator: space, delegate }, now, "actors");
        if (granted === undefined) {
            throw AccessError.of(
                "GRANT_DENIED",
                `${this.actor.type} '${this.actor.id}' is forbidden: missing grant for ${delegate.type} '${delegate.id}' to act for the space`,
            );
        }

        return Grant.caller({ subject: this.actor, actors: [delegate] }, [granted], now);
    }

    /** Advance the run to its next wait, output, retry or failure, answering when it wakes. */
    advance(
        code: (step: Step<WaitOf<Waits>>, input: Input, context: RunContext) => Promise<Output>,
        reconciliation: ObjectReconciliation,
    ): Promise<void> {
        // pass a run sleeping until later without a span, unless its deadline passed
        const { now } = reconciliation;
        const isLate = this.row.deadline !== null && this.row.deadline <= now;
        const isSleeping =
            this.row.wakeAt !== null && this.row.wakeAt > now && this.row.waitType === null;
        if (isSleeping && !isLate) {
            return Promise.resolve();
        }

        // advance it in its span
        const { telemetry } = reconciliation.store.environment;
        const attributes = {
            "destack.workflow.name": this.workflow.name,
            "destack.workflow.run.id": this.row.id,
        };

        return TelemetryScope.of(import.meta.destack.package, telemetry).span(
            "destack.workflow.advance",
            attributes,
            () => this.#advance(code, reconciliation),
        );
    }

    /** Fail a run past its deadline, else take its start and slot and run its steps. */
    async #advance(
        code: (step: Step<WaitOf<Waits>>, input: Input, context: RunContext) => Promise<Output>,
        reconciliation: ObjectReconciliation,
    ): Promise<void> {
        // fail a run past its deadline
        const { now, database } = reconciliation;
        const { target } = this;
        if (this.row.deadline !== null && this.row.deadline <= now) {
            const failure = Failure.of(
                WorkflowError.of("RUN_EXHAUSTED", `run '${this.row.id}' exceeds its deadline`),
            );
            await this.#transition(
                reconciliation,
                this.workflow.run.call("fail", { ...target, failure }),
            );
            await this.#releaseSlot(database);

            return;
        }

        // take a start of the workflow's rate once per run, delaying a limited one
        if (this.row.startedAt === null) {
            const limited = await this.#takeStart(database, now);
            if (limited !== undefined) {
                await this.#transition(
                    reconciliation,
                    this.workflow.run.call("delay", {
                        waitType: null,
                        waitCondition: null,
                        ...target,
                        attempts: this.row.attempts,
                        wakeAt: this.#due(now + limited),
                        failure: this.row.failure,
                    }),
                );

                return;
            }
            const isBegun = await this.#transition(
                reconciliation,
                this.workflow.run.call("begin", { ...target, startedAt: now }),
            );
            if (!isBegun) {
                return;
            }
        }

        // take a concurrency slot while advancing, delaying the run until one frees
        const slot = await this.#takeSlot(database, now);
        if (slot !== undefined && slot.kind === "busy") {
            await this.#transition(
                reconciliation,
                this.workflow.run.call("delay", {
                    waitType: null,
                    waitCondition: null,
                    ...target,
                    attempts: this.row.attempts,
                    wakeAt: this.#due(slot.lapsesAt),
                    failure: this.row.failure,
                }),
            );

            return;
        }

        // advance the run while renewing its slot
        const renewing = new AbortController();
        const renewal =
            slot === undefined
                ? Promise.resolve(undefined)
                : this.#renewSlot(reconciliation, renewing.signal);
        let isEnded: boolean;
        try {
            isEnded = await this.#runSteps(code, reconciliation);
        } finally {
            renewing.abort();
        }

        // release the slot after the advance, or at the run's end for a run keeping it until then
        const renewalFailure = await renewal;
        const isKept = this.workflow.limits.concurrency?.until === "end";
        if (slot !== undefined && (!isKept || isEnded)) {
            await this.#releaseSlot(database);
        }

        // fail with a renewal's failure while the run goes on
        if (renewalFailure !== undefined && !isEnded) {
            throw renewalFailure;
        }
    }

    /** Run the workflow's function once over the run's recorded steps, settling what it did. */
    async #runSteps(
        code: (step: Step<WaitOf<Waits>>, input: Input, context: RunContext) => Promise<Output>,
        reconciliation: ObjectReconciliation,
    ): Promise<boolean> {
        // replay the run's recorded steps and take the rest, acting as its actor while its grant lasts
        const { store, now } = reconciliation;
        const { target } = this;
        try {
            const steps = new Step<WaitOf<Waits>>(
                this,
                await this.caller(store, now),
                store,
                await Step.load(store, this),
            );
            const input = this.workflow.input.parse(this.row.input);
            const context = { id: this.row.id, scope: this.row.scope, actor: this.actor };
            const output = await code(steps, input, context).catch((error: unknown) => {
                // wait at the advance's suspension, even where the code caught it and failed otherwise, and end at a replayed failure
                throw (
                    steps.suspension ??
                    (steps.isReplayed(error) ? new ReplayedFailure(error) : error)
                );
            });
            if (steps.suspension !== undefined) {
                throw steps.suspension;
            }

            // complete the run with its output
            const completed = this.workflow.run.call("complete", {
                ...target,
                output: recorded(this.workflow.output.parse(output)),
            });
            await this.#transition(reconciliation, completed);

            return true;
        } catch (error) {
            // wait at a waiting step until its time, or for its type's writes, unless the run waits so already
            if (error instanceof Suspension) {
                const wakeAt = this.#due(error.at ?? null);
                const waitType = error.wait?.type ?? null;
                const waitCondition = error.wait?.condition ?? null;
                if (
                    this.row.state === "waiting" &&
                    this.row.wakeAt === wakeAt &&
                    this.row.waitType === waitType &&
                    canonicalize(this.row.waitCondition) === canonicalize(waitCondition)
                ) {
                    return false;
                }
                const waited = this.workflow.run.call("wait", {
                    ...target,
                    waitType,
                    waitCondition,
                    wakeAt,
                });
                const isWaiting = await this.#transition(reconciliation, waited);

                return !isWaiting;
            }
            // fail on a final refusal, a step's recorded failure as it is, or an input or output its schema refuses
            else if (
                CallError.refusal(error) !== undefined ||
                error instanceof ReplayedFailure ||
                error instanceof schema.Error
            ) {
                const final = error instanceof ReplayedFailure ? error.cause : error;
                const failed = this.workflow.run.call("fail", {
                    ...target,
                    failure: Failure.of(final),
                });
                await this.#transition(reconciliation, failed);

                return true;
            }
            // retry another failure after its backoff while attempts remain, else fail with it
            else {
                const attempts = this.row.attempts + 1;
                const failure = Failure.of(error);
                if (RetryPolicy.isRetried(this.workflow.retries, attempts)) {
                    const drawn = RetryPolicy.draw(`${this.row.id} ${attempts}`);
                    const wakeAt = this.#due(
                        now + RetryPolicy.interval(this.workflow.retries, attempts, () => drawn),
                    );
                    const delayed = this.workflow.run.call("delay", {
                        waitType: null,
                        waitCondition: null,
                        ...target,
                        attempts,
                        wakeAt,
                        failure,
                    });
                    const isDelayed = await this.#transition(reconciliation, delayed);

                    return !isDelayed;
                }
                await this.#transition(
                    reconciliation,
                    this.workflow.run.call("fail", { ...target, failure }),
                );

                return true;
            }
        }
    }

    /** Apply one of the run's transitions, false once another transition moved it first. */
    async #transition(reconciliation: ObjectReconciliation, call: Call): Promise<boolean> {
        try {
            await reconciliation.mutate([call]);

            return true;
        } catch (error) {
            // take a refused transition as the run moved on, rethrowing anything else
            if (ObjectError.is(error, "TRANSITION_BLOCKED")) {
                return false;
            }
            throw error;
        }
    }

    /** Take a start token of the workflow's rate, answering the wait of a limited start. */
    async #takeStart(database: DatabaseConnection, now: number): Promise<number | undefined> {
        // take a token when the workflow limits its starts
        const { rate } = this.workflow.limits;

        return rate === undefined
            ? undefined
            : await Limits.take(database, this.#limitName, this.#limitKey, rate, now);
    }

    /** Take or renew a concurrency slot for the run, absent when the workflow limits none. */
    async #takeSlot(database: DatabaseConnection, now: number) {
        // take a slot when the workflow limits how many runs advance at once
        const { concurrency } = this.workflow.limits;

        return concurrency === undefined
            ? undefined
            : await Lease.acquire(database, {
                  name: this.#limitName,
                  key: this.#limitKey,
                  holder: this.row.id,
                  duration: LEASE_MILLISECONDS,
                  now,
                  slots: concurrency.slots,
              });
    }

    /** Renew the run's slot a third into its lease until the advance ends, answering a failure. */
    async #renewSlot(
        reconciliation: ObjectReconciliation,
        signal: AbortSignal,
    ): Promise<Error | undefined> {
        // renew until the advance ends, stopping at the first failure
        const clock = reconciliation.store.clock;
        try {
            for (;;) {
                await clock.sleep(LEASE_MILLISECONDS / 3, signal);
                await this.#takeSlot(reconciliation.database, clock.now());
            }
        } catch (error) {
            // end on the advance
            return error === signal.reason ? undefined : Failure.error(Failure.of(error));
        }
    }

    /** Release the run's concurrency slot. */
    async #releaseSlot(database: DatabaseConnection): Promise<void> {
        if (this.workflow.limits.concurrency !== undefined) {
            await Lease.release(database, { holder: this.row.id, name: this.#limitName });
        }
    }

    /** Cap the time the run wakes at at its deadline, the deadline when it waits for no time. */
    #due(at: number | null): number | null {
        const { deadline } = this.row;
        if (deadline === null) {
            return at;
        }

        return at === null ? deadline : Math.min(at, deadline);
    }

    /** The name of the limits of the workflow's runs. */
    get #limitName(): string {
        return `workflow:${this.workflow.package.name}/${this.workflow.name}`;
    }

    /** Whose limit the run counts against: its scope's, its actor's or an input value's. */
    get #limitKey(): string {
        return Limits.key(this.workflow.limits.key, {
            scope: this.row.scope,
            caller: this.actor,
            input: this.row.input,
        });
    }
}

/** A recorded step failure the run's code threw again, which ends the run instead of retrying. */
class ReplayedFailure extends Error {
    /** Wrap the replayed failure. */
    constructor(cause: unknown) {
        super("a step's recorded failure ended the run", { cause });
    }
}
