import type { Environment } from "@destack/environment";
import type { Message } from "@destack/locale";
import type { Live, Terminal } from "./terminal.ts";

/** The time between two drawings while something moves, eight a second as spinners turn. */
const TICK_MILLISECONDS = 125;

/** One picture of a drawing. */
export interface Picture {
    /** The text on the terminal. */
    readonly text: string;
    /** Whether the drawing goes on moving. */
    readonly isMoving: boolean;
}

/** A drawing on a terminal that moves while work is under way. */
export class Animation implements AsyncDisposable {
    /** The output it is drawn on. */
    readonly #live: Live;
    /** The clock that times it. */
    readonly #clock: Environment["clock"];
    /** Take the picture after a number of ticks. */
    readonly #picture: (ticks: number) => Picture;
    /** Stops the drawing. */
    readonly #stop = new AbortController();
    /** The running loop. */
    readonly #loop: Promise<void>;
    /** The last drawing, which the next one follows. */
    #drawn: Promise<void> = Promise.resolve();
    /** The ticks so far. */
    #ticks = 0;
    /** Whether the last drawing moves. */
    #isMoving = false;

    /** Draw on an output by a clock. */
    constructor(live: Live, clock: Environment["clock"], picture: (ticks: number) => Picture) {
        // take the parts, then draw at each tick unless it stands still
        this.#live = live;
        this.#clock = clock;
        this.#picture = picture;
        this.#loop = live.isStill ? Promise.resolve() : this.#turn();
    }

    /** Turn a sentence for a person while work runs, erased at its end. */
    static async during<Result>(
        sentence: Message | string,
        json: boolean,
        context: { readonly terminal: Terminal; readonly environment: Pick<Environment, "clock"> },
        work: () => Promise<Result>,
    ): Promise<Result> {
        // run it alone for a program
        const { terminal, environment } = context;
        if (json || !terminal.isTerminal) {
            return await work();
        }

        // turn the sentence until the work ends
        await using animation = new Animation(terminal.live(false), environment.clock, (ticks) => ({
            text: terminal.line("running", sentence, undefined, ticks),
            isMoving: true,
        }));
        animation.show();
        try {
            return await work();
        } finally {
            await animation.clear();
        }
    }

    /** Draw the picture as it stands, after the last drawing. */
    show(): void {
        const { text, isMoving } = this.#picture(this.#ticks);
        this.#isMoving = isMoving;
        this.#drawn = this.#drawn.then(() => this.#live.show(text));
    }

    /** Draw the picture as it stands, and wait until it shows. */
    async draw(): Promise<void> {
        this.show();
        await this.#drawn;
    }

    /** Erase the drawing, which the next one starts anew. */
    async clear(): Promise<void> {
        this.#isMoving = false;
        this.#drawn = this.#drawn.then(() => this.#live.clear());
        await this.#drawn;
    }

    /** Leave the last drawing on the terminal. */
    async [Symbol.asyncDispose](): Promise<void> {
        this.#stop.abort();
        await this.#loop;
        await this.#drawn;
    }

    /** Draw again at each tick while the picture moves. */
    async #turn(): Promise<void> {
        const { signal } = this.#stop;
        while (!signal.aborted) {
            await this.#clock.sleep(TICK_MILLISECONDS, signal).catch(() => {});
            if (!signal.aborted && this.#isMoving) {
                this.#ticks += 1;
                this.show();
            }
        }
    }
}
