import { Observable } from "../client/observable.ts";
import { type Table, TABLE } from "@destack/db";
import type { DatabaseConnection, RowChange } from "@destack/db/database";
import { Caller } from "@destack/access";
import { Failure } from "@destack/error";
import { Backoff, Outage, RetryPolicy, Telemetry } from "@destack/environment";
import type { Subject } from "@destack/sync";
import { canonicalize, found, JsonValue, nth, present, schema, Uuid } from "@destack/schema";
import * as sync from "@destack/sync";
import * as dataflow from "@destack/sync/dataflow";
import { Branch, BranchType } from "../branch/index.ts";
import { CallError } from "../error/call.ts";
import { Replay } from "../audit/replay.ts";
import type { StoredStep } from "../method/step.ts";
import { ObjectType } from "../object/object.ts";
import { PUSH_MUTATIONS, type PushResult } from "../replica/replica.ts";
import { Signer } from "../replica/remote.ts";
import type { ObjectStore } from "./store.ts";
import { TelemetryScope } from "@destack/telemetry";

/** Milliseconds per second: the clock reads milliseconds, and durations record seconds. */
const MILLISECONDS = 1000;

/** The failed pushes in a row past which a change is failing, about seven seconds of retries. */
const LASTING_FAILURES = 3;

/** The refusals no retry passes: of a sign-in, a grant or a sender, or of a push over its limit. */
const FINAL_REFUSALS: ReadonlySet<string> = new Set([
    "ASSURANCE_UNAUTHENTICATED",
    "GRANT_DENIED",
    "SENDER_DENIED",
    "VIEW_GRANT_DENIED",
    "INSTALLATION_NOT_FOUND",
    "BODY_SIZE_INVALID",
]);

/** How long a home may block its changes before the outbox reports it: an hour. */
const BLOCKED_MILLISECONDS = 3_600_000;

/** The default retry of transient failures: a second, doubling, at most a minute. */
const RETRY = RetryPolicy.of({ maximumInterval: 60_000 });

/** The method kinds with predictions that read only their object's and parent's tables. */
const STANDARD_KINDS: ReadonlySet<string> = new Set([
    "create",
    "createMany",
    "update",
    "updateMany",
    "delete",
    "deleteMany",
]);

/** The results of a queued mutation's calls, in call order. */
const MUTATION_RESULTS = schema.array(schema.json());

/** A waiter for a queued mutation's outcome. */
interface OutcomeWaiter {
    /** Settle with the outcome. */
    readonly resolve: (outcome: dataflow.MutationState) => void;
    /** Fail once the outbox closes first. */
    readonly reject: (error: Error) => void;
}

/** A party queueing mutations here, such as a tab: its listeners and the outcomes none took yet. */
interface Party {
    /** The listeners of the party's outcomes, one of which takes each. */
    readonly listeners: Set<(outcomes: readonly sync.MutationOutcome[]) => void>;
    /** The outcomes no listener took yet, handed to the next one. */
    held: sync.MutationOutcome[];
    /** The listeners of the party's confirmed mutation ids, for relays to forward. */
    readonly confirmations: Set<(mutations: readonly string[]) => void>;
    /** The confirmed mutation ids no listener took yet, handed to the next one. */
    heldConfirmations: string[];
}

/** How a store's owner tunes its outbox and reacts to its outcomes. */
export interface OutboxOptions {
    /** The branch types among the followed ones, absent for a node without branches. */
    readonly branch?: BranchType;
    /** The most mutations one push sends, the home's most by default. */
    readonly mutations?: number;
    /** How transient push failures retry, over the defaults. */
    readonly retry?: Partial<RetryPolicy>;
    /** Take an executed mutation's results, such as for undo. */
    readonly executed?: (
        database: DatabaseConnection,
        id: string,
        value: JsonValue,
    ) => Promise<void>;
    /** Drop what rejected mutations left in a transaction, such as their undo entries. */
    readonly rejected?: (transaction: DatabaseConnection, ids: readonly string[]) => Promise<void>;
    /** Wait until a party listening for outcomes closes, such as a tab, keeping it until then. */
    readonly closed?: (origin: string, signal: AbortSignal) => Promise<void>;
}

