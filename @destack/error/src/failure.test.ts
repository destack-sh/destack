import { schema } from "@destack/schema";
import { expect, test } from "vitest";
import { CallErrorCode, type DomainError, ERROR_CONDITIONS } from "./error.ts";
import { Failure, FailureReason } from "./failure.ts";

/** A domain failure whose code differs from the call error it converts to. */
class NoteError extends Error implements DomainError {
    /** The note's callers, who receive the failure. */
    readonly audience = "caller";

    /** Convert the failure to the call error a caller receives. */
    toCallError(): Failure {
        return {
            code: "NOT_FOUND",
            reason: "NOTE_NOT_FOUND",
            domain: "@destack/note",
            message: this.message,
            data: { note: "note-1" },
        };
    }
}

test("describe failures", () => {
    const coded = Object.assign(new Error("moved"), { code: "MISDIRECTED_REQUEST", data: [1] });
    const reasoned = Object.assign(new Error("taken"), {
        code: "CONFLICT",
        reason: "NAME_EXISTS",
        domain: "@destack/note",
    });
    const named = Object.assign(new Error("closed"), { code: "ECONNREFUSED" });
    const answered = Object.assign(new Error("down"), { status: 503 });

    expect([
        Failure.of(new NoteError("note note-1 not found")),
        Failure.of(coded),
        Failure.of(reasoned),
        Failure.of(named),
        Failure.of(answered),
        Failure.of("text"),
    ]).toEqual([
        {
            code: "NOT_FOUND",
            reason: "NOTE_NOT_FOUND",
            domain: "@destack/note",
            message: "note note-1 not found",
            data: { note: "note-1" },
        },
        {
            code: "MISDIRECTED_REQUEST",
            reason: "MISDIRECTED_REQUEST",
            domain: "http",
            message: "moved",
            data: [1],
        },
        { code: "CONFLICT", reason: "NAME_EXISTS", domain: "@destack/note", message: "taken" },
        {
            code: "SERVICE_UNAVAILABLE",
            reason: "SERVICE_UNAVAILABLE",
            domain: "http",
            message: "closed",
        },
        {
            code: "SERVICE_UNAVAILABLE",
            reason: "SERVICE_UNAVAILABLE",
            domain: "http",
            message: "down",
        },
        {
            code: "INTERNAL_SERVER_ERROR",
            reason: "INTERNAL_SERVER_ERROR",
            domain: "http",
            message: "text",
        },
    ]);
});

test("describe a failure's attributes with its server's trace", () => {
    const failure = Failure.http("INTERNAL_SERVER_ERROR", "internal server error");

    // expect the trace only where a failure has one
    expect([
        Failure.attributes({ ...failure, data: { traceId: "01a2963e7fc4299aac5b363e7b168a15" } }),
        Failure.attributes(failure),
    ]).toEqual([
        {
            "error.type": "INTERNAL_SERVER_ERROR",
            "destack.error.reason": "INTERNAL_SERVER_ERROR",
            "error.message": "internal server error",
            "destack.error.trace": "01a2963e7fc4299aac5b363e7b168a15",
        },
        {
            "error.type": "INTERNAL_SERVER_ERROR",
            "destack.error.reason": "INTERNAL_SERVER_ERROR",
            "error.message": "internal server error",
        },
    ]);
});

test("roundtrip failures", () => {
    const failure: Failure = {
        code: "CONFLICT",
        reason: "NAME_EXISTS",
        domain: "@destack/note",
        message: "taken",
        data: [1],
    };
    const cause = new Error("unique");
    const raised = Failure.error(failure, { cause });

    expect([Failure.of(raised), raised.cause, Failure.status(failure)]).toEqual([
        failure,
        cause,
        409,
    ]);
});

test("read response failures", async () => {
    const reasoned = Response.json(
        { code: "GONE", reason: "NOTE_MOVED", domain: "@destack/note", message: "moved away" },
        { status: 410 },
    );
    const answered = Response.json({ code: "GONE", message: "moved away" }, { status: 410 });
    const proxied = new Response("bad gateway", { status: 502 });
    const unknown = new Response("teapot", { status: 418 });

    expect([
        await Failure.read(reasoned),
        await Failure.read(answered),
        await Failure.read(proxied),
        await Failure.read(unknown),
    ]).toEqual([
        { code: "GONE", reason: "NOTE_MOVED", domain: "@destack/note", message: "moved away" },
        { code: "GONE", reason: "GONE", domain: "http", message: "moved away" },
        { code: "BAD_GATEWAY", reason: "BAD_GATEWAY", domain: "http", message: "bad gateway" },
        { code: "BAD_REQUEST", reason: "BAD_REQUEST", domain: "http", message: "teapot" },
    ]);
});

test("refuse to read a response that did not fail", async () => {
    await expect(Failure.read(Response.json({ location: "/board" }))).rejects.toThrow(
        new TypeError("response is not a failure: its status is 200"),
    );
});

