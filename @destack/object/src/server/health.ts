import { type Clock, type Environment, STATE_ATTRIBUTE } from "@destack/environment";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { implement } from "./handler.ts";
import { health, HealthDescription, HealthStatus } from "../health/index.ts";
import type { schema } from "@destack/schema";
import { Observable } from "../client/observable.ts";
import { ObjectError } from "../error/index.ts";
import { RetryAfter } from "../error/detail.ts";

/** The milliseconds a starting server asks its callers to wait before they retry. */
export const STARTING_RETRY_MILLISECONDS = 1000;

/** A health status with the reason it holds. */
export interface HealthState {
    /** The status. */
    readonly status: HealthStatus;
    /** Why the status holds, such as what a starting server waits for. */
    readonly reason: string;
}

/** The health of a server: whether it serves, and why not. */
export class Health {
    /** The server's name, such as its package's. */
    readonly name: string;
    /** The current status and its reason. */
    readonly #state: Observable<HealthState>;
    /** The instruments each change logs on. */
    readonly #instruments: TelemetryScope;

    /** Create the health of a server that has not started yet. */
    constructor(name: string, telemetry: Environment["telemetry"]) {
        this.name = name;
        this.#state = new Observable<HealthState>({
            status: "starting",
            reason: "the server has not started yet",
        });
        this.#instruments = TelemetryScope.of(import.meta.destack.package, telemetry);
    }

    /** Read the current status. */
    get status(): HealthStatus {
        return this.#state.value.status;
    }

    /** Read why the current status holds. */
    get reason(): string {
        return this.#state.value.reason;
    }

    /** Set the status and its reason. */
    set(status: HealthStatus, reason: string): void {
        // log each change, which a failed test's world lists
        if (status !== this.status || reason !== this.reason) {
            this.#state.set({ status, reason });
            this.#instruments.log.info("destack.health.changed", {
                [STATE_ATTRIBUTE]: `health ${this.name}`,
                "destack.health.status": status,
                "destack.health.reason": reason,
            });
        }
    }

    /** Describe the health. */
    check(): schema.Infer<typeof HealthDescription> {
        return { name: this.name, ...this.#state.value };
    }

    /** Yield the health and its changes. */
    async *watch(signal?: AbortSignal) {
        // yield each change, ending once the server drains or stops
        for await (const state of this.#state.watch(signal)) {
            yield { name: this.name, ...state };
            if (state.status === "draining" || state.status === "stopped") {
                return;
            }
        }
    }

    /** Wait until the server is up, refusing at once once it fails, drains or stops. */
    async waitUp(signal?: AbortSignal): Promise<void> {
        // settle once up, and refuse any status past starting
        try {
            for await (const { status, reason } of this.#state.watch(signal)) {
                if (status === "up") {
                    return;
                } else if (status !== "starting") {
                    throw this.#refusal(status, reason);
                }
            }
        } catch (error) {
            if (error !== signal?.reason) {
                throw error;
            }
        }

        // refuse a wait its signal aborted with why the server is not up yet
        const { status, reason } = this.#state.value;
        if (status !== "up") {
            throw this.#refusal(status, reason);
        }
    }

    /** Describe why the server refuses a request now, absent while it serves. */
    refusal(): Error | undefined {
        const { status, reason } = this.#state.value;

        return status === "up" ? undefined : this.#refusal(status, reason);
    }

    /** Describe the refusal a status gives, with a wait only while the server starts. */
    #refusal(status: Exclude<HealthStatus, "up">, detail: string): Error {
        return ObjectError.of(
            "SERVER_UNAVAILABLE",
            `server '${this.name}' is unavailable: ${status}: ${detail}`,
            { data: status === "starting" ? { retryAfter: STARTING_RETRY_MILLISECONDS } : {} },
        );
    }

    /** Poll a server's probe until it is up or a deadline passes. */
    static async poll(
        send: () => Promise<Response>,
        clock: Pick<Clock, "now" | "sleep">,
        deadline: number,
        signal?: AbortSignal,
    ): Promise<HealthState> {
        // ask again after each pause that ends before the deadline
        let asked = await Health.#ask(send, clock.now());
        while (asked.pause !== undefined && clock.now() + asked.pause <= deadline) {
            await clock.sleep(asked.pause, signal);
            asked = await Health.#ask(send, clock.now());
        }

        return asked.state;
    }

    /** Ask a server's probe once, with the pause a starting server asks for. */
    static async #ask(
        send: () => Promise<Response>,
        now: number,
    ): Promise<{ readonly state: HealthState; readonly pause: number | undefined }> {
        try {
            // read an accepted probe as up
            const answered = await send();
            const pause = RetryAfter.pause(answered, now);
            const body = (await answered.text()).trim();
            if (answered.ok) {
                return { state: { status: "up", reason: body }, pause: undefined };
            }

            // read the status and reason of a refusal
            const [line = ""] = body.split("\n");
            const [named = "", ...reason] = line.split(": ");
            const status = HealthStatus.safeParse(named);
            if (!status.success) {
                throw new TypeError(
                    `probe answer is invalid: status ${answered.status} with '${line}'`,
                );
            }

            return { state: { status: status.data, reason: reason.join(": ") }, pause };
        } catch (error) {
            // read a server that does not listen yet as starting
            if (!Failure.isUnavailable(error)) {
                throw error;
            }
            const state = { status: "starting", reason: "the server does not listen yet" } as const;

            return { state, pause: STARTING_RETRY_MILLISECONDS };
        }
    }

    /** Answer the probes, a refused one with its reason, as a server converges once ready. */
    probe(request: Request): Response | undefined {
        return Health.probe(request, this.#state.value);
    }

    /** Report whether a request asks a liveness, readiness or convergence probe. */
    static isProbe(request: Request): boolean {
        const path = new URL(request.url).pathname;

        return path === "/livez" || path === "/readyz" || path === "/convergez";
    }

    /** Answer liveness, readiness and convergence probes for a state. */
    static probe(request: Request, state: HealthState): Response | undefined {
        // match the probe paths
        const path = new URL(request.url).pathname;
        if (!Health.isProbe(request)) {
            return;
        }

        // accept only GET and HEAD
        if (request.method !== "GET" && request.method !== "HEAD") {
            return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
        }

        // check liveness, else readiness or convergence
        const { status, reason } = state;
        const ready = path === "/livez" ? status !== "stopped" : status === "up";
        const body = ready ? "ok\n" : `${status}: ${reason}\n`;

        // answer a server still starting with when to ask again, as its refusals do
        const headers = new Headers({
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
        });
        if (!ready && status === "starting") {
            RetryAfter.write(headers, { retryAfter: STARTING_RETRY_MILLISECONDS });
        }

        return new Response(request.method === "HEAD" ? null : body, {
            status: ready ? 200 : 503,
            headers,
        });
    }
}

/** Implement the health procedures. */
export function implementHealth(readiness: Health) {
    // implement the procedures
    const implementation = implement(health);

    return implementation.router({
        check: implementation.check.handler(() => readiness.check()),
        watch: implementation.watch.handler(({ signal }) => readiness.watch(signal)),
    });
}
