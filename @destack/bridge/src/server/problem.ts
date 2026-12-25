import { BridgeError } from "../error/error.ts";
import type { SourceProblem } from "../object/problem.ts";

/** Read the problem of an HTTP status, absent for a success. */
export function problemOf(status: number): SourceProblem | undefined {
    // unavailable
    if (status >= 500 || status === 429) {
        return "Unreachable";
    }
    // refused
    else if (status === 401 || status === 403) {
        return "Unauthorized";
    }
    // missing
    else if (status === 404 || status === 410) {
        return "Missing";
    } else {
        return undefined;
    }
}

/** Create the error of an unavailable source. */
export function unavailable(problem: SourceProblem, cause?: unknown): Error {
    const message = `source is unavailable: '${problem}'`;

    return BridgeError.of("SOURCE_UNAVAILABLE", message, { data: { problem }, cause });
}
