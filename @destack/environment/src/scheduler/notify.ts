/** Waits that a notify ends together. */
export class Notify {
    /** Aborts once the current round ends. */
    #round = new AbortController();

    /** The rounds ended so far. */
    #rounds = 0;

    /** The signal of the current round, which the next notify aborts. */
    get signal(): AbortSignal {
        return this.#round.signal;
    }

    /** The rounds ended so far. */
    get rounds(): number {
        return this.#rounds;
    }

    /** End the current round and start the next. */
    notify(): void {
        // count the round, then replace it before aborting it
        this.#rounds += 1;
        const round = this.#round;
        this.#round = new AbortController();
        round.abort();
    }
}
