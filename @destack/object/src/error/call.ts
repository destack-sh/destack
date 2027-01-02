import {
    ErrorEvent,
    fallbackORPCErrorStatus,
    ORPCError,
    type ORPCErrorCode,
    type ORPCErrorJSON,
    type ORPCErrorOptions,
} from "@orpc/client";
import { type MaybeOptionalOptions, resolveMaybeOptionalOptions } from "@orpc/shared";

import { JsonValue, present, schema } from "@destack/schema";
import { type Environment, HttpServer, type Level } from "@destack/environment";
import { recordSpanException, TelemetryScope, trace } from "@destack/telemetry";
import { ValidationError } from "@orpc/contract";
import {
    DomainError,
    CALL_ERROR_STATUSES,
    Failure,
    type CallErrorCode,
    type FamilyError,
    FailureReason,
    type FailureTrace,
    HTTP_DOMAIN,
} from "@destack/error";
import { PartitionRoute, ScopeMove } from "./detail.ts";
import { ObjectError, refuseInput } from "./error.ts";

/** The failures every procedure declares to oRPC, by status alone, keeping a thrown one as is. */
export const DECLARED_ERRORS = {
    NOT_IMPLEMENTED: { status: CALL_ERROR_STATUSES.NOT_IMPLEMENTED },
    UNAUTHORIZED: { status: CALL_ERROR_STATUSES.UNAUTHORIZED },
    PAYMENT_REQUIRED: { status: CALL_ERROR_STATUSES.PAYMENT_REQUIRED },
    FORBIDDEN: { status: CALL_ERROR_STATUSES.FORBIDDEN },
    NOT_FOUND: { status: CALL_ERROR_STATUSES.NOT_FOUND },
    CONFLICT: { status: CALL_ERROR_STATUSES.CONFLICT },
    PRECONDITION_FAILED: { status: CALL_ERROR_STATUSES.PRECONDITION_FAILED },
    MISDIRECTED_REQUEST: { status: CALL_ERROR_STATUSES.MISDIRECTED_REQUEST },
    UNPROCESSABLE_CONTENT: { status: CALL_ERROR_STATUSES.UNPROCESSABLE_CONTENT },
    TOO_MANY_REQUESTS: { status: CALL_ERROR_STATUSES.TOO_MANY_REQUESTS },
    SERVICE_UNAVAILABLE: { status: CALL_ERROR_STATUSES.SERVICE_UNAVAILABLE },
    GATEWAY_TIMEOUT: { status: CALL_ERROR_STATUSES.GATEWAY_TIMEOUT },
} as const satisfies Partial<Record<CallErrorCode, { readonly status: number }>>;

/** The data the failures of some declared codes carry, which their errors validate when made. */
export const ERROR_DATA = {
    /** Where the call's scope is served: another machine, or another partition. */
    MISDIRECTED_REQUEST: schema.union([ScopeMove, PartitionRoute]),
} as const;

/** What a call failure has beside its code, as gRPC's ErrorInfo beside its status. */
export type CallErrorOptions<Data> = ORPCErrorOptions<Data> & {
    /** The failure's stable cause within its domain, such as REVISION_STALE. */
    readonly reason: string;
    /** The package whose reason it is, such as @destack/object, or http. */
    readonly domain: string;
    /** The readable message. */
    readonly message: string;
    /** The milliseconds until a retry, absent for none. */
    readonly retryAfter?: number | undefined;
};

/** A failure's JSON body: oRPC's, with its reason and domain when a package gave one. */
const CallErrorJson = schema.object({
    /** Whether the procedure declares the failure. */
    defined: schema.boolean(),
    /** The call error code. */
    code: schema.string().min(1),
    /** The HTTP status. */
    status: schema.number().int(),
    /** The readable message. */
    message: schema.string(),
    /** The structured details. */
    data: schema.unknown().exactOptional(),
    /** The failure's stable cause within its domain. */
    reason: FailureReason.exactOptional(),
    /** The package whose reason it is. */
    domain: schema.string().min(1).exactOptional(),
    /** The milliseconds until a retry. */
    retryAfter: schema.number().nonnegative().exactOptional(),
});

/** A call failure: its code and status, its reason within its domain, a message and details. */
export class CallError<Code extends ORPCErrorCode, Data> extends ORPCError<Code, Data> {
    /** The failure's stable cause within its domain. */
    readonly reason: string;
    /** The package whose reason it is. */
    readonly domain: string;
    /** The milliseconds until a retry, absent for none. */
    readonly retryAfter: number | undefined;

    /** Create a failure with the status its code declares. */
    constructor(code: Code, ...rest: MaybeOptionalOptions<CallErrorOptions<Data>>) {
        // take the status and definition its code declares
        const options = resolveMaybeOptionalOptions(rest);
        super(code, {
            ...options,
            status: options.status ?? CallError.status(code),
            defined: options.defined ?? Object.hasOwn(DECLARED_ERRORS, code),
        });

        // record its reason within its domain, and its wait
        this.reason = FailureReason.parse(options.reason);
        this.domain = options.domain;
        this.retryAfter = options.retryAfter;
    }

