import type { JsonValue } from "@destack/schema";
import type { Failure } from "./failure.ts";

/** The lowest status of a server's own failure (RFC 9110 15.6). */
const SERVER_ERROR_STATUS = 500;

/** The HTTP status of each call error code: oRPC's codes, and RFC 9110's names beyond them. */
export const CALL_ERROR_STATUSES = {
    BAD_REQUEST: 400,
    UNAUTHORIZED: 401,
    PAYMENT_REQUIRED: 402,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    METHOD_NOT_SUPPORTED: 405,
    NOT_ACCEPTABLE: 406,
    TIMEOUT: 408,
    CONFLICT: 409,
    GONE: 410,
    PRECONDITION_FAILED: 412,
    PAYLOAD_TOO_LARGE: 413,
    UNSUPPORTED_MEDIA_TYPE: 415,
    MISDIRECTED_REQUEST: 421,
    UNPROCESSABLE_CONTENT: 422,
    TOO_MANY_REQUESTS: 429,
    CLIENT_CLOSED_REQUEST: 499,
    INTERNAL_SERVER_ERROR: 500,
    NOT_IMPLEMENTED: 501,
    BAD_GATEWAY: 502,
    SERVICE_UNAVAILABLE: 503,
    GATEWAY_TIMEOUT: 504,
} as const;

/** A call error code. */
export type CallErrorCode = keyof typeof CALL_ERROR_STATUSES;

/** Recognise call error codes and read them from statuses. */
export const CallErrorCode = {
    /** Every call error code. */
    codes: Object.keys(CALL_ERROR_STATUSES).filter((code): code is CallErrorCode =>
        Object.hasOwn(CALL_ERROR_STATUSES, code),
    ),

    /** Report whether a code is a call error code. */
    is(code: string): code is CallErrorCode {
        return Object.hasOwn(CALL_ERROR_STATUSES, code);
    },

    /** Report whether a code is the server's own fault, a server error status (RFC 9110 15.6). */
    isFault(code: CallErrorCode): boolean {
        return CALL_ERROR_STATUSES[code] >= SERVER_ERROR_STATUS;
    },

    /** Read a status's HTTP reason code, else its class's: a bad request or an internal error. */
    of(status: number): CallErrorCode {
        // take the status's code
        const code = Object.entries(CALL_ERROR_STATUSES).find((entry) => entry[1] === status)?.[0];
        if (code !== undefined && CallErrorCode.is(code)) {
            return code;
        }

        return status >= 400 && status < 500 ? "BAD_REQUEST" : "INTERNAL_SERVER_ERROR";
    },
};

/** The conditions a reason ends with, after gRPC's canonical codes, with their call error codes. */
export const ERROR_CONDITIONS = {
    /** Not found, gRPC NOT_FOUND: `<noun> '<value>' not found`. */
    NOT_FOUND: "NOT_FOUND",
    /** Exists, gRPC ALREADY_EXISTS: `<noun> '<value>' already exists`. */
    EXISTS: "CONFLICT",
    /** Conflict, gRPC ABORTED: `cannot <verb> <noun> '<value>': <why>`. */
    CONFLICT: "CONFLICT",
    /** Invalid, gRPC INVALID_ARGUMENT: `<noun> '<value>' is invalid: <what> must …`. */
    INVALID: "BAD_REQUEST",
    /** Required, gRPC INVALID_ARGUMENT: `<what> is required`. */
    REQUIRED: "BAD_REQUEST",
    /** Unauthenticated, gRPC UNAUTHENTICATED: `authentication required: <why>`. */
    UNAUTHENTICATED: "UNAUTHORIZED",
    /** Denied, gRPC PERMISSION_DENIED: `<noun> '<value>' is forbidden: <who> cannot <verb>`. */
    DENIED: "FORBIDDEN",
    /** Blocked, gRPC FAILED_PRECONDITION: `cannot <verb> <noun> '<value>': <why>`. */
    BLOCKED: "PRECONDITION_FAILED",
    /** Exhausted, gRPC RESOURCE_EXHAUSTED: `<noun> '<value>' exceeds <limit>`. */
    EXHAUSTED: "TOO_MANY_REQUESTS",
    /** Unsupported, gRPC UNIMPLEMENTED: `<thing> is not supported`. */
    UNSUPPORTED: "NOT_IMPLEMENTED",
    /** Moved, HTTP 421: `<noun> '<value>' moved to '<where>'`, which a retry there reaches. */
    MOVED: "MISDIRECTED_REQUEST",
    /** Unavailable, gRPC UNAVAILABLE: `<noun> '<value>' is unavailable: <why>`, with a retry. */
    UNAVAILABLE: "SERVICE_UNAVAILABLE",
    /** Unreachable, gRPC DEADLINE_EXCEEDED or upstream: `could not <verb> <noun> '<value>'`. */
    UNREACHABLE: "BAD_GATEWAY",
    /** Cancelled, gRPC CANCELLED: `<what> was cancelled`. */
    CANCELLED: "CLIENT_CLOSED_REQUEST",
    /** Broken, gRPC INTERNAL: `<noun> '<value>' <fact that must never hold>`. */
    BROKEN: "INTERNAL_SERVER_ERROR",
} as const satisfies Readonly<Record<string, CallErrorCode>>;