test("read suppressed failures", () => {
    // suppress a declared and an undeclared failure with a failed disposal
    const closing = new Error("sandbox gone");
    const later = new Error("compilers did not close", { cause: closing });
    const declared = new SuppressedError(later, new NoteError("note-1 not found"));
    const cause = new Error("exited");
    const internal = new SuppressedError(later, new Error("compiler failed", { cause }));

    // keep a declared original as callers read it, name the later failure on an internal one, and list both chains
    expect([Failure.of(declared), Failure.of(internal), Failure.causes(internal)]).toEqual([
        {
            code: "NOT_FOUND",
            reason: "NOTE_NOT_FOUND",
            domain: "@destack/note",
            message: "note-1 not found",
            data: { note: "note-1" },
        },
        Failure.http("INTERNAL_SERVER_ERROR", "compiler failed, then 'compilers did not close'"),
        [internal, internal.suppressed, cause, later, closing],
    ]);
});

test("list aggregate causes", () => {
    // gather two failures, one with a cause of its own
    const cause = new Error("disk full");
    const first = new Error("first close failed", { cause });
    const second = new Error("second close failed");
    const gathered = new AggregateError([first, second], "closing failed");

    // list the aggregate, then each error with its causes in order
    expect(Failure.causes(gathered)).toEqual([gathered, first, cause, second]);
});

test("name what an aggregate gathers in its message", () => {
    // gather an error, a suppression and thrown values that are not errors
    const suppressed = new SuppressedError(new Error("close failed"), new Error("run failed"));
    const gathered = new AggregateError(
        [new Error("disk full"), suppressed, "stale", 1n, undefined],
        "the servers reported failures",
    );

    // name each in order, a suppression as its original then its later failure, any value as text
    expect(Failure.message(gathered)).toEqual(
        "the servers reported failures: disk full; run failed, then 'close failed'; stale; 1; undefined",
    );
});

test("write schema issues in one line", () => {
    // refuse a value, then two fields
    const address = schema.object({
        lines: schema.array(schema.string().min(1)),
        zone: schema.int(),
    });
    const refused = ["street", { lines: ["street", ""], zone: "8000" }].map(
        (value) => address.safeParse(value).error,
    );

    expect(refused.map((error) => Failure.message(error))).toEqual([
        "Invalid input: expected object, received string",
        "lines.1: Too small: expected string to have >=1 characters; zone: Invalid input: expected number, received string",
    ]);
});

test("read HTTP reason codes", () => {
    expect([401, 402, 403, 409, 410, 507].map((status) => CallErrorCode.of(status))).toEqual([
        "UNAUTHORIZED",
        "PAYMENT_REQUIRED",
        "FORBIDDEN",
        "CONFLICT",
        "GONE",
        "INTERNAL_SERVER_ERROR",
    ]);
});

test("read refused connections", () => {
    const refused = Failure.of(
        Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    );

    expect([refused, Failure.isTransient(refused)]).toEqual([
        {
            code: "SERVICE_UNAVAILABLE",
            reason: "SERVICE_UNAVAILABLE",
            domain: "http",
            message: "connect ECONNREFUSED",
        },
        true,
    ]);
});

test("read aborts as cancelled calls", () => {
    // read the platform's abort, and an error a library names the same
    const message = "signal is aborted without reason";
    const aborts = [
        new DOMException(message, "AbortError"),
        Object.assign(new Error(message), { name: "AbortError" }),
    ];
    const read = aborts.map((aborted) => {
        const cancelled = Failure.of(aborted);

        return {
            cancelled,
            condition: Failure.condition(cancelled),
            isTransient: Failure.isTransient(cancelled),
            isRefusal: Failure.isRefusal(aborted),
        };
    });

    // read each as a cancelled call, neither transient nor refused
    const expected = {
        cancelled: {
            code: "CLIENT_CLOSED_REQUEST",
            reason: "CLIENT_CLOSED_REQUEST",
            domain: "http",
            message,
        },
        condition: "CANCELLED",
        isTransient: false,
        isRefusal: false,
    };
    expect(read).toEqual([expected, expected]);
});

test("read passed deadlines as transient timeouts", () => {
    const passed = new DOMException("The operation timed out.", "TimeoutError");
    const timedOut = Failure.of(passed);

    // read a passed deadline as a transient gateway timeout
    expect({
        timedOut,
        condition: Failure.condition(timedOut),
        isTransient: Failure.isTransient(timedOut),
        isRefusal: Failure.isRefusal(passed),
    }).toEqual({
        timedOut: {
            code: "GATEWAY_TIMEOUT",
            reason: "GATEWAY_TIMEOUT",
            domain: "http",
            message: "The operation timed out.",
        },
        condition: "UNREACHABLE",
        isTransient: true,
        isRefusal: false,
    });
});