/** A store's writes of rows homed elsewhere: predicted, queued and pushed until settled. */
export class Outbox {
    /** What the replicas show over their homes' rows: the queued mutations and the branch. */
    readonly prediction: dataflow.Prediction;
    /** The outbox's identifier, by which its nodes count its waiting mutations once. */
    readonly id: string;
    /** The store predicting and recording the mutations. */
    readonly #store: ObjectStore;
    /** How the store's owner tunes the outbox and reacts to outcomes. */
    readonly #options: OutboxOptions;
    /** The most mutations one push sends. */
    readonly #mutations: number;
    /** How transient push failures retry. */
    readonly #retry: RetryPolicy;
    /** The outbox's captures and spans, on the store's telemetry. */
    readonly #instruments: TelemetryScope;
    /** The seconds from queueing a waited mutation to its settlement or rejection. */
    readonly #confirms;
    /** Aborts the outcome waits once the outbox closes. */
    readonly #closing = new AbortController();
    /** The waiters for each queued mutation's outcome, by its identifier. */
    readonly #waiting = new Map<string, OutcomeWaiter[]>();
    /** Mutations in flight in #push, marked settled if confirmed before #record finishes. */
    readonly #pushing = new Map<string, "pushing" | "settled">();
    /** The mutations a queueing receiver took, whose outcomes arrive on its pages. */
    readonly #queuedAt = new Set<string>();
    /** The parties that listened here and did not close yet, by origin. */
    readonly #parties = new Map<string, Party>();
    /** The results the home answered each executed mutation, until its waiters read them. */
    readonly #results = new Map<string, JsonValue>();
    /** The steps of the requests each queued undo reverses, by the undo's mutation. */
    readonly undos = new Map<string, ReadonlyMap<string, readonly StoredStep[]>>();
    /** The waiting calls of each mutation, by identifier. */
    readonly #unsent = new Map<string, readonly sync.Call[]>();
    /** How many mutations wait for their homes, followed while the outbox pushes. */
    readonly waiting = new Observable<number>(0);
    /** The mutations their homes refused, followed while the outbox pushes until dismissed. */
    readonly refusals = new Observable<readonly sync.Refusal[]>([]);
    /** The mutation whose pushes keep failing, null while none does. */
    readonly failing = new Observable<sync.Refusal | null>(null);
    /** The failed pushes of each home since it last answered: how long, the waits, the last reason. */
    readonly #outages = new Map<
        string,
        {
            readonly outage: Outage;
            readonly backoff: Backoff;
            readonly reason: string | undefined;
        }
    >();
    /** The mutations whose homes do not know their calls yet, with the identifiers they write. */
    readonly #unknown = new Map<string, readonly string[]>();
    /** What the failing mutation waits for: its home, or itself where its home does not know it. */
    #failingKey: string | undefined;
    /** The failing mutation the person discards, with who waits for it. */
    #discarding: { readonly id: string; readonly done: PromiseWithResolvers<void> } | undefined;