    /** Describe a failure no package gave a reason, as HTTP's: its code is its reason. */
    static http<Code extends CallErrorCode>(
        code: Code,
        options: { readonly message: string; readonly cause?: unknown },
    ): CallError<Code, undefined> {
        return new CallError(code, { ...options, reason: code, domain: HTTP_DOMAIN });
    }

    /** Write the failure's body: oRPC's, with its reason, domain and wait. */
    override toJSON(): ORPCErrorJSON<Code, Data> & {
        readonly reason: string;
        readonly domain: string;
        readonly retryAfter?: number;
    } {
        return {
            ...super.toJSON(),
            reason: this.reason,
            domain: this.domain,
            ...(this.retryAfter === undefined ? {} : { retryAfter: this.retryAfter }),
        };
    }

    /** Copy the wait a failure's body states into its response's Retry-After header. */
    static async withRetryAfter(response: Response): Promise<Response> {
        // leave a success
        if (response.ok) {
            return response;
        }

        // read the failure's wait from its body, leaving a body that is no failure
        const body: unknown = await response
            .clone()
            .json()
            .catch(() => undefined);
        const retryAfter = CallErrorJson.safeParse(body).data?.retryAfter;
        if (retryAfter === undefined) {
            return response;
        }
        const headers = new Headers(response.headers);
        HttpServer.retryAfter(headers, retryAfter);

        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
        });
    }

    /** Read a failure from its body, a body without a reason as HTTP's, with a cause if given. */
    static fromJson(body: unknown, options?: ErrorOptions): CallError<string, unknown> | undefined {
        // leave a body of no failure to its reader
        const parsed = CallErrorJson.safeParse(body);
        if (!parsed.success) {
            return undefined;
        }

        // read it with its reason, one without as HTTP's
        const { reason, domain, retryAfter, ...read } = parsed.data;

        return new CallError(read.code, {
            ...(reason === undefined || domain === undefined
                ? { reason: read.code, domain: HTTP_DOMAIN }
                : { reason, domain }),
            message: read.message,
            data: read.data,
            retryAfter,
            status: read.status,
            defined: read.defined,
            ...options,
        });
    }

    /** Read a stream's failure event as its call error, absent for any other failure. */
    static fromEvent(error: unknown): CallError<string, unknown> | undefined {
        return error instanceof ErrorEvent ? CallError.fromJson(error.data) : undefined;
    }

    /** Read the status a code declares, else 500. */
    static status(code: ORPCErrorCode): number {
        const statuses: Readonly<Record<string, number>> = CALL_ERROR_STATUSES;

        return statuses[code] ?? fallbackORPCErrorStatus(code, undefined);
    }

    /** Read the call error a failure is when it refuses for good, absent otherwise. */
    static refusal(error: unknown): CallError<string, unknown> | undefined {
        const known = CallError.of(error);
        const isRefused =
            known !== undefined &&
            known.status >= 400 &&
            known.status < 500 &&
            Failure.isRefusal(known);

        return isRefused ? known : undefined;
    }

    /** Report whether a failure is an ended session, which the next sign-in resolves. */
    static isSessionEnd({ reason }: Pick<Failure, "reason">): boolean {
        return reason === "SESSION_UNAUTHENTICATED";
    }

    /** Read the log level of a lasting failure: a warning for an ended session. */
    static level(failure: Pick<Failure, "reason">): Level {
        return CallError.isSessionEnd(failure) ? "warn" : "error";
    }

    /** Await a lookup's object, none when the call finds none. */
    static async found<Found>(lookup: PromiseLike<Found>): Promise<Found | undefined> {
        return await Promise.resolve(lookup).catch((error: unknown) => {
            // answer none for a missing object, and fail otherwise
            if (CallError.of(error)?.code === "NOT_FOUND") {
                return undefined;
            }
            throw error;
        });
    }

    /** Read the data of a failure of a code that declares data. */
    static data(
        error: unknown,
        code: "MISDIRECTED_REQUEST",
    ): schema.Infer<typeof ERROR_DATA.MISDIRECTED_REQUEST> | undefined {
        const failure = CallError.of(error);

        return failure?.code === code ? ERROR_DATA[code].safeParse(failure.data).data : undefined;
    }

    /** Read the data of a response's failure of a code that declares data. */
    static async read(
        response: Response,
        code: "MISDIRECTED_REQUEST",
    ): Promise<schema.Infer<typeof ERROR_DATA.MISDIRECTED_REQUEST> | undefined> {
        // skip other statuses without reading their body
        if (response.status !== CallError.status(code)) {
            return undefined;
        }

        // read the failure in the body, skipping a body that is not JSON, such as another origin's
        const body: unknown = await response
            .clone()
            .json()
            .catch(() => undefined);
        const failure = schema
            .looseObject({ code: schema.literal(code), data: ERROR_DATA[code] })
            .safeParse(body);

        return failure.data?.data;
    }

    /** Send a call, and send it once more when it answers misdirected. */
    static async follow(
        send: (
            misdirected?: schema.Infer<typeof ERROR_DATA.MISDIRECTED_REQUEST>,
        ) => Promise<Response>,
    ): Promise<Response> {
        // answer anything but a misdirection
        const answered = await send();
        const misdirected = await CallError.read(answered, "MISDIRECTED_REQUEST");
        if (misdirected === undefined) {
            return answered;
        }

        // drop the misdirected answer and send once more
        await answered.body?.cancel();

        return send(misdirected);
    }

    /** Read the call error a failure is or has, absent for a failure without one. */
    static of(error: unknown): CallError<string, unknown> | undefined {
        // take a call error as it is, and an oRPC failure as HTTP's with the failure it reports
        if (error instanceof CallError) {
            return error;
        } else if (CallError.is(error)) {
            return new CallError(error.code, {
                reason: error.code,
                domain: HTTP_DOMAIN,
                message: error.message,
                data: error.data,
                status: error.status,
                cause: error.cause,
            });
        }
        // build a domain failure's call error with the failure as its cause
        else if (DomainError.is(error)) {
            const { code, reason, domain, message, data, retryAfter } = error.toCallError();

            return new CallError<CallErrorCode, JsonValue | undefined>(code, {
                reason,
                domain,
                message,
                data,
                retryAfter,
                cause: error,
            });
        }

        return undefined;
    }

    /** Read a failure by who ended the call: its caller, or the server by an abort of its own. */
    static end(error: unknown, signal: AbortSignal | undefined): unknown {
        // end as closed once the caller aborts
        if (signal?.aborted === true) {
            return CallError.http("CLIENT_CLOSED_REQUEST", {
                message: "the caller closed the call",
                cause: error,
            });
        }
        // report another abort as the server stopping
        else if (Failure.isAbort(error)) {
            return CallError.http("SERVICE_UNAVAILABLE", {
                message: "the server stopped the call",
                cause: error,
            });
        }
        // leave any other failure
        else {
            return error;
        }
    }

    /** Convert a failure to an error safe for clients. */
    static report(error: unknown, telemetry: Environment["telemetry"]): CallError<string, unknown> {
        // read the call error, else convert a declared failure such as an abort
        const declaration = Failure.find(error);
        const failure =
            CallError.of(error) ??
            (declaration === undefined
                ? undefined
                : CallError.of(Failure.error(declaration, { cause: error })));

        // describe invalid input by its issues
        if (
            failure !== undefined &&
            failure.code === "BAD_REQUEST" &&
            failure.cause instanceof ValidationError
        ) {
            return present(
                CallError.of(refuseInput(failure.cause.data, failure.cause.issues)),
                "the call error of invalid input",
            );
        }
        // pass on refusals, except a host family's
        else if (failure !== undefined && Failure.isExposed(error)) {
            return failure;
        }

        // capture and hide unexpected failures
        const span = trace.getSpan(telemetry.context.active());
        if (span !== undefined) {
            recordSpanException(span, error);
        }
        TelemetryScope.of(import.meta.destack.package, telemetry).captureException(error, {
            isEscaped: true,
        });

        // return the trace for operators
        const traceId = span?.spanContext().traceId;

        return CallError.http("INTERNAL_SERVER_ERROR", {
            message: "internal server error",
            cause: error,
            ...(traceId === undefined ? {} : { data: { traceId } satisfies FailureTrace }),
        });
    }

    /** Answer a failure as a response. */
    static response(error: unknown, telemetry: Environment["telemetry"]): Response {
        // answer the reported error with its status
        const reported = CallError.report(error, telemetry);
        const response = Response.json(reported.toJSON(), { status: reported.status });
        if (reported.retryAfter !== undefined) {
            HttpServer.retryAfter(response.headers, reported.retryAfter);
        }

        return response;
    }

    /** Refuse a missing object by its identifier, null for an unaddressed one. */
    static missing(
        type: string,
        id: string | null,
        options?: ErrorOptions,
    ): FamilyError<"OBJECT_NOT_FOUND"> {
        const message = id === null ? `${type} not found` : `${type} '${id}' not found`;

        return ObjectError.of("OBJECT_NOT_FOUND", message, options);
    }

    /** Hide a denial as a missing object. */
    static conceal(
        denial: Error,
        type: string,
        id: string | null,
    ): FamilyError<"OBJECT_NOT_FOUND"> {
        return CallError.missing(type, id, { cause: denial });
    }

    /** Find the denial in a failure. */
    static denial(failure: unknown): ORPCError<string, unknown> | undefined {
        // take a 401 or 403, or follow a concealed one
        const known = CallError.of(failure);
        if (known === undefined) {
            return undefined;
        } else if (known.status === 401 || known.status === 403) {
            return known;
        } else if (known.status === 404 && failure instanceof Error) {
            return CallError.denial(failure.cause);
        }

        return undefined;
    }

    /** Report whether a value is a call error. */
    static is(value: unknown): value is ORPCError<string, unknown> {
        return value instanceof ORPCError;
    }
}
