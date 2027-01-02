import { CallError } from "../error/call.ts";
import { type Outcome } from "@destack/sync";
import { Failure } from "@destack/error";

/** The statuses of failures a retry replays instead of running again. */
const FINAL_STATUSES = new Set([400, 403, 404, 409, 412, 422]);

/** Decide which outcomes a retry of a request replays instead of running the call again. */
export const Replay = {
    /** Describe a failure that refuses a change for good, as a broken method does. */
    failure(error: unknown): { readonly kind: "failure"; readonly error: Failure } | undefined {
        // describe a failure a call declares
        const failure = CallError.of(error);
        if (failure === undefined) {
            return undefined;
        }
        const outcome = { kind: "failure", error: Failure.of(failure) } as const;

        // refuse a broken method, which a retry of the request still runs again
        const isBroken = reasonOf(outcome.error) === "METHOD_BROKEN";

        return isBroken || Replay.isFinal(outcome) ? outcome : undefined;
    },

    /** Report whether a retry replays an outcome instead of running the call again. */
    isFinal(outcome: Outcome | undefined): boolean {
        // replay a success, and run a missing or cancelled outcome again
        if (outcome === undefined || outcome.kind === "cancelled") {
            return false;
        } else if (outcome.kind === "success") {
            return true;
        }

        // replay a final status, and run a call without a grant again
        const { error } = outcome;

        return reasonOf(error) !== "GRANT_DENIED" && FINAL_STATUSES.has(Failure.status(error));
    },
};

/** Read the reason of a failure that this package declares. */
function reasonOf(error: Failure): string | undefined {
    return error.domain === import.meta.destack.package.name ? error.reason : undefined;
}
