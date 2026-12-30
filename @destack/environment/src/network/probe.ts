import type { Clock } from "../clock/clock.ts";
import { abortable, runAfter } from "../clock/wait.ts";

/**
 * How long a socket in doubt has to answer, in milliseconds.
 *
 * TCP sends a lost packet again after 1 s, and once more 2 s later (RFC 6298).
 */
export const ANSWER_MILLISECONDS = 3000;

/** The socket a probe checks. */
export interface SocketProbeOptions {
    /** The clock of the beats and limits. */
    readonly clock: Pick<Clock, "now" | "sleep">;
    /** How often to check the socket, in milliseconds. */
    readonly heartbeat: number;
    /** Send a frame that the other end answers. */
    readonly ping: () => void;
    /** Lose the socket for a reason. */
    readonly lose: (reason: string) => void;
    /** Aborts once the socket is lost or closes. */
    readonly closing: AbortSignal;
}

/** Whether the other end of an open socket answers. */
export class SocketProbe {
    /** The socket it checks. */
    readonly #options: SocketProbeOptions;
    /** When the last frame arrived. */
    #heardAt: number;
    /** Aborts at the next frame, absent without a check. */
    #answered: AbortController | undefined;

    /** Create the probe of a socket. */
    constructor(options: SocketProbeOptions) {
        this.#options = options;
        this.#heardAt = options.clock.now();
    }

    /** Count any frame of the other end as an answer. */
    hear(): void {
        this.#heardAt = this.#options.clock.now();
        this.#answered?.abort();
        this.#answered = undefined;
    }

    /** Ping the other end, and lose the socket without a frame within a limit. */
    async check(limit: number): Promise<void> {
        // ping an open socket
        const { clock, ping, lose, closing } = this.#options;
        if (closing.aborted) {
            return;
        }
        const by = clock.now() + limit;
        ping();

        // wait for a frame, and once more past a sleep, whose frames are read after it
        this.#answered ??= new AbortController();
        const ended = AbortSignal.any([closing, this.#answered.signal]);
        await runAfter(clock.sleep(limit, ended), ended, () =>
            clock.now() - by > ANSWER_MILLISECONDS
                ? this.check(ANSWER_MILLISECONDS)
                : lose("liveness probe unanswered"),
        );
    }

    /** Check the socket at each heartbeat until it closes, soon after a sleep of the process. */
    async run(): Promise<void> {
        const { clock, heartbeat, closing } = this.#options;
        while (!closing.aborted) {
            const beatAt = clock.now() + heartbeat;
            await runAfter(clock.sleep(heartbeat, closing), closing, () => {
                const hasSlept = clock.now() - beatAt > ANSWER_MILLISECONDS;

                return this.check(hasSlept ? ANSWER_MILLISECONDS : heartbeat);
            });
        }
    }

    /** Report whether the other end answers, checking a socket silent past a heartbeat. */
    async isAnswering(signal: AbortSignal | undefined): Promise<boolean> {
        // check a silent socket
        const { clock, heartbeat, closing } = this.#options;
        if (clock.now() - this.#heardAt > heartbeat + ANSWER_MILLISECONDS) {
            const checking = this.check(ANSWER_MILLISECONDS);
            await (signal === undefined ? checking : abortable(checking, signal));
        }

        return !closing.aborted;
    }
}