    /** Queue a store's writes of rows homed elsewhere, pushing them to their homes. */
    constructor(store: ObjectStore, options: OutboxOptions = {}) {
        // refuse a push larger than a home takes
        const mutations = options.mutations ?? PUSH_MUTATIONS;
        if (!Number.isInteger(mutations) || mutations < 1 || mutations > PUSH_MUTATIONS) {
            throw new TypeError(`a push needs 1 to ${PUSH_MUTATIONS} mutations`);
        }
        this.id = Uuid.v7(store.environment);
        this.#store = store;
        this.#options = options;
        this.#mutations = mutations;
        this.#retry = { ...RETRY, ...options.retry };
        this.#instruments = TelemetryScope.of(
            import.meta.destack.package,
            store.environment.telemetry,
        );
        this.#confirms = this.#instruments.metric.histogram("destack.mutation.confirm.duration", {
            unit: "s",
            attributes: { "destack.mutation.outcome": ["settled", "rejected"] },
        });

        // predict over the followed durable types' tables, with the branch checked out over them
        const tables = () =>
            store.replicated
                .filter((object) => object.storage === "durable")
                .map((object) => object.table);
        const { branch } = options;
        this.prediction = new dataflow.Prediction({
            tables,
            predict: (transaction, pending) => this.#predict(transaction, pending),
            reads: (call) => this.#reads(call, tables()),
            onEvent: (event) => this.#onPrediction(event),
            ...(branch === undefined ? {} : { branches: this.#branches(branch) }),
        });
    }

    /** Predict and queue a mutation once for a party, which a push then sends toward its home. */
    async queue(
        mutation: { readonly id: string; readonly calls: readonly sync.Call[] },
        origin: string,
        actor: Subject | undefined,
    ): Promise<void> {
        // predict and queue a mutation not queued already, as the principal with its groups at the home
        const { database } = this.#store;
        const states = await this.prediction.outcomes(database, [mutation.id]);
        if (found(states, mutation.id).kind === "settled") {
            await this.#instruments.span(
                "destack.mutation.predict",
                { "destack.mutation.calls": mutation.calls.length },
                async () => {
                    await this.prediction.predict(
                        database,
                        mutation.id,
                        origin,
                        async (transaction) => {
                            // predict it as the principal with its groups at the mutation's home
                            const home = this.#home(nth(mutation.calls, 0));
                            const caller = await this.#store.callerContext(home, transaction);
                            const { changes } = await this.#store.predict(
                                transaction,
                                mutation,
                                caller,
                                { position: 0 },
                            );

                            return {
                                kind: "add",
                                calls: mutation.calls,
                                result: undefined,
                                changes,
                            };
                        },
                        { isMainLine: true, actor },
                    );
                },
            );
        }
    }

    /** Wait for a queued mutation to end at its home, answering its calls' results. */
    async results(id: string): Promise<readonly unknown[]> {
        const value = await this.outcome(id);

        return MUTATION_RESULTS.parse(present(value, `the results of mutation '${id}'`));
    }

    /** Take how the homes ended the mutations this node queued at its device. */
    async receive(outcomes: readonly sync.MutationOutcome[]): Promise<void> {
        // record the results and run the owner's reactions in one transaction
        const { database } = this.#store;
        const arrived = outcomes.filter((each) => this.#queuedAt.has(each.id));
        await database.transaction(async (transaction) => {
            for (const { id, outcome } of arrived) {
                if ("value" in outcome) {
                    this.#results.set(id, outcome.value);
                    await this.#options.executed?.(transaction, id, outcome.value);
                } else {
                    await this.#options.rejected?.(transaction, [id]);
                }
            }
        });

        // settle the waiters, leaving the mutations to the settle loop no longer
        for (const { id, outcome } of arrived) {
            this.#queuedAt.delete(id);
            this.#end(
                id,
                "value" in outcome
                    ? { kind: "settled" }
                    : { kind: "rejected", error: outcome.error },
            );
        }
    }

    /** End a mutation's waiters with its outcome, recording how long it took from its queueing. */
    #end(id: string, outcome: dataflow.MutationState): void {
        // skip if already ended by another path
        const waiters = this.#waiting.get(id);
        if (waiters === undefined) {
            return;
        }
        this.#waiting.delete(id);

        // record the time from queueing to the outcome
        const seconds = (this.#store.clock.now() - Uuid.time(id)) / MILLISECONDS;
        this.#confirms.record(seconds, {
            "destack.mutation.outcome": outcome.kind === "rejected" ? "rejected" : "settled",
        });

        // end the waiters
        for (const waiter of waiters) {
            waiter.resolve(outcome);
        }
    }

    /** Listen to how the homes end the mutations a party queued here, until the returned stop. */
    listen(
        origin: string,
        listener: (outcomes: readonly sync.MutationOutcome[]) => void,
    ): (unsent: readonly sync.MutationOutcome[]) => void {
        // know a new party until it closes
        let party = this.#parties.get(origin);
        if (party === undefined) {
            party = {
                listeners: new Set(),
                held: [],
                confirmations: new Set(),
                heldConfirmations: [],
            };
            this.#parties.set(origin, party);
            this.#close(origin);
        }

        // listen, handing over what arrived while none listened
        party.listeners.add(listener);
        const held = party.held;
        party.held = [];
        if (held.length > 0) {
            listener(held);
        }

        // stop listening, handing the outcomes the listener could not send to the party again
        const listening = party;

        return (unsent) => {
            listening.listeners.delete(listener);
            this.#deliver(origin, unsent);
        };
    }

    /** Listen to the confirmed mutation ids for a party, until the returned stop. */
    listenConfirmations(
        origin: string,
        listener: (mutations: readonly string[]) => void,
    ): (unsent: readonly string[]) => void {
        // know a new party until it closes
        let party = this.#parties.get(origin);
        if (party === undefined) {
            party = {
                listeners: new Set(),
                held: [],
                confirmations: new Set(),
                heldConfirmations: [],
            };
            this.#parties.set(origin, party);
            this.#close(origin);
        }

        // listen, handing over what arrived while none listened
        party.confirmations.add(listener);
        const held = party.heldConfirmations;
        party.heldConfirmations = [];
        if (held.length > 0) {
            listener(held);
        }

        // stop listening, holding any unsent ids for the next listener
        const listening = party;

        return (unsent) => {
            listening.confirmations.delete(listener);
            if (unsent.length > 0) {
                this.#deliverConfirmations(origin, unsent);
            }
        };
    }

    /** Forward confirmed mutation ids grouped by origin to listening downstream streams. */
    confirm(origins: ReadonlyMap<string, readonly string[]>): void {
        for (const [origin, ids] of origins) {
            this.#deliverConfirmations(origin, ids);
        }
    }

    /** Hand confirmed mutation ids to one listener of their party, else hold them. */
    #deliverConfirmations(origin: string, ids: readonly string[]): void {
        const party = this.#parties.get(origin);
        const [listener] = party?.confirmations ?? [];
        if (party === undefined || ids.length === 0) {
            return;
        } else if (listener !== undefined) {
            listener(ids);
        } else {
            party.heldConfirmations.push(...ids);
        }
    }

    /** Forget a party and the outcomes held for it once it closes. */
    #close(origin: string): void {
        const signal = this.#closing.signal;
        this.#options.closed?.(origin, signal).then(
            () => this.#parties.delete(origin),
            (error: unknown) => {
                if (!signal.aborted) {
                    this.#instruments.captureException(error, { isEscaped: true });
                }
            },
        );
    }

    /** Hand outcomes to one listener of their party, holding them while none listens. */
    #deliver(origin: string, outcomes: readonly sync.MutationOutcome[]): void {
        // hand them to a listener, else hold them for a party not closed yet
        const party = this.#parties.get(origin);
        const [listener] = party?.listeners ?? [];
        if (party === undefined || outcomes.length === 0) {
            return;
        } else if (listener !== undefined) {
            listener(outcomes);
        } else {
            party.held.push(...outcomes);
        }
    }

    /** Read the party a subject's queued mutations belong to, the anonymous one for none. */
    static origin(subject: Subject | undefined): string {
        return canonicalize(subject ?? null);
    }

    /** Push the queued mutations until aborted, keeping waiting and refusal signals current. */
    async push(signal: AbortSignal): Promise<void> {
        // load any persisted waiting or refused mutations
        await this.#refresh();

        // push until aborted, outside the starter's span
        const { telemetry } = this.#store.environment;
        try {
            await Telemetry.detach(telemetry, () => this.#push(signal));
        } finally {
            // fail a discard the pushes no longer come to
            this.#outages.clear();
            this.#unknown.clear();
            this.#failingKey = undefined;
            if (this.failing.value !== null && !this.#closing.signal.aborted) {
                this.failing.set(null);
            }
            this.#discarding?.done.reject(
                new DOMException("the outbox stopped before it dropped the change", "AbortError"),
            );
            this.#discarding = undefined;
        }
        signal.throwIfAborted();
    }

    /** Update waiting and refusal signals from a prediction lifecycle event. */
    #onPrediction(event: dataflow.PredictionEvent): void {
        // append a newly queued mutation
        if (event.kind === "added") {
            if (!this.#unsent.has(event.id)) {
                this.#unsent.set(event.id, event.calls);
                this.#count();
            }
        }
        // drop an acknowledged mutation from the waiting list
        else if (event.kind === "acknowledged") {
            if (this.#unsent.delete(event.id)) {
                this.#count();
            }
        }
        // drop settled mutations from waiting and resolve local waiters
        else if (event.kind === "settled") {
            const left = event.ids.filter((id) => this.#unsent.delete(id));
            if (left.length > 0) {
                this.#count();
            }
            for (const id of event.ids) {
                if (this.#pushing.has(id)) {
                    this.#pushing.set(id, "settled");
                } else if (this.#waiting.has(id) && !this.#queuedAt.has(id)) {
                    this.#end(id, { kind: "settled" });
                }
            }
        }
        // reload waiting mutations after an epoch reset evicted executed ones
        else {
            void this.#refresh().catch((error: unknown) => {
                if (!this.#closing.signal.aborted) {
                    this.#instruments.captureException(error, { isEscaped: true });
                }
            });
        }
    }

    /** Wait until the mutations queued now for a home no longer wait for it. */
    async drained(home: string, signal: AbortSignal): Promise<void> {
        const pending = await this.prediction.pending(this.#store.database);
        for (const entry of pending) {
            if (this.#home(nth(entry.calls, 0)) === home) {
                await this.left(entry.id, signal);
            }
        }
    }

    /** Wait until a mutation no longer waits for its home. */
    async left(id: string, signal: AbortSignal): Promise<void> {
        await this.waiting.until(() => !this.#unsent.has(id), signal);
    }

    /** Tell how many mutations wait, after each change of them. */
    #count(): void {
        const { size } = this.#unsent;
        this.#instruments.log.debug("destack.outbox.counted", { "destack.outbox.waiting": size });
        this.waiting.set(size);
    }

    /** Count the waiting mutations except background work, by the types served now. */
    unsaved(): number {
        const isBackground = (call: sync.Call): boolean => {
            const type = this.#store.typeOf(call);

            return (
                type?.hasMethod(call.method) === true &&
                type.method(call.method).isBackground === true
            );
        };

        return [...this.#unsent.values()].filter((calls) => !calls.every(isBackground)).length;
    }

    /** Read persisted waiting and refused mutations into their signals. */
    async #refresh(): Promise<void> {
        // read the waiting ones first, as one refused meanwhile then counts in both
        const { database } = this.#store;
        const waiting = await this.prediction.pending(database);
        const refusals = await this.prediction.refused(database);
        const current = this.refusals.value;
        const isSameRefused =
            refusals.length === current.length &&
            refusals.every((refusal, index) => refusal.id === current[index]?.id);
        if (!isSameRefused) {
            this.#instruments.log.debug("destack.outbox.listed", {
                "destack.outbox.refusals": refusals.length,
            });
            this.refusals.set(refusals);
        }

        // list the waiting mutations, as one can replace another
        const isSameWaiting =
            waiting.length === this.#unsent.size && waiting.every(({ id }) => this.#unsent.has(id));
        if (!isSameWaiting) {
            this.#unsent.clear();
            for (const { id, calls } of waiting) {
                this.#unsent.set(id, calls);
            }
            this.#count();
        }
    }

    /** Remove a refused or a failing mutation once its person dismisses it. */
    async dismiss(id: string): Promise<void> {
        // let the pushes drop a failing one between two attempts
        if (this.failing.value?.id === id) {
            this.#discarding ??= { id, done: Promise.withResolvers() };
            this.#wake();
            await this.#discarding.done.promise;
        }

        // remove the refused one
        await this.prediction.dismiss(this.#store.database, id);
        await this.#refresh();
    }

    /** Push a failing mutation again at once, or the calls of those refused alike as new ones. */
    async retry(id: string, origin: string): Promise<void> {
        // wake the push that waits to try again
        const refusals = this.refusals.value;
        const refused = refusals.find((each) => each.id === id);
        if (refused === undefined) {
            this.#wake();

            return;
        }

        // queue the calls anew in order, as the home replays its answer to a refused mutation
        const key = Outbox.#refusalKey(refused);
        for (const each of refusals.filter((other) => Outbox.#refusalKey(other) === key)) {
            const next = sync.RequestId.create(this.#store.environment);
            await this.queue({ id: next, calls: each.calls }, origin, each.actor);
            await this.dismiss(each.id);
        }
    }

    /** Key why a home refused a mutation: the reason with what it requires. */
    static #refusalKey({ error }: sync.Refusal): string {
        return canonicalize([error.code, error.reason ?? null, error.data ?? null]);
    }

    /** End the waits of the homes whose pushes fail, for their next attempts at once. */
    #wake(): void {
        for (const { backoff } of this.#outages.values()) {
            backoff.wake();
        }
    }

    /** Push the queued mutations until aborted, retrying transient failures. */
    async #push(signal: AbortSignal): Promise<void> {
        // push as this node's log
        const { database } = this.#store;
        const origin = (await database.log.position()).log;
        while (!signal.aborted) {
            // claim the next pending mutations that are ready
            const claimed = await this.prediction.next(database, signal, {
                limit: this.#mutations,
                isReady: (entry) => {
                    // pass over a mutation without a readable scope
                    if (!this.#hasScopes(entry)) {
                        return false;
                    }

                    // pass over one that waits, or whose home does
                    const scope = this.#home(nth(this.#pushed(entry).calls, 0));
                    const isWaiting = [scope, entry.id].some(
                        (key) => this.#outages.get(key)?.backoff.isWaiting === true,
                    );

                    return !isWaiting && !this.#follows(entry);
                },
            });

            // push the leading ones of one home, one alone after a failure, and release the others
            const leaders = this.#leading(claimed);
            const { home } = leaders;
            const isAlone =
                this.#outages.has(home) || this.#unknown.has(nth(leaders.mutations, 0).id);
            const end = leaders.mutations.findIndex(({ id }) => this.#unknown.has(id));
            const limit = isAlone ? 1 : end === -1 ? undefined : end;
            const mutations = leaders.mutations.slice(0, limit);
            const pushed = new Set(mutations.map((entry) => entry.id));
            const pending = claimed.filter((entry) => pushed.has(entry.id));
            this.prediction.release(
                claimed.filter((entry) => !pushed.has(entry.id)).map((entry) => entry.id),
            );
            const written = new Map<string, readonly string[]>(
                pending.flatMap((entry) =>
                    entry.tables === undefined ? [] : [[entry.id, entry.tables] as const],
                ),
            );
            const edits = new Set(
                pending.flatMap((entry) => (entry.branch === undefined ? [] : [entry.id])),
            );
            const origins = new Map(pending.map((entry) => [entry.id, entry.origin]));

            // refuse a failing mutation its person discards
            const leading = nth(mutations, 0);
            const discarded = this.#discarding;
            const { value: failing } = this.failing;
            const isDiscarded = discarded !== undefined && failing?.id === discarded.id;
            if (isDiscarded && leading.id === discarded.id) {
                await this.#refuse([leading.id], failing.error, origins);
                this.#forget([home, leading.id]);
                this.#discarding = undefined;
                discarded.done.resolve();
                continue;
            }
            // end a discard of a mutation that passed meanwhile
            else if (discarded !== undefined && !isDiscarded) {
                this.#discarding = undefined;
                discarded.done.resolve();
            }
            for (const entry of mutations) {
                this.#pushing.set(entry.id, "pushing");
            }
            let [isRouted, isAnswered] = [false, false];
            try {
                const { remote, chain } = present(
                    await this.#store.remoteOf(nth(nth(mutations, 0).calls, 0)),
                    `the remote reaching '${home}'`,
                );
                isRouted = true;
                await this.#instruments.span(
                    "destack.outbox.push",
                    {
                        "destack.outbox.mutations": mutations.length,
                        "destack.outbox.calls": mutations.flatMap((each) =>
                            each.calls.map((call) => `${call.type.type}.${call.method}`),
                        ),
                    },
                    async () => {
                        // push them as the installation that queued them
                        const signer = await this.#signer(home, leaders.actor);
                        const result = await remote.push(
                            home,
                            {
                                mutations,
                                chain,
                                origin,
                                isQueued: true,
                                ...(signer === undefined ? {} : { signer }),
                            },
                            signal,
                        );

                        // record the home's answer
                        isAnswered = true;
                        await this.#record(result, edits, { home, written, origins });
                    },
                    { kind: "client" },
                );
                this.#recover([home, ...pushed]);
            } catch (error) {
                // read the failure and whether a retry passes it
                const failure = CallError.of(error);
                const refusal = failure === undefined ? undefined : Failure.of(failure);
                const isRefused =
                    isRouted && refusal !== undefined && FINAL_REFUSALS.has(refusal.reason);
                // stop on abort
                if (signal.aborted) {
                    throw signal.reason;
                }
                // release the mutations and fail loudly on a local error after the home's answer
                else if (isAnswered) {
                    this.prediction.release(mutations.map((each) => each.id));
                    throw error;
                }
                // reject them on a refusal no retry passes, and keep them on any other,
                //  as the home answers each change it decides on by itself
                else if (refusal !== undefined && isRefused) {
                    await this.#refuse(
                        mutations.map((each) => each.id),
                        refusal,
                        origins,
                    );
                    this.#recover([home, ...pushed]);
                    continue;
                }

                // refuse calls that no page shows once their home keeps failing on them
                const isFault = refusal?.code === "INTERNAL_SERVER_ERROR";
                const failures = this.#outages.get(home)?.outage.failures ?? 0;
                if (isFault && failures + 1 >= LASTING_FAILURES && !this.#isShown(leading)) {
                    await this.#refuse([leading.id], refusal, origins);
                    this.#forget([home, leading.id]);
                    continue;
                }

                // let a mutation wait alone where its home does not know its calls
                const isUnknown = mutations.length === 1 && failure?.code === "BAD_REQUEST";
                const key = isUnknown ? leading.id : home;
                if (isUnknown) {
                    this.#recover([home]);
                    this.#unknown.set(leading.id, Outbox.#written(leading));
                }

                // release claimed mutations, and let them or their home wait apart from the others
                this.prediction.release(mutations.map((each) => each.id));
                this.#suspend(key, leading, error, signal);
            } finally {
                for (const entry of mutations) {
                    this.#pushing.delete(entry.id);
                }
            }
        }
        signal.throwIfAborted();
    }

    /** Report whether a page shows what a mutation does before its home answers. */
    #isShown({ calls }: sync.Mutation): boolean {
        return calls.some((call) => this.#store.isPredicted(call));
    }

    /** Read the identifiers of the objects a mutation's calls write. */
    static #written({ calls }: sync.Mutation): readonly string[] {
        return calls.flatMap(({ input }) => {
            const { id = null, ids = null, items = null } = input;
            const listed = [ids, items].flatMap((each) => (JsonValue.isArray(each) ? each : []));

            return [id, ...listed].flatMap((each) => {
                const own = JsonValue.isObject(each) ? each["id"] : each;

                return typeof own === "string" ? [own] : [];
            });
        });
    }

    /** Report whether a mutation's calls use an object of another one its home does not know. */
    #follows(mutation: sync.Mutation): boolean {
        const calls = this.#unknown.size === 0 ? "" : canonicalize(mutation.calls);

        return [...this.#unknown].some(
            ([id, written]) => id !== mutation.id && written.some((each) => calls.includes(each)),
        );
    }

    /** Let a home or a mutation whose push failed wait, telling of a lasting failure. */
    #suspend(key: string, leading: sync.Mutation, error: unknown, signal: AbortSignal): void {
        // warn of each new reason, except a conflict
        const failure = Failure.of(error);
        const earlier = this.#outages.get(key);
        const reason = failure.code === "CONFLICT" ? earlier?.reason : failure.reason;
        if (reason !== earlier?.reason) {
            this.#instruments.captureException(error, { level: "warn" });
        }

        // count the failure, drawing the waits from the request that failed first
        const { clock, environment } = this.#store;
        const { outage, backoff } = earlier ?? {
            outage: new Outage(clock, BLOCKED_MILLISECONDS),
            backoff: new Backoff(this.#retry, clock, environment.network, (failures) =>
                RetryPolicy.draw(`${leading.id} ${failures}`),
            ),
        };
        this.#outages.set(key, { outage, backoff, reason });
        backoff.fail();
        const isBlocked = outage.fail();

        // tell of a change that keeps failing, one at a time
        const isLasting = outage.failures >= LASTING_FAILURES;
        if (isLasting && [undefined, key].includes(this.#failingKey)) {
            this.#failingKey = key;
            this.failing.set({ id: leading.id, calls: [...leading.calls], error: failure });
        }

        // report once that a home blocks its changes for long, as nobody else may see it
        if (isBlocked) {
            const home = this.#home(nth(leading.calls, 0));
            this.#instruments.captureException(
                new Error(`the changes for '${home}' are blocked: ${failure.message}`),
                {
                    level: CallError.level(failure),
                    attributes: {
                        "destack.outbox.home": home,
                        "destack.outbox.waiting": this.waiting.value,
                        "destack.mutation.id": leading.id,
                        ...Failure.attributes(failure),
                    },
                },
            );
        }

        // push again after the wait, which ends with the outbox
        backoff.wait(signal).then(
            () => this.prediction.wake(),
            (failed: unknown) => {
                if (!signal.aborted) {
                    globalThis.reportError(failed);
                }
            },
        );
    }

    /** Log that homes and mutations answer again, and forget their failures. */
    #recover(keys: readonly string[]): void {
        // log the recovery from a logged failure
        for (const key of keys) {
            const earlier = this.#outages.get(key);
            if (earlier?.reason !== undefined) {
                this.#instruments.log.info("destack.outbox.recovered", {
                    "destack.outbox.key": key,
                    "destack.outbox.failures": earlier.outage.failures,
                });
            }
        }

        this.#forget(keys);
    }

    /** Forget the failures of homes and mutations. */
    #forget(keys: readonly string[]): void {
        for (const key of keys) {
            this.#outages.delete(key);
            this.#unknown.delete(key);
            if (this.#failingKey === key) {
                this.#failingKey = undefined;
                this.failing.set(null);
            }
        }
    }

    /** Wait for a mutation's outcome, answering what its home answered or its rejection. */
    async outcome(id: string): Promise<JsonValue | undefined> {
        // fail immediately if the outbox is already closed
        if (this.#closing.signal.aborted) {
            throw this.#closing.signal.reason;
        }

        // register the waiter and check once if the mutation may have already ended before this call
        const outcome = await new Promise<dataflow.MutationState>((resolve, reject) => {
            this.#waiting.set(id, [...(this.#waiting.get(id) ?? []), { resolve, reject }]);
            if (!this.#unsent.has(id) && !this.#queuedAt.has(id) && !this.#pushing.has(id)) {
                void this.prediction
                    .outcomes(this.#store.database, [id])
                    .then((outcomes) => {
                        if (this.#queuedAt.has(id) || this.#pushing.has(id)) {
                            return;
                        }
                        const state = found(outcomes, id);
                        if (state.kind === "settled" || state.kind === "rejected") {
                            this.#end(id, state);
                        }
                    })
                    .catch((error: unknown) => {
                        const failure = error instanceof Error ? error : new Error(String(error));
                        for (const waiter of this.#waiting.get(id) ?? []) {
                            waiter.reject(failure);
                        }
                        this.#waiting.delete(id);
                    });
            }
        });

        // throw a rejection, which stays in the outbox until dismissed, else answer what the home answered
        if (outcome.kind === "rejected") {
            throw Failure.error(outcome.error);
        }
        const results = this.#results.get(id);
        this.#results.delete(id);

        return results;
    }

    /** Close the outbox, failing any pending outcome waits. */
    async close(): Promise<void> {
        // abort and reject every pending outcome waiter
        const error = new DOMException(
            "the outbox closed before its mutations settled",
            "AbortError",
        );
        this.#closing.abort(error);
        for (const { reject } of [...this.#waiting.values()].flat()) {
            reject(error);
        }
        this.#waiting.clear();
    }

    /** Predict a queued mutation again, leaving one its home refuses for good. */
    async #predict(
        transaction: DatabaseConnection,
        pending: sync.Mutation,
    ): Promise<readonly RowChange[]> {
        // predict nothing without a readable scope
        if (!this.#hasScopes(pending)) {
            return [];
        }

        try {
            let changes: readonly RowChange[] = [];
            await transaction.transaction(async (savepoint) => {
                // read the mutation's home as the principal with its groups there
                const home = this.#home(nth(pending.calls, 0));
                const caller = await this.#store.callerContext(home, savepoint);

                // replay an undo with the steps of the requests the undo reverses
                const requests = this.undos.get(pending.id);
                ({ changes } = await this.#store.predict(savepoint, pending, caller, {
                    position: 0,
                    ...(requests === undefined ? {} : { requests }),
                }));
            });

            return changes;
        } catch (error) {
            // fail loudly on anything but a refusal the replay foresees
            const failure = Replay.failure(error);
            if (failure === undefined) {
                throw error;
            }

            // log the refusal, and predict nothing in its place
            this.#instruments.log.warn("destack.outbox.refused", {
                "destack.mutation.id": pending.id,
                "destack.error.reason": failure.error.reason,
                "destack.error.message": failure.error.message,
            });

            return [];
        }
    }

    /** List the tables a call's prediction may read, by SQL name. */
    #reads(call: sync.Call, tables: readonly Table[]): readonly string[] {
        // read nothing for a missing type or method, which predicts nothing
        const object = ObjectType.find(this.#store.replicated, call);
        if (object?.hasMethod(call.method) !== true) {
            return [];
        }

        // read the type's and parent's tables for a standard method, else every predicted table
        const parent = object.parent?.object;
        const isStandard = STANDARD_KINDS.has(object.method(call.method).kind) && parent !== "any";
        const read = isStandard
            ? [object.table, ...(parent === undefined ? [] : [parent.table])]
            : tables;

        return read.map((table) => table[TABLE].sqlName);
    }

    /** Read the home a call runs at: the scope its type reads it in. */
    #home(call: sync.Call): string {
        return this.#type(call).readScope(call.method, call.input);
    }

    /** Report whether the scope of every call of a mutation is readable by its followed type. */
    #hasScopes({ calls }: Pick<sync.Mutation, "calls">): boolean {
        const { replicated } = this.#store;

        return calls.every(
            (call) => ObjectType.find(replicated, call)?.hasScope(call.method, call.input) === true,
        );
    }

    /** Find a call's followed type. */
    #type(call: sync.Call): ObjectType {
        return present(
            ObjectType.find(this.#store.replicated, call),
            `the followed type of '${call.type.type}'`,
        );
    }

    /** Wrap a queued mutation as pushed: a branch's edits as one call to the branch. */
    #pushed(entry: sync.Mutation & { readonly branch?: string }): sync.Mutation {
        // push a main-line mutation as it is, refusing a branch edit without branch types
        const types = this.#options.branch;
        if (entry.branch === undefined) {
            return { id: entry.id, calls: entry.calls };
        } else if (types === undefined) {
            throw new TypeError("an outbox without branch types cannot push a branch edit");
        }

        // append the edits to the branch in the scope they act in
        const field = types.object.route.field;
        const home = this.#home(nth(entry.calls, 0));
        const push = types.object.call("push", {
            id: entry.branch,
            calls: entry.calls,
            ...(field === undefined ? {} : { [field]: home }),
        });

        return { id: entry.id, calls: [push] };
    }

    /** Check branches out over the replicas: rows, openness and applied edits. */
    #branches(types: BranchType): dataflow.BranchSource {
        const branches = types.object.table;
        const objects = this.#store.replicated;

        return {
            tables: [branches[TABLE].sqlName, types.change.table[TABLE].sqlName],
            isOpen: async (transaction, id) => {
                const row = await transaction
                    .snapshot()
                    .read(branches)
                    .findFirst({ where: { id } });

                return row === undefined || BranchType.record(row).state === "open";
            },
            apply: (transaction, id) =>
                new Branch(types, transaction.snapshot(), id).apply(transaction, objects),
        };
    }

    /** Sign a push as the installation acting for the person, absent for the outbox's own. */
    async #signer(home: string, actor: Subject | undefined): Promise<Signer | undefined> {
        if (actor === undefined) {
            return undefined;
        }
        const { subject } = await this.#store.callerContext(home);

        return Signer.of(Caller.onBehalfOf(present(subject, "the person changing"), actor));
    }

    /** Take the leading mutations of the first one's home and actor that fit one message. */
    #leading(
        claimed: readonly (sync.Mutation & {
            readonly actor?: Subject;
            readonly branch?: string;
        })[],
    ): {
        readonly home: string;
        readonly actor: Subject | undefined;
        readonly mutations: sync.Mutation[];
    } {
        // read each mutation's home from its first call
        const pushed = claimed.map((entry) => this.#pushed(entry));
        const homes = pushed.map((entry) => this.#home(nth(entry.calls, 0)));
        const home = nth(homes, 0);
        const { actor } = nth(claimed, 0);

        // take the first, and the next ones of its home and actor up to a message
        let bytes = 0;
        const end = pushed.findIndex((mutation, index) => {
            bytes += JsonValue.bytes(mutation);

            return (
                homes[index] !== home ||
                !sync.Subject.same(actor, nth(claimed, index).actor) ||
                (index > 0 && bytes > sync.PAGE_BYTES)
            );
        });

        return { home, actor, mutations: pushed.slice(0, end === -1 ? pushed.length : end) };
    }

    /** Record a push's outcomes and queued mutations, then publish the outcomes by party. */
    async #record(
        result: PushResult,
        edits: ReadonlySet<string>,
        pushed: {
            readonly home: string;
            readonly written: ReadonlyMap<string, readonly string[]>;
            readonly origins: ReadonlyMap<string, string>;
        },
    ): Promise<void> {
        // mark what a queueing receiver took first, so no settle ends it before its outcome arrives
        const { outcomes, queued, watermark } = result;
        for (const id of queued) {
            this.#queuedAt.add(id);
        }

        // log what the home answered for the push
        const rejections = outcomes.flatMap(({ outcome }) =>
            "error" in outcome ? [outcome.error] : [],
        );
        this.#instruments.log.debug("destack.outbox.recorded", {
            "destack.outbox.home": pushed.home,
            "destack.outbox.executed": outcomes.length - rejections.length,
            "destack.outbox.rejected": rejections.length,
            "destack.outbox.queued": queued.length,
            "destack.outbox.reasons": rejections.map((error) => error.reason),
        });

        // classify the outcomes
        const { database } = this.#store;
        const followed = new Set(
            [...(await this.#store.sink.tables(pushed.home))].map((table) => table[TABLE].sqlName),
        );
        // take the tables the home wrote, else those predicted, none for one a page confirmed
        const answered = new Map(
            outcomes.flatMap(({ id, outcome }) =>
                "value" in outcome && outcome.tables !== undefined
                    ? [[id, outcome.tables] as const]
                    : [],
            ),
        );
        const isFollowed = (id: string) =>
            (answered.get(id) ?? pushed.written.get(id) ?? []).some((table) => followed.has(table));
        const needsTransaction =
            outcomes.some(({ id, outcome }) => "error" in outcome || !isFollowed(id)) ||
            queued.some((id) => !isFollowed(id));

        // acknowledge followed mutations directly, wrapping in a transaction only for rejections or unfollowed drops
        const record = async (connection: DatabaseConnection) => {
            // collect unfollowed drops, settled ids and rejections across the batch
            const unfollowed: string[] = [];
            const settled: string[] = [];
            const failures: { readonly id: string; readonly error: Failure }[] = [];
            const acknowledgeOrSettle = async (
                id: string,
                position: sync.Watermark = watermark,
            ) => {
                // acknowledge when a replica will confirm the mutation
                if (isFollowed(id)) {
                    if (
                        await this.prediction.acknowledge(
                            connection,
                            id,
                            { ...position, tables: answered.get(id) },
                            pushed.written.get(id),
                        )
                    ) {
                        settled.push(id);
                    }
                }
                // settle immediately when no replica follows the written tables
                else {
                    unfollowed.push(id);
                    settled.push(id);
                }
            };
            for (const { id, outcome } of outcomes) {
                // record an executed mutation
                if ("value" in outcome) {
                    await acknowledgeOrSettle(id, outcome.watermark ?? watermark);
                    if (this.#waiting.has(id)) {
                        this.#results.set(id, outcome.value);
                    }
                    if (!edits.has(id)) {
                        await this.#options.executed?.(connection, id, outcome.value);
                    }
                }
                // record a rejected mutation
                else {
                    await this.prediction.reject(connection, id, outcome.error);
                    failures.push({ id, error: outcome.error });
                }
            }

            // acknowledge each queued mutation at its position
            for (const id of queued) {
                await acknowledgeOrSettle(id);
            }

            // drop rejected mutations' writes and rebase remaining predictions when needed
            if (failures.length > 0) {
                await this.#options.rejected?.(
                    connection,
                    failures.map(({ id }) => id),
                );
            }
            if (unfollowed.length > 0 || failures.length > 0) {
                const rebaseOptions =
                    unfollowed.length === 0
                        ? { reason: "rejection" as const }
                        : { reason: "unfollow" as const, drop: unfollowed };
                const rebased = await this.prediction.rebase(
                    connection,
                    async () => {},
                    rebaseOptions,
                );
                settled.push(...rebased.dropped);
            }

            return { settled, failures };
        };
        const batch = needsTransaction
            ? await database.transaction(record, { constraints: "deferred" })
            : await record(database);

        // publish the outcomes no waiter here takes to the parties that queued them, such as tabs, holding them while none listens
        const published = Map.groupBy(
            outcomes.filter((each) => !this.#waiting.has(each.id)),
            (each) => found(pushed.origins, each.id),
        );
        for (const [origin, ended] of published) {
            this.#deliver(origin, ended);
        }

        // release in-flight tracking now that results and acknowledgements are committed
        const settled = [...batch.settled];
        for (const { id } of outcomes) {
            if (this.#pushing.get(id) === "settled") {
                settled.push(id);
            }
            this.#pushing.delete(id);
        }
        for (const id of queued) {
            this.#pushing.delete(id);
        }

        // notify settled mutations through the single prediction event path and refresh on rejections
        this.prediction.notifySettled(settled);
        if (batch.failures.length > 0) {
            await this.#refresh();
        }
        for (const { id, error } of batch.failures) {
            if (this.#waiting.has(id) && !this.#queuedAt.has(id)) {
                this.#end(id, { kind: "rejected", error });
            }
        }
    }

    /** Reject mutations a home refused as a whole, as it rejects each one it ran. */
    async #refuse(
        ids: readonly string[],
        error: Failure,
        origins: ReadonlyMap<string, string>,
    ): Promise<void> {
        // reject them in one transaction
        await this.#store.database.transaction(async (transaction) => {
            // reject each
            for (const id of ids) {
                await this.prediction.reject(transaction, id, error);
            }

            // drop what they left, and rebase remaining predictions
            await this.#options.rejected?.(transaction, ids);
            await this.prediction.rebase(transaction, async () => {}, { reason: "rejection" });
        });

        // refresh waiting and refusal signals now that rejections committed
        await this.#refresh();

        // publish the rejections no waiter here takes to the parties that queued them
        const outcomes = ids.map((id) => ({ id, outcome: { error } }));
        const published = Map.groupBy(
            outcomes.filter((each) => !this.#waiting.has(each.id)),
            (each) => found(origins, each.id),
        );
        for (const [origin, ended] of published) {
            this.#deliver(origin, ended);
        }

        // release in-flight tracking and end local waiters for the refused mutations
        for (const id of ids) {
            this.#pushing.delete(id);
            if (this.#waiting.has(id) && !this.#queuedAt.has(id)) {
                this.#end(id, { kind: "rejected", error });
            }
        }
    }
}
