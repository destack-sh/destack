import { Failure } from "@destack/error";
import {
    Backoff,
    OUTAGE_RETRY,
    OUTAGE_WAIT,
    Random,
    RetryPolicy,
    waitAborted,
} from "@destack/environment";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { ObjectQuery } from "@destack/object/client";
import { type Accessor, createSignal, type Setter } from "../solid/reactive.ts";

/** How a page opens failed queries again: from 1 s, at most 100 s apart, jittered. */
const QUERY_RETRY = RetryPolicy.of({ jitter: "full" });

/** Who reads a query. */
interface RetryReader {
    /** Take that the query answers. */
    readonly answer: () => void;
    /** Take the failure of another opening. */
    readonly fail: (failure: Failure) => void;
    /** Read whether it still shows rows from before the failure. */
    readonly hasValue: () => boolean;
}

/** A query whose follow failed and has yet to be whole again. */
interface RetryFault {
    /** Why it failed last. */
    readonly failure: Failure;
    /** When it failed first. */
    readonly start: number;
    /** Read whether it still shows rows from before the failure. */
    readonly hasValue: () => boolean;
}

/** A query to open again until it answers. */
interface RetryEntry extends RetryReader {
    /** The query. */
    readonly query: ObjectQuery<unknown>;
    /** Why its last opening failed. */
    failure: Failure;
    /** Whether it opens now. */
    isOpening: boolean;
    /** Aborts once its reader goes or it answers. */
    readonly signal: AbortSignal;
    /** Leave the entries. */
    readonly leave: () => void;
}

/** Opens a page's failed queries again after one growing wait, more at once as they answer. */
export class QueryRetry {
    /** The clock the answers are timed on. */
    readonly #clock: BrowserEnvironment["clock"];
    /** The wait all queries share. */
    readonly #backoff: Backoff;
    /** The queries, the next to open first. */
    #entries: readonly RetryEntry[] = [];
    /** The queries that are not whole again since their failure, also while one opens. */
    readonly #faults = new Map<ObjectQuery<unknown>, RetryFault>();
    /** Tells the faults once they last. */
    #telling: number | undefined;
    /** Why rows on the page are out of date, null until that lasts. */
    readonly failing: Accessor<Failure | null>;
    /** Set why rows on the page are out of date. */
    readonly #setFailing: Setter<Failure | null>;
    /** When the last queries answered, absent after a failure. */
    #answeredAt: number | undefined;
    /** Whether a run opens the queries now. */
    #isRunning = false;

