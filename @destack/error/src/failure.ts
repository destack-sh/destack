import { JsonValue, schema } from "@destack/schema";
import {
    CALL_ERROR_STATUSES,
    CallErrorCode,
    CODE_CONDITIONS,
    DomainError,
    ErrorCondition,
    FamilyError,
} from "./error.ts";

/** The conditions a later attempt may get past: a lost race, a move, an outage, a lost peer. */
const TRANSIENT_CONDITIONS: ReadonlySet<ErrorCondition> = new Set([
    "CONFLICT",
    "MOVED",
    "UNAVAILABLE",
    "UNREACHABLE",
]);

/** The error codes of failed connections in Node and Bun, which a retry may reach. */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "ConnectionRefused",
    "ConnectionClosed",
    "FailedToOpenSocket",
]);

/** The lowest status of a failed response: a client error (RFC 9110 15.5). */
const FAILURE_STATUS = 400;

/** The telemetry attribute with a failure's reason, beside its code in error.type. */
export const REASON_ATTRIBUTE = "destack.error.reason";

/** The telemetry attribute with a failure's server trace. */
export const TRACE_ATTRIBUTE = "destack.error.trace";

/** The details of an unexpected failure: its server trace. */
export const FailureTrace = schema.object({
    /** The trace's identifier. */
    traceId: schema.string(),
});
/** The details of an unexpected failure: its server trace. */
export type FailureTrace = schema.Infer<typeof FailureTrace>;

/** The domain of failures without a package's reason: HTTP, whose status code is their reason. */
export const HTTP_DOMAIN = "http";

/** A failure's stable cause within its domain, as gRPC's ErrorInfo reason is (AIP-193). */
export const FailureReason = schema
    .string()
    .max(63)
    .regex(/^[A-Z][A-Z0-9_]+[A-Z0-9]$/u);

/** The schema of a call's failure. */
const failureSchema = schema.object({
    /** The call error code, such as CONFLICT. */
    code: schema.enum(CallErrorCode.codes),
    /** The failure's stable cause within its domain, such as REVISION_STALE. */
    reason: FailureReason,
    /** The package whose reason it is, such as @destack/object, or http. */
    domain: schema.string().min(1),
    /** The readable message. */
    message: schema.string(),
    /** The structured details. */
    data: schema.json().exactOptional(),
    /** The milliseconds until a retry, as Retry-After states it (RFC 9110 10.2.3). */
    retryAfter: schema.number().nonnegative().exactOptional(),
});
/** How a call failed: the call error a caller receives, as plain values. */
export type Failure = schema.Infer<typeof failureSchema>;

/** The causes of an error read at most, which also ends a cycle of causes. */
const MAX_CAUSES = 8;

