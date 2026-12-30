import type { Clock } from "./clock.ts";
import type { Network } from "../network/network.ts";

/** How a failed operation retries. */
export interface RetryPolicy {
    /** The wait before the second attempt, in milliseconds. */
    readonly initialInterval: number;
    /** The growth factor of each wait, 1 for a constant wait. */
    readonly backoffCoefficient: number;
    /** The longest wait between attempts, in milliseconds. */
    readonly maximumInterval: number;
    /** The most attempts, the first included, absent to retry until stopped. */
    readonly maximumAttempts?: number;
    /** Spread each wait uniformly below its interval, as full jitter. */
    readonly jitter?: "full";
}

/** How long failures go on before they last: a minute. */
export const LASTING_FAILURE_MILLISECONDS = 60_000;

/** The failures before they last: four, 1, 2 and 4 s apart. */
const LASTING_FAILURE_ATTEMPTS = 4;

/** The bits of a draw's hash, which a double holds exactly. */
const DRAW_BITS = 53;

/** The cyrb53 multipliers that spread a seed's characters over two 32-bit words. */
const DRAW_MULTIPLIERS = [2_654_435_761, 1_597_334_677, 2_246_822_507, 3_266_489_909] as const;

/** The default policy: a second, doubling, at most 100 seconds apart. */
const DEFAULT_POLICY: RetryPolicy = {
    initialInterval: 1000,
    backoffCoefficient: 2,
    maximumInterval: 100_000,
};

/** Retry waits of failing operations. */
export const RetryPolicy = {
    /** Complete a policy from the default. */
    of(changes: Partial<RetryPolicy> = {}): RetryPolicy {
        return { ...DEFAULT_POLICY, ...changes };
    },

    /** Read the wait before the next attempt, in whole milliseconds, rounded up. */
    interval(policy: RetryPolicy, failures: number, random: () => number): number {
        const grown = policy.initialInterval * policy.backoffCoefficient ** (failures - 1);
        const interval = Math.min(grown, policy.maximumInterval);

        return Math.ceil(policy.jitter === "full" ? random() * interval : interval);
    },

    /** Draw a fraction in [0, 1) from a seed: its 53-bit cyrb53 hash. */
    draw(seed: string): number {
        // mix each character into two words
        const [first, second, third, fourth] = DRAW_MULTIPLIERS;
        let high = 0xdeadbeef;
        let low = 0x41c6ce57;
        for (let index = 0; index < seed.length; index += 1) {
            const code = seed.charCodeAt(index);
            high = Math.imul(high ^ code, first);
            low = Math.imul(low ^ code, second);
        }

        // avalanche both words into each other
        high = Math.imul(high ^ (high >>> 16), third) ^ Math.imul(low ^ (low >>> 13), fourth);
        low = Math.imul(low ^ (low >>> 16), third) ^ Math.imul(high ^ (high >>> 13), fourth);
        const hash = 2 ** 32 * ((low >>> 0) & 0x1f_ffff) + (high >>> 0);

        return hash / 2 ** DRAW_BITS;
    },

    /** Decide whether an operation retries. */
    isRetried(policy: RetryPolicy, failures: number): boolean {
        return policy.maximumAttempts === undefined || failures < policy.maximumAttempts;
    },
};

/** How a client waits out an outage of its server: from 1 s, at most 5 s apart, jittered. */
export const OUTAGE_RETRY = RetryPolicy.of({ maximumInterval: 5000, jitter: "full" });

/** How long an outage stays untold: 10 s, by Nielsen's response times. */
export const OUTAGE_WAIT = 10_000;

/** The waits of one failing operation under a retry policy. */
export class Backoff {
    /** The policy the waits follow. */
    readonly #policy: RetryPolicy;

    /** The clock the waits run on. */
    readonly #clock: Clock;

    /** The network whose return ends a wait early. */
    readonly #network: Pick<Network, "online">;

    /** Draw the jitter fraction of a wait from its failure count. */
    readonly #draw: (failures: number) => number;

    /** The failures since the last success. */
    #failures = 0;

    /** Ends the current wait, undefined while none runs. */
    #ended: AbortController | undefined;

    /** Start without failures. */
    constructor(
        policy: RetryPolicy,
        clock: Clock,
        network: Pick<Network, "online">,
        draw: (failures: number) => number,
    ) {
        // keep the policy, clock, network and draw
        this.#policy = policy;
        this.#clock = clock;
        this.#network = network;
        this.#draw = draw;
    }

    /** The failures since the last success. */
    get failures(): number {
        return this.#failures;
    }

    /** Whether a wait runs now. */
    get isWaiting(): boolean {
        return this.#ended !== undefined;
    }

    /** Count a failure, returning whether to retry. */
    fail(): boolean {
        this.#failures += 1;

        return RetryPolicy.isRetried(this.#policy, this.#failures);
    }

    /** Wait before the next attempt, ending early once the network comes back. */
    async wait(signal?: AbortSignal): Promise<void> {
        // end at the interval or the network's return
        const failures = this.#failures;
        const interval = RetryPolicy.interval(this.#policy, failures, () => this.#draw(failures));
        const ended = new AbortController();
        this.#ended = ended;
        const waiting =
            signal === undefined ? ended.signal : AbortSignal.any([signal, ended.signal]);
        const returned = this.#network.online(waiting).then(() => ended.abort());
        try {
            await this.#clock.sleep(interval, waiting);
        } catch (error) {
            // rethrow anything but the network's return or a wake
            if (signal?.aborted === true || !ended.signal.aborted) {
                throw error;
            }
        } finally {
            this.#ended = undefined;
            ended.abort();
            await returned;
        }
    }

    /** End the current wait early, for the next attempt at once. */
    wake(): void {
        this.#ended?.abort();
    }

    /** Forget the failures after a success. */
    reset(): void {
        this.#failures = 0;
    }
}

/** An operation's failures since its last success. */
export class Outage {
    /** The clock the failures run on. */
    readonly #clock: Pick<Clock, "now">;

    /** How long failures go on before they last. */
    readonly #lastingFor: number;

    /** The failures since the last success. */
    #failures = 0;

    /** When the first attempt without an answer began, null after a success. */
    #start: number | null = null;

    /** Whether a failure told that they last. */
    #isTold = false;

    /** Start without failures. */
    constructor(clock: Pick<Clock, "now">, lastingFor = LASTING_FAILURE_MILLISECONDS) {
        this.#clock = clock;
        this.#lastingFor = lastingFor;
    }

    /** The failures since the last success. */
    get failures(): number {
        return this.#failures;
    }

    /** How long the failures go on, in milliseconds, zero after a success. */
    get elapsed(): number {
        return this.#start === null ? 0 : this.#clock.now() - this.#start;
    }

    /** Whether the failures last past their time and attempts. */
    get isLasting(): boolean {
        return this.elapsed >= this.#lastingFor && this.#failures >= LASTING_FAILURE_ATTEMPTS;
    }

    /** Begin at an attempt without an answer yet, unless failures go on. */
    begin(): void {
        this.#start ??= this.#clock.now();
    }

    /** Count a failure, returning true for the first one that lasts. */
    fail(): boolean {
        // count it
        this.#failures += 1;
        this.begin();

        // tell once that the failures last
        const isFirst = this.isLasting && !this.#isTold;
        this.#isTold ||= isFirst;

        return isFirst;
    }

    /** Forget the failures after a success. */
    reset(): void {
        this.#failures = 0;
        this.#start = null;
        this.#isTold = false;
    }
}
