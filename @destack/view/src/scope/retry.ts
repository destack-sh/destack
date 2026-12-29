import { Failure } from "@destack/error";
import { Backoff, OUTAGE_RETRY, RetryPolicy, waitAborted } from "@destack/environment";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { ObjectQuery } from "@destack/object/client";
import { type Accessor, createSignal, type Setter } from "../solid/reactive.ts";

/** How long a page waits before it opens failed queries again: from 1 s, at most 100 s apart. */
const QUERY_RETRY = RetryPolicy.of();

/** Who reads a query. */
interface RetryReader {
    /** Take that the query answers. */
    readonly answer: () => void;
    /** Take the failure of another opening. */
    readonly fail: (failure: Failure) => void;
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
    /** Why rows on the page are out of date, null while all follow. */
    readonly failing: Accessor<Failure | null>;
    /** Set why rows on the page are out of date. */
    readonly #setFailing: Setter<Failure | null>;
    /** When the last queries answered, absent after a failure. */
    #answeredAt: number | undefined;
    /** Whether a run opens the queries now. */
    #isRunning = false;

    /** Start without queries. */
    constructor({ clock, network }: Pick<BrowserEnvironment, "clock" | "network">) {
        this.#clock = clock;
        this.#backoff = new Backoff(QUERY_RETRY, clock, network, () => 1);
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
                this.#set(this.#entries.filter((each) => each !== entry));
                leaving.abort();
            },
        };
        signal.addEventListener("abort", go, { once: true });

        // open the queries until none is left
        this.#set([...this.#entries, entry]);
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

    /** Set the queries, and why the rows some of them still show are out of date. */
    #set(entries: readonly RetryEntry[]): void {
        this.#entries = entries;
        this.#setFailing(entries.find((entry) => entry.hasValue())?.failure ?? null);
    }

    /** Read how long the last wait was, in milliseconds. */
    #interval(): number {
        return RetryPolicy.interval(QUERY_RETRY, Math.max(1, this.#backoff.failures), () => 1);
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
                this.#set([...this.#entries.filter((each) => each !== entry), entry]);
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
}