/** A condition a reason ends with. */
export type ErrorCondition = keyof typeof ERROR_CONDITIONS;

/** The condition of each call error code, for a failure whose reason ends with none. */
export const CODE_CONDITIONS = {
    // map after google.rpc.Code's HTTP mapping, 409 as ABORTED after Google's API clients
    BAD_REQUEST: "INVALID",
    UNAUTHORIZED: "UNAUTHENTICATED",
    FORBIDDEN: "DENIED",
    NOT_FOUND: "NOT_FOUND",
    CONFLICT: "CONFLICT",
    TOO_MANY_REQUESTS: "EXHAUSTED",
    CLIENT_CLOSED_REQUEST: "CANCELLED",
    INTERNAL_SERVER_ERROR: "BROKEN",
    NOT_IMPLEMENTED: "UNSUPPORTED",
    SERVICE_UNAVAILABLE: "UNAVAILABLE",
    GATEWAY_TIMEOUT: "UNREACHABLE",

    // map after Google's API clients
    PRECONDITION_FAILED: "BLOCKED",
    METHOD_NOT_SUPPORTED: "UNSUPPORTED",

    // map after RFC 9110: a client may repeat a timed out request, and retry a misdirected one elsewhere
    TIMEOUT: "UNAVAILABLE",
    MISDIRECTED_REQUEST: "MOVED",

    // map the remaining codes to the condition whose code they refine
    PAYMENT_REQUIRED: "BLOCKED",
    NOT_ACCEPTABLE: "UNSUPPORTED",
    GONE: "NOT_FOUND",
    PAYLOAD_TOO_LARGE: "EXHAUSTED",
    UNSUPPORTED_MEDIA_TYPE: "INVALID",
    UNPROCESSABLE_CONTENT: "INVALID",
    BAD_GATEWAY: "UNREACHABLE",
} as const satisfies Readonly<Record<CallErrorCode, ErrorCondition>>;

/** The conditions a gateway reports for a peer's failed status, after gRPC's HTTP mapping. */
export type PeerCondition = "NOT_FOUND" | "UNAVAILABLE" | "UNREACHABLE" | "BROKEN";

/** The statuses of a peer asking for a later attempt: overloaded or limiting (RFC 9110 15.6.4). */
const PEER_UNAVAILABLE_STATUSES: ReadonlySet<number> = new Set([429, 503]);

/** A reason: what failed, then its condition, such as INSTALLATION_NOT_FOUND. */
export type Reason = `${string}_${ErrorCondition}`;

/** The conditions, the longest first, so a reason's suffix matches its longest condition. */
const CONDITIONS = Object.keys(ERROR_CONDITIONS)
    .filter((name): name is ErrorCondition => Object.hasOwn(ERROR_CONDITIONS, name))
    .toSorted((left, right) => right.length - left.length);