test("read conditions from codes", () => {
    // read each reasonless code's condition, and whether a later attempt may pass it
    const read = CallErrorCode.codes.map((code) => {
        const failure = Failure.http(code, "failed");

        return [code, Failure.condition(failure), Failure.isTransient(failure)];
    });

    // read each code a condition answers with back to a condition answering with it
    const answered = new Set<CallErrorCode>(Object.values(ERROR_CONDITIONS));
    const unmirrored = CallErrorCode.codes.filter(
        (code) =>
            answered.has(code) &&
            ERROR_CONDITIONS[Failure.condition(Failure.http(code, "failed"))] !== code,
    );

    expect({ read, unmirrored }).toEqual({
        read: [
            ["BAD_REQUEST", "INVALID", false],
            ["UNAUTHORIZED", "UNAUTHENTICATED", false],
            ["PAYMENT_REQUIRED", "BLOCKED", false],
            ["FORBIDDEN", "DENIED", false],
            ["NOT_FOUND", "NOT_FOUND", false],
            ["METHOD_NOT_SUPPORTED", "UNSUPPORTED", false],
            ["NOT_ACCEPTABLE", "UNSUPPORTED", false],
            ["TIMEOUT", "UNAVAILABLE", true],
            ["CONFLICT", "CONFLICT", true],
            ["GONE", "NOT_FOUND", false],
            ["PRECONDITION_FAILED", "BLOCKED", false],
            ["PAYLOAD_TOO_LARGE", "EXHAUSTED", false],
            ["UNSUPPORTED_MEDIA_TYPE", "INVALID", false],
            ["MISDIRECTED_REQUEST", "MOVED", true],
            ["UNPROCESSABLE_CONTENT", "INVALID", false],
            ["TOO_MANY_REQUESTS", "EXHAUSTED", false],
            ["CLIENT_CLOSED_REQUEST", "CANCELLED", false],
            ["INTERNAL_SERVER_ERROR", "BROKEN", false],
            ["NOT_IMPLEMENTED", "UNSUPPORTED", false],
            ["BAD_GATEWAY", "UNREACHABLE", true],
            ["SERVICE_UNAVAILABLE", "UNAVAILABLE", true],
            ["GATEWAY_TIMEOUT", "UNREACHABLE", true],
        ],
        unmirrored: [],
    });
});

test("declare error kinds", () => {
    const closed = Object.assign(new TypeError("the socket closed"), { code: "ConnectionClosed" });
    const reset = Object.assign(new Error("reset"), { code: "ECONNRESET" });
    const status = Object.assign(new Error("teapot"), { status: 418 });
    const call = Object.assign(new Error("gone"), { code: "NOT_FOUND" });
    const internal = Object.assign(new Error("broken"), { code: "INTERNAL_SERVER_ERROR" });
    const failed = Object.assign(new Error("broken"), { status: 500 });

    expect(
        [
            new NoteError("missing"),
            call,
            closed,
            reset,
            status,
            internal,
            failed,
            new TypeError("x is undefined"),
            "text",
        ].map((error) => Failure.isDeclared(error)),
    ).toEqual([true, true, true, true, true, false, false, false, false]);
});

test("refuse permanent failures", () => {
    const forbidden = Object.assign(new Error("no"), { status: 403 });
    const unavailable = Object.assign(new Error("starting"), { status: 503 });
    const reset = Object.assign(new Error("reset"), { code: "ECONNRESET" });
    const lost = new Error("network connection lost");

    expect(
        [new NoteError("missing"), forbidden, unavailable, reset, lost, "text"].map((error) =>
            Failure.isRefusal(error),
        ),
    ).toEqual([true, true, false, false, false, false]);
});

test("expose declared failures except a host's", () => {
    const host = Object.assign(new NoteError("disk broken"), { audience: "host" });
    const internal = Object.assign(new Error("broken"), { code: "INTERNAL_SERVER_ERROR" });

    expect(
        [new NoteError("missing"), host, internal, new TypeError("x is undefined")].map((error) =>
            Failure.isExposed(error),
        ),
    ).toEqual([true, false, false, false]);
});

test("describe reasonless failures", () => {
    expect(Failure.http("NOT_FOUND", "note not found")).toEqual({
        code: "NOT_FOUND",
        reason: "NOT_FOUND",
        domain: "http",
        message: "note not found",
    });
});

test("validate reason names", () => {
    const reasons = ["NAME_EXISTS", "A", "name_taken", "NAME_", "N".repeat(63), "N".repeat(64)];

    expect(reasons.map((reason) => FailureReason.safeParse(reason).success)).toEqual([
        true,
        false,
        false,
        false,
        true,
        false,
    ]);
});

test("retry recoverable failures", () => {
    const reasons = [
        "REVISION_CONFLICT",
        "SCOPE_MOVED",
        "SERVER_UNAVAILABLE",
        "STORAGE_EXHAUSTED",
        "SOURCE_UNREACHABLE",
        "BUILD_BLOCKED",
        "NOTE_NOT_FOUND",
        "RECORD_BROKEN",
    ];
    const limited = {
        code: "TOO_MANY_REQUESTS",
        reason: "RATE_EXHAUSTED",
        domain: "@destack/test",
        retryAfter: 1000,
    } as const;

    expect([
        ...reasons.map((reason) =>
            Failure.isTransient({ code: "BAD_REQUEST", reason, domain: "@destack/test" }),
        ),
        Failure.isTransient(limited),
    ]).toEqual([true, true, true, false, true, false, false, false, true]);
});
