import { BridgeError } from "../error/error.ts";
import type { SourceProblem } from "../object/problem.ts";

/** Read what a provider's status means for the person, absent for an answer. */
export function problemOf(status: number): SourceProblem | undefined {
    // a provider that cannot answer now
    if (status >= 500 || status === 429) {
        return "Unreachable";
    }
    // one that refuses
    else if (status === 401 || status === 403) {
        return "Unauthorized";
    }
    // one that has nothing there
    else if (status === 404 || status === 410) {
        return "Missing";
    } else {
        return undefined;
    }
}

/** Create the failure of a source for a reason that the person sees. */
export function unavailable(problem: SourceProblem, cause?: unknown): Error {
    const message = `source is unavailable: '${problem}'`;

    return BridgeError.of("SOURCE_UNAVAILABLE", message, { data: { problem }, cause });
}
