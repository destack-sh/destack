import { Failure } from "@destack/error";
import type { AuditOutcome } from "../audit/execution.ts";
import type { Context } from "@orpc/server";
import { AsyncIteratorClass } from "@orpc/shared";
import type { ProcedureAccess } from "../procedure/index.ts";
import type { HandlerOptions } from "./handler.ts";
import { CallError } from "../error/index.ts";

/** The context of one call of a procedure, as the server runs it. */
export interface ProcedureContext<State extends Context> {
    /** The access requirements. */
    access: ProcedureAccess;
    /** The procedure's key path. */
    path: readonly string[];
    /** The unvalidated input. */
    input: unknown;
    /** The request's context. */
    request: State;
    /** The cancellation signal. */
    signal?: AbortSignal;
}

/** An audit event of a call. */
export interface ProcedureAudit<State extends Context> {
    /** The call's context. */
    context: ProcedureContext<State>;
    /** How the call ended. */
    outcome: AuditOutcome;
    /** The failure. */
    error?: unknown;
}

/** How a call ended. */
type ProcedureEnding = Pick<ProcedureAudit<Context>, "outcome" | "error">;

/** A call of a procedure on the server. */
export class ProcedureCall<State extends Context> {
    /** The call's context. */
    readonly context: ProcedureContext<State>;
    /** The handler's authorize and audit options. */
    readonly #options: Pick<HandlerOptions<State>, "authorize" | "audit" | "environment">;

    /** Create a call. */
    constructor(
        context: ProcedureContext<State>,
        options: Pick<HandlerOptions<State>, "authorize" | "audit" | "environment">,
    ) {
        this.context = context;
        this.#options = options;
    }

    /** Authorize, run and audit the call. */
    async run(next: () => Promise<unknown>): Promise<unknown> {
        // authorize and run the call
        let result: unknown;
        try {
            await this.#options.authorize?.(this.context);
            result = await next();
        } catch (error) {
            const ending = this.#end(error);
            await this.#audit(ending);
            throw ending.error ?? error;
        }

        // audit a stream when it closes
        if (isAsyncIterable(result)) {
            return this.#stream(result);
        }
        await this.#audit({ outcome: "success" });

        return result;
    }

    /** Authorize each value of a stream. */
    #stream(stream: AsyncIterable<unknown>): AsyncIteratorClass<unknown> {
        // end as cancelled by default
        let ending: ProcedureEnding = { outcome: "cancelled" };
        const iterator = stream[Symbol.asyncIterator]();

        return new AsyncIteratorClass(
            async () => {
                try {
                    // recheck access before and after each value
                    await this.#options.authorize?.(this.context);
                    const result = await iterator.next();
                    if (result.done === true) {
                        ending = { outcome: "success" };
                    } else {
                        await this.#options.authorize?.(this.context);
                    }

                    return result;
                } catch (error) {
                    // end a stream its caller stopped
                    ending = this.#end(error);
                    if (ending.outcome === "cancelled") {
                        return { done: true, value: undefined };
                    }
                    throw ending.error ?? error;
                }
            },
            async (reason) => {
                // close an unfinished stream and audit it
                try {
                    if (reason !== "next" || ending.outcome !== "success") {
                        await iterator.return?.();
                    }
                } catch (error) {
                    ending = this.#end(error);
                    if (ending.outcome !== "cancelled") {
                        throw ending.error ?? error;
                    }
                } finally {
                    await this.#audit(ending);
                }
            },
        );
    }

    /** Read how a failure ends the call. */
    #end(error: unknown): ProcedureEnding {
        // end as closed once the caller aborts
        if (this.context.signal?.aborted === true) {
            const closed = CallError.http("CLIENT_CLOSED_REQUEST", {
                message: "the caller closed the call",
                cause: error,
            });

            return { outcome: "cancelled", error: closed };
        }

        // report any other failure, an abort the caller did not ask for as the server stopping
        const failure = Failure.isAbort(error)
            ? CallError.http("SERVICE_UNAVAILABLE", {
                  message: "the server stopped the call",
                  cause: error,
              })
            : error;
        const reported = CallError.report(failure, this.#options.environment.telemetry);
        const outcome = CallError.denial(reported) === undefined ? "failure" : "denied";

        return { outcome, error: reported };
    }

    /** Audit how the call ended. */
    async #audit(ending: ProcedureEnding): Promise<void> {
        // record nothing without an audit
        const { audit, environment } = this.#options;
        if (audit === undefined) {
            return;
        }

        // report both failures when the audit fails
        try {
            await audit({ context: this.context, ...ending });
        } catch (error) {
            const failure =
                ending.error === undefined
                    ? error
                    : new AggregateError([ending.error, error], "procedure failure audit failed");

            throw CallError.report(failure, environment.telemetry);
        }
    }
}

/** Report whether a procedure's result is a stream. */
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
    return value !== null && typeof value === "object" && Symbol.asyncIterator in value;
}