    /** Start without queries. */
    constructor({
        clock,
        network,
        random,
    }: Pick<BrowserEnvironment, "clock" | "network" | "random">) {
        this.#clock = clock;
        this.#backoff = new Backoff(QUERY_RETRY, clock, network, () => Random.fraction(random));
        [this.failing, this.#setFailing] = createSignal<Failure | null>(null, {
            ownedWrite: true,
        });
    }

    /** Open a query again for its reader until it answers or the signal aborts. */
    add(
        query: ObjectQuery<unknown>,
        failure: Failure,
        reader: RetryReader,
        signal: AbortSignal,
    ): void {
        // end the wait whenever its connection is back
        const stop = query.connection.listen((state) => {
            if (state.status === "online") {
                this.#backoff.wake();
            }
        });

        // leave with the reader, forgetting the failures with the last one
        const leaving = new AbortController();
        const go = () => {
            entry.leave();
            if (this.#entries.length === 0) {
                this.#backoff.reset();
                this.#backoff.wake();
            }
        };
        const entry: RetryEntry = {
            ...reader,
            query,
            failure,
            isOpening: false,
            signal: leaving.signal,
            leave: () => {
                // let go of the connection and the reader
                stop();
                signal.removeEventListener("abort", go);
                this.#entries = this.#entries.filter((each) => each !== entry);
                leaving.abort();
            },
        };
        signal.addEventListener("abort", go, { once: true });

        // open the queries until none is left
        this.#entries = [...this.#entries, entry];
        this.#note(entry);
        if (!this.#isRunning) {
            this.#run().catch(reportError);
        }
    }

    /** Open the queries until each answers or its reader goes. */
    async #run(): Promise<void> {
        this.#isRunning = true;
        try {
            // wait after the first failure
            let count = 1;
            await this.#wait();
            while (this.#entries.length > 0) {
                // open one first, passing over one that does not answer within the wait
                const waited = new AbortController();
                const next = this.#entries.filter(({ isOpening }) => !isOpening).slice(0, count);
                const answers = await Promise.race([
                    Promise.all(next.map((entry) => this.#open(entry))),
                    this.#clock.sleep(this.#interval(), waited.signal).then(
                        () => [],
                        () => [],
                    ),
                ]);
                waited.abort();

                // open twice as many at once after an answer
                if (answers.length > 0 && answers.every((isAnswered) => isAnswered)) {
                    count *= 2;
                    this.#answeredAt = this.#clock.now();
                }
                // start over with another one after a longer wait
                else if (this.#entries.length > 0) {
                    count = 1;
                    await this.#wait();
                }
            }
        } finally {
            this.#isRunning = false;
        }
    }

    /** Forget the failure of a query that is whole again or that nobody asks. */
    forget(query: ObjectQuery<unknown>): void {
        if (this.#faults.delete(query)) {
            this.#tell();
        }
    }

    /** Note a query's failure, from its first one on. */
    #note({ query, failure, hasValue }: RetryEntry): void {
        const start = this.#faults.get(query)?.start ?? this.#clock.now();
        this.#faults.set(query, { failure, start, hasValue });
        this.#tell();
    }

    /** Tell why rows are out of date once that lasts, as an outage. */
    #tell(): void {
        // take the first fault behind rows
        this.#clock.clearTimeout(this.#telling);
        this.#telling = undefined;
        const fault = [...this.#faults.values()].find(({ hasValue }) => hasValue());
        const left = fault === undefined ? 0 : fault.start + OUTAGE_WAIT - this.#clock.now();

        // tell it now, or none, or wait until it lasts
        if (left <= 0) {
            this.#setFailing(fault?.failure ?? null);
        } else {
            this.#setFailing(null);
            this.#telling = this.#clock.setTimeout(() => this.#tell(), left);
        }
    }

    /** Read how long the last wait was at most, in milliseconds. */
    #interval(): number {
        const failures = Math.max(1, this.#backoff.failures);

        return RetryPolicy.interval(QUERY_RETRY, failures, () => 1);
    }

    /** Wait after a failure, as long as at first once the last answers lasted. */
    async #wait(): Promise<void> {
        // forget the failures before answers that lasted
        const answeredAt = this.#answeredAt;
        this.#answeredAt = undefined;
        const isLasting =
            answeredAt !== undefined &&
            this.#clock.now() - answeredAt >= OUTAGE_RETRY.maximumInterval;
        if (isLasting) {
            this.#backoff.reset();
        }

        // wait for the next opening
        this.#backoff.fail();
        await this.#backoff.wait();
    }

    /** Open a query once, telling its reader of the answer or the failure. */
    async #open(entry: RetryEntry): Promise<boolean> {
        // wait for the answer as long as the reader stays
        entry.isOpening = true;
        const live = entry.query.subscribe();
        const failure = await Promise.race([
            live.ready.then(
                () => undefined,
                (error: unknown) => Failure.of(error),
            ),
            waitAborted(entry.signal),
        ]);
        entry.isOpening = false;

        // let the reader follow it before this opening closes
        const isAnswered = failure === undefined && !entry.signal.aborted;
        if (isAnswered) {
            entry.leave();
            entry.answer();
        }
        // open the others before it
        else if (failure !== undefined && !entry.signal.aborted) {
            entry.failure = failure;
            entry.fail(failure);
            if (!entry.signal.aborted) {
                this.#entries = [...this.#entries.filter((each) => each !== entry), entry];
                this.#note(entry);
            }
        }
        live.close().catch(reportError);

        return isAnswered;
    }
}

/** The failed queries of a mounted view, waiting apart so that neither delays the other. */
export interface QueryRetries {
    /** The queries that failed with the person's access as it was. */
    readonly fault: QueryRetry;
    /** The queries whose rows the person may not read. */
    readonly denial: QueryRetry;
    /** The errors these queries threw, each of which ends once its query answers. */
    readonly errors: WeakSet<object>;
}

/** The verbs of a view's failed queries. */
export const QueryRetries = {
    /** Report whether a thrown value is the failure of a query that opens again by itself. */
    isRecovering(retries: QueryRetries | null, thrown: unknown): boolean {
        return retries !== null && thrown instanceof Error && retries.errors.has(thrown);
    },
};