/** Read conditions from reasons. */
export const ErrorCondition = {
    /** Check whether a name is an error condition. */
    is(name: string): name is ErrorCondition {
        return Object.hasOwn(ERROR_CONDITIONS, name);
    },

    /** Read the condition a reason ends with, refusing one that ends with none. */
    of(reason: string): ErrorCondition {
        const found = ErrorCondition.find(reason);
        if (found === undefined) {
            throw new TypeError(`reason '${reason}' must end with an error condition`);
        }

        return found;
    },

    /** Read the condition of a peer's failed status, after gRPC's HTTP mapping. */
    peer(status: number): PeerCondition {
        // answer a missing resource as missing
        const code = CallErrorCode.of(status);
        if (code === "NOT_FOUND" || code === "GONE") {
            return "NOT_FOUND";
        }
        // answer a peer asking for a wait as unavailable
        else if (PEER_UNAVAILABLE_STATUSES.has(status)) {
            return "UNAVAILABLE";
        }
        // read any other fault, timeout or answer as unreachable
        else if (CallErrorCode.isFault(code) || code === "TIMEOUT") {
            return "UNREACHABLE";
        }
        // read any other refusal as the gateway's own fault
        else {
            return "BROKEN";
        }
    },

    /** Find the condition a reason ends with, the longest when several match. */
    find(reason: string): ErrorCondition | undefined {
        return CONDITIONS.find((condition) => reason.endsWith(`_${condition}`));
    },
};

/** A package's failure that knows the call error its caller receives. */
export interface DomainError extends Error {
    /** Whether the failure is for callers or for the host alone. */
    readonly audience: ErrorAudience;
    /** Convert the failure to the call error a caller receives. */
    readonly toCallError: () => Failure;
}

/** Recognise a package's failures that know the call error their caller receives. */
export const DomainError = {
    /** Report whether a value is an error with a call error. */
    is(value: unknown): value is DomainError {
        return (
            value instanceof Error &&
            "toCallError" in value &&
            typeof value.toCallError === "function" &&
            "audience" in value &&
            (value.audience === "caller" || value.audience === "host")
        );
    },
};

/** Who a family's failures are for: callers, or the host alone, which callers see as internal. */
export type ErrorAudience = "caller" | "host";

/** A failure of one reason a family declares, as a caller receives it. */
export class FamilyError<
    ReasonName extends string = string,
    Data extends JsonValue | undefined = JsonValue | undefined,
>
    extends Error
    implements DomainError
{
    /** The package whose reason it is. */
    readonly domain: string;
    /** The failure's stable cause within its package. */
    readonly reason: ReasonName;
    /** The call error code a caller receives. */
    readonly code: CallErrorCode;
    /** The structured details, checked against the reason's schema, absent without one. */
    readonly data: Data;
    /** The milliseconds until a retry, absent for none. */
    readonly retryAfter: number | undefined;
    /** Who the failure is for, as its family declares. */
    readonly audience: ErrorAudience;

    /** Create a failure of a family's reason. */
    constructor(
        failure: {
            readonly domain: string;
            readonly reason: ReasonName;
            readonly code: CallErrorCode;
            readonly data: Data;
            readonly retryAfter?: number | undefined;
            readonly audience: ErrorAudience;
        },
        message: string,
        options?: ErrorOptions,
    ) {
        // keep the message and cause, and the failure's domain, reason, code, data and wait
        super(message, options);
        this.name = "FamilyError";
        this.domain = failure.domain;
        this.reason = failure.reason;
        this.code = failure.code;
        this.data = failure.data;
        this.retryAfter = failure.retryAfter;
        this.audience = failure.audience;
    }

    /** Convert the failure to the call error a caller receives. */
    toCallError(): Failure {
        return {
            code: this.code,
            reason: this.reason,
            domain: this.domain,
            message: this.message,
            ...(this.data === undefined ? {} : { data: this.data }),
            ...(this.retryAfter === undefined ? {} : { retryAfter: this.retryAfter }),
        };
    }
}
