import type { Attributes, Span } from "@opentelemetry/api";
import { DomainError, Failure, REASON_ATTRIBUTE } from "@destack/error";
import { schema } from "@destack/schema";

/** The event name of an exception on a log record or a span, as OpenTelemetry names it. */
export const EXCEPTION_EVENT = "exception";

/** The attribute with a schema error's issues, each as its path and code. */
const ISSUES_ATTRIBUTE = "destack.exception.issues";

/** The start of the section a stack trace lists each cause in. */
const CAUSE_PREFIX = "Caused by: ";

/** The causes a captured failure's stack trace lists at most, below its own stack. */
const MAX_CAUSES = 8;

/** Describe a failure by the OpenTelemetry exception attributes, its causes below its stack. */
export function exceptionAttributes(error: unknown, isEscaped: boolean): Attributes {
    // write each cause below the stack as a `Caused by:` section, as Java's traces do
    const exception = error instanceof Error ? error : thrownError(error);
    const sections = [stackOf(exception)];
    let cause = exception.cause;
    while (cause !== undefined && sections.length <= MAX_CAUSES) {
        // write an error's stack, else a value's JSON, ending at a value
        const section = cause instanceof Error ? stackOf(cause) : JSON.stringify(cause);
        sections.push(`${CAUSE_PREFIX}${section}`);
        cause = cause instanceof Error ? cause.cause : undefined;
    }

    // take the type and the reason of the first domain error among the failure and its causes
    const causes = Failure.causes(exception);
    const failure = causes.find((each) => DomainError.is(each));

    // name the paths of the first schema error, whose stack does not show which parse failed
    const invalid = causes.find((each): each is schema.Error => each instanceof schema.Error);
    const issues = invalid?.issues.map((issue) => issueOf(issue));

    return {
        "error.type": errorType(failure ?? exception),
        ...(failure === undefined ? {} : { [REASON_ATTRIBUTE]: failure.toCallError().reason }),
        ...(issues === undefined ? {} : { [ISSUES_ATTRIBUTE]: issues }),
        "exception.type": exception.name,
        "exception.message": Failure.message(exception),
        "exception.stacktrace": sections.join("\n"),
        "exception.escaped": isEscaped,
    };
}

/** List the first line of each cause in a stack trace `exceptionAttributes` wrote. */
export function exceptionCauses(stacktrace: string): string[] {
    return stacktrace
        .split("\n")
        .filter((line) => line.startsWith(CAUSE_PREFIX))
        .map((line) => line.slice(CAUSE_PREFIX.length));
}

/** Annotate a span with an escaping failure, as the exception event its captured log carries. */
export function recordSpanException(span: Span, error: unknown): void {
    span.addEvent(EXCEPTION_EVENT, exceptionAttributes(error, true));
}

/** Read an error's stack, else its name and message. */
function stackOf(error: Error): string {
    return error.stack === undefined || error.stack === ""
        ? `${error.name}: ${error.message}`
        : error.stack;
}

/** Make an error of a thrown non-Error, its kind as the name and its JSON as the message. */
function thrownError(value: unknown): Error {
    // name the value by its class, else its type
    const kind =
        typeof value === "object" && value !== null
            ? Object.prototype.toString.call(value).slice("[object ".length, -1)
            : typeof value;

    // read it as JSON, else as text
    let text: string;
    try {
        text = JSON.stringify(value) ?? String(value);
    } catch {
        text = String(value);
    }
    const error = new Error(text);
    error.name = kind;

    return error;
}

/** Describe a schema issue as its dotted path and its code, the code alone at the root. */
function issueOf(issue: schema.Issue): string {
    const path = issue.path.map((key) => String(key)).join(".");

    return path === "" ? issue.code : `${path}: ${issue.code}`;
}

/** Read a failure's error type: its call error code, else its own code, else its name. */
function errorType(exception: Error): string {
    // the call error code a domain error reports
    if (DomainError.is(exception)) {
        return exception.toCallError().code;
    }
    // the failure's own code, such as a system error's
    else if ("code" in exception && typeof exception.code === "string") {
        return exception.code;
    }
    // the failure's name
    else {
        return exception.name;
    }
}