/** How a call failed, how a thrown value reads as one, and how one raises again. */
export const Failure = Object.assign(failureSchema, {
    /** List a thrown error and the errors that caused it, nearest first. */
    causes(error: unknown): Error[] {
        // follow the causes up to the bound
        const causes: Error[] = [];
        const pending: unknown[] = [error];
        while (pending.length > 0 && causes.length <= MAX_CAUSES) {
            const each = pending.shift();
            if (!(each instanceof Error)) {
                continue;
            }
            causes.push(each);

            // follow a suppression's original, then its later failure
            if (each instanceof SuppressedError) {
                pending.unshift(each.suppressed, each.error);
            }
            // follow each error an aggregate gathers
            else if (each instanceof AggregateError) {
                const gathered: unknown[] = each.errors;
                pending.unshift(...gathered);
            }
            // follow the cause
            else {
                pending.unshift(each.cause);
            }
        }

        return causes;
    },

    /** Read the failure a thrown value declares, absent for an undeclared one. */
    find(error: unknown): Failure | undefined {
        // read a failure another suppressed as the original's, whose callers never read the later one
        if (error instanceof SuppressedError) {
            return Failure.find(error.suppressed);
        }
        // read a domain error as the call error it converts to
        else if (DomainError.is(error)) {
            return error.toCallError();
        }
        // read a call error by its code, reason and details
        else if (
            error instanceof Error &&
            "code" in error &&
            typeof error.code === "string" &&
            CallErrorCode.is(error.code)
        ) {
            const data =
                "data" in error && error.data !== undefined
                    ? { data: JsonValue.of(error.data) }
                    : {};
            const wait =
                "retryAfter" in error && typeof error.retryAfter === "number"
                    ? { retryAfter: error.retryAfter }
                    : {};
            const named = FailureReason.safeParse("reason" in error ? error.reason : undefined);
            const reason = named.success ? named.data : undefined;
            const domain =
                "domain" in error && typeof error.domain === "string" ? error.domain : undefined;

            return {
                ...Failure.http(error.code, error.message),
                ...(reason === undefined || domain === undefined ? {} : { reason, domain }),
                ...data,
                ...wait,
            };
        }
        // read an abort as its owner cancelling the call
        else if (Failure.isAbort(error)) {
            return Failure.http("CLIENT_CLOSED_REQUEST", error.message);
        }
        // read a passed deadline as google.rpc.Code's DEADLINE_EXCEEDED, its HTTP 504
        else if (error instanceof DOMException && error.name === "TimeoutError") {
            return Failure.http("GATEWAY_TIMEOUT", error.message);
        }
        // read a failed connection as the peer being unavailable
        else if (Failure.isUnavailable(error)) {
            return Failure.http("SERVICE_UNAVAILABLE", error.message);
        }
        // read an error with only an HTTP status by the status's code
        else if (error instanceof Error && "status" in error && typeof error.status === "number") {
            return Failure.http(CallErrorCode.of(error.status), error.message);
        }
        // leave any other thrown value undeclared
        else {
            return undefined;
        }
    },

    /** Describe a failure as OpenTelemetry error attributes. */
    attributes(failure: Failure): Record<string, string> {
        const trace = FailureTrace.safeParse(failure.data);

        return {
            "error.type": failure.code,
            [REASON_ATTRIBUTE]: failure.reason,
            "error.message": failure.message,
            ...(trace.success ? { [TRACE_ATTRIBUTE]: trace.data.traceId } : {}),
        };
    },

    /** Describe a thrown value as the failure its caller receives. */
    of(error: unknown): Failure {
        // read an undeclared value as an internal failure with its message
        return Failure.find(error) ?? Failure.http("INTERNAL_SERVER_ERROR", Failure.message(error));
    },

    /** Read a thrown value's message, naming what a suppression or an aggregate holds. */
    message(error: unknown): string {
        // name the original, then the failure that suppressed it
        if (error instanceof SuppressedError) {
            return `${Failure.message(error.suppressed)}, then '${Failure.message(error.error)}'`;
        }
        // name each error an aggregate gathers
        else if (error instanceof AggregateError) {
            const gathered: unknown[] = error.errors;

            return `${error.message}: ${gathered.map((each) => Failure.message(each)).join("; ")}`;
        }
        // write the issues of a schema error in one line
        else if (error instanceof schema.Error) {
            return error.issues
                .map(({ path, message }) =>
                    path.length === 0 ? message : `${path.map(String).join(".")}: ${message}`,
                )
                .join("; ");
        }
        // read an error's own message, and any other value as text
        else {
            return error instanceof Error ? error.message : String(error);
        }
    },

    /** Report whether a thrown value declares a failure other than an internal one. */
    isDeclared(error: unknown): boolean {
        const failure = Failure.find(error);

        return failure !== undefined && failure.code !== "INTERNAL_SERVER_ERROR";
    },

    /** Report whether a thrown value is a declared failure its caller may read. */
    isExposed(error: unknown): boolean {
        const isForHost = DomainError.is(error) && error.audience === "host";

        return Failure.isDeclared(error) && !isForHost;
    },

    /** Report whether a thrown value is a failed connection, the peer being unavailable. */
    isUnavailable(error: unknown): error is Error & { readonly code: string } {
        return (
            error instanceof Error &&
            "code" in error &&
            typeof error.code === "string" &&
            UNAVAILABLE_CODES.has(error.code)
        );
    },

    /** Report whether a thrown value is an abort, by its name as the DOM and its peers write it. */
    isAbort(error: unknown): error is Error {
        return error instanceof Error && error.name === "AbortError";
    },

    /** Report whether a thrown value refuses for good: declared, lasting and uncancelled. */
    isRefusal(error: unknown): error is Error {
        return (
            error instanceof Error &&
            Failure.isDeclared(error) &&
            Failure.isFinal(Failure.of(error))
        );
    },

    /** Report whether a failure refuses for good: declared, lasting and uncancelled. */
    isFinal(failure: Pick<Failure, "code" | "reason" | "domain" | "retryAfter">): boolean {
        const isLasting = !Failure.isTransient(failure);
        const isCancelled = Failure.condition(failure) === "CANCELLED";

        return failure.code !== "INTERNAL_SERVER_ERROR" && isLasting && !isCancelled;
    },

    /** Read a failure's condition: an HTTP failure's by its code, a package's by its reason. */
    condition(failure: Pick<Failure, "code" | "reason" | "domain">): ErrorCondition {
        return failure.domain === HTTP_DOMAIN
            ? CODE_CONDITIONS[failure.code]
            : ErrorCondition.of(failure.reason);
    },

    /** Report whether a later attempt may succeed, by the failure's condition. */
    isTransient(failure: Pick<Failure, "code" | "reason" | "domain" | "retryAfter">): boolean {
        const condition = Failure.condition(failure);

        // retry an exhausted resource only when it says when (AIP-194 RetryInfo)
        if (condition === "EXHAUSTED") {
            return failure.retryAfter !== undefined;
        }
        // retry a lost race, a move, an unavailable or unreachable peer
        else {
            return TRANSIENT_CONDITIONS.has(condition);
        }
    },

    /** Report whether a service or its connection is down for now, by the failure's condition. */
    isOutage(failure: Pick<Failure, "code" | "reason" | "domain">): boolean {
        const condition = Failure.condition(failure);

        return condition === "UNAVAILABLE" || condition === "UNREACHABLE";
    },

    /** Create a failure without a package reason, with the code as the reason. */
    http(code: CallErrorCode, message: string): Failure {
        return { code, reason: code, domain: HTTP_DOMAIN, message };
    },

    /** Raise a received failure again as the error of its family. */
    error(failure: Failure, options?: ErrorOptions): FamilyError {
        return new FamilyError(
            { ...failure, data: failure.data, audience: "caller" },
            failure.message,
            options,
        );
    },

    /** Read the HTTP status of a failure's code. */
    status(failure: Failure): number {
        return CALL_ERROR_STATUSES[failure.code];
    },

    /** Whether a response failed: its status is a client or server error. */
    isFailed(response: Pick<Response, "status">): boolean {
        return response.status >= FAILURE_STATUS;
    },

    /** Read the failure of a failed response, from the body or else from the status and text. */
    async read(response: Pick<Response, "text" | "status">): Promise<Failure> {
        // refuse a response that did not fail
        if (!Failure.isFailed(response)) {
            throw new TypeError(`response is not a failure: its status is ${response.status}`);
        }

        // read the body's failure
        const text = await response.text();
        const answered = failureSchema
            .partial({ reason: true, domain: true })
            .strip()
            .safeParse(JsonValue.parse(text));
        if (!answered.success) {
            return Failure.http(CallErrorCode.of(response.status), text);
        }
        const { reason, domain, ...failure } = answered.data;

        return reason === undefined || domain === undefined
            ? { ...Failure.http(failure.code, failure.message), ...failure }
            : { ...failure, reason, domain };
    },
});
