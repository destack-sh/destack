import { ErrorEvent, ORPCError } from "@orpc/client";
import { expect, test } from "@destack/test";
import { schema } from "@destack/schema";
import { CallError } from "./call.ts";
import { ObjectError } from "./error.ts";
import { testSimulation } from "../test/index.ts";

/** The machine a misdirected answer moves the scope to. */
const MOVED = schema.identifier("machine").parse("machine-01996ab0-0000-7000-8000-0000000000e1");

test("decode call errors", () => {
    // decode the body a client reads from a refused call
    const sent = new CallError("MISDIRECTED_REQUEST", {
        reason: "SCOPE_MOVED",
        domain: import.meta.destack.package.name,
        message: "moved",
        data: { machine: "machine-1" },
    });
    const body: unknown = JSON.parse(JSON.stringify(sent.toJSON()));
    const decoded = CallError.fromJson(body);
    const foreign = CallError.of(
        new ORPCError("MISDIRECTED_REQUEST", {
            status: 421,
            message: "moved",
            data: { machine: "machine-1" },
        }),
    );
    expect([read(decoded), read(foreign), CallError.of(new Error("moved"))]).toEqual([
        ["MISDIRECTED_REQUEST", "SCOPE_MOVED", "@destack/object", 421, { machine: "machine-1" }],
        ["MISDIRECTED_REQUEST", "MISDIRECTED_REQUEST", "http", 421, { machine: "machine-1" }],
        undefined,
    ]);
});

test("read failure events", () => {
    // send a starting server's refusal as a stream's failure event, beside another failure
    const refused = ObjectError.of("SERVER_UNAVAILABLE", "server 'host' is unavailable: starting", {
        retryAfter: 1000,
    });
    const event = new ErrorEvent({ data: CallError.of(refused)?.toJSON() });

    // expect the event's whole body with its wait, and nothing for the other failure
    expect({
        decoded: CallError.fromEvent(event)?.toJSON(),
        other: CallError.fromEvent(new TypeError("the socket closed")),
    }).toEqual({
        decoded: {
            defined: true,
            code: "SERVICE_UNAVAILABLE",
            status: 503,
            message: "server 'host' is unavailable: starting",
            data: undefined,
            reason: "SERVER_UNAVAILABLE",
            domain: "@destack/object",
            retryAfter: 1000,
        },
        other: undefined,
    });
});

test("read misdirected answers", async () => {
    // misdirect to a machine and to a partition, and answer otherwise
    const moved = new CallError("MISDIRECTED_REQUEST", {
        reason: "SCOPE_MOVED",
        domain: import.meta.destack.package.name,
        message: `space-1 moves to '${MOVED}'`,
        data: { scope: "space-1", machine: MOVED },
    });
    const partitioned = new CallError("MISDIRECTED_REQUEST", {
        reason: "PARTITION_MOVED",
        domain: import.meta.destack.package.name,
        message: "scope 'room-1' is unavailable: partition 'room-1' serves it",
        data: { scope: "room-1", partition: "room-1" },
    });
    expect([
        CallError.data(moved, "MISDIRECTED_REQUEST"),
        await CallError.read(respond(partitioned), "MISDIRECTED_REQUEST"),
        CallError.data(
            CallError.http("NOT_FOUND", { message: "no space-1" }),
            "MISDIRECTED_REQUEST",
        ),
        await CallError.read(new Response("misdirected", { status: 421 }), "MISDIRECTED_REQUEST"),
    ]).toEqual([
        { scope: "space-1", machine: MOVED },
        { scope: "room-1", partition: "room-1" },
        undefined,
        undefined,
    ]);
});

test("follow a misdirection once", async () => {
    // misdirect every attempt to another machine
    const attempts: unknown[] = [];
    const answered = await CallError.follow(async (misdirected) => {
        attempts.push(misdirected);
        const error = new CallError("MISDIRECTED_REQUEST", {
            reason: "SCOPE_MOVED",
            domain: import.meta.destack.package.name,
            message: `space-1 moves to '${MOVED}'`,
            data: { scope: "space-1", machine: MOVED },
        });

        return Response.json(error.toJSON(), { status: error.status });
    });

    expect([answered.status, attempts]).toEqual([
        421,
        [undefined, { scope: "space-1", machine: MOVED }],
    ]);
});

/** Answer a failure as a server answers it. */
function respond(error: CallError<string, unknown>): Response {
    return Response.json(error.toJSON(), { status: error.status });
}

/** Read a call error's code, reason, domain, status and data. */
function read(error: CallError<string, unknown> | undefined) {
    return error === undefined
        ? undefined
        : [error.code, error.reason, error.domain, error.status, error.data];
}

test("find concealed denials", () => {
    // conceal a refusal behind the scope's absence, and fail with a missing scope alone
    const denial = ObjectError.of(
        "PERMISSION_DENIED",
        "permission 'node.read' is forbidden: user 'universe/user-1' cannot read node 'space-1/node-1'",
        {
            data: {
                permission: {
                    packageId: "package-01996ab0-0000-7000-8000-000000000001",
                    type: "node",
                    name: "read",
                },
                scope: "space-1",
                objectId: "node-1",
            },
        },
    );
    const concealed = ObjectError.of("SCOPE_NOT_FOUND", "scope space-1 not found", {
        cause: denial,
    });
    const missing = ObjectError.of("SCOPE_NOT_FOUND", "scope space-2 not found");

    // read the concealed refusal as the denial, and nothing for the plain missing scope
    const found = CallError.of(CallError.denial(concealed));
    expect([
        found === undefined ? undefined : [found.code, found.message],
        CallError.denial(missing),
    ]).toEqual([
        [
            "FORBIDDEN",
            "permission 'node.read' is forbidden: user 'universe/user-1' cannot read node 'space-1/node-1'",
        ],
        undefined,
    ]);
});

test("conceal a denial exactly as a miss reads", () => {
    // hide a denial of a note, and refuse a missing note of the same identifier
    const denial = ObjectError.of(
        "PERMISSION_DENIED",
        "permission 'note.read' is forbidden: user 'universe/user-1' cannot read note 'space-1/note-1'",
        {
            data: {
                permission: {
                    packageId: "package-01996ab0-0000-7000-8000-000000000001",
                    type: "note",
                    name: "read",
                },
                scope: "space-1",
                objectId: "note-1",
            },
        },
    );
    const concealed = CallError.conceal(denial, "note", "note-1");
    const missing = CallError.missing("note", "note-1");

    // send the same body and status for both, keeping the denial only as the concealed cause
    const sent = [concealed, missing].map((error) => CallError.of(error));
    expect({
        bodies: sent.map((error) => error?.toJSON()),
        statuses: sent.map((error) => error?.status),
        denials: [CallError.denial(concealed), CallError.denial(missing)],
    }).toEqual({
        bodies: [
            {
                defined: true,
                code: "NOT_FOUND",
                status: 404,
                message: "note 'note-1' not found",
                reason: "OBJECT_NOT_FOUND",
                domain: "@destack/object",
            },
            {
                defined: true,
                code: "NOT_FOUND",
                status: 404,
                message: "note 'note-1' not found",
                reason: "OBJECT_NOT_FOUND",
                domain: "@destack/object",
            },
        ],
        statuses: [404, 404],
        denials: [CallError.of(denial), undefined],
    });
});

test("set Retry-After", () => {
    // answer two refusals
    const { telemetry } = testSimulation().environment("test");
    const limited = CallError.response(
        ObjectError.of("RATE_EXHAUSTED", "call rate exceeds its limit", {
            retryAfter: 1500,
        }),
        telemetry,
    );
    const missing = CallError.response(
        ObjectError.of("DATABASE_UNAVAILABLE", "database is unavailable: restarting"),
        telemetry,
    );

    // round waits up to whole seconds
    expect([
        [limited.status, limited.headers.get("retry-after")],
        [missing.status, missing.headers.get("retry-after")],
    ]).toEqual([
        [429, "2"],
        [503, null],
    ]);
});

test("copy waits into Retry-After", async () => {
    // answer a limited call as a procedure does: its refusal as JSON, without the header
    const limited = new CallError("TOO_MANY_REQUESTS", {
        reason: "RATE_EXHAUSTED",
        domain: import.meta.destack.package.name,
        message: "call rate exceeds its limit",
        retryAfter: 1500,
    }).toJSON();
    const answers = await Promise.all(
        [
            Response.json(limited, { status: 429 }),
            Response.json({ text: "hello" }),
            new Response("unavailable", { status: 503 }),
        ].map((response) => CallError.withRetryAfter(response)),
    );

    // set it on the refusal alone, keeping each answer's status and body
    expect(
        await Promise.all(
            answers.map(async (response) => [
                response.status,
                response.headers.get("retry-after"),
                await response.text(),
            ]),
        ),
    ).toEqual([
        [429, "2", JSON.stringify(limited)],
        [200, null, JSON.stringify({ text: "hello" })],
        [503, null, "unavailable"],
    ]);
});

test("answer an abort and a passed deadline by their codes", () => {
    // answer a request its client closed, and one past its deadline
    const { telemetry } = testSimulation().environment("test");
    const answers = [
        new DOMException("The connection was closed.", "AbortError"),
        new DOMException("signal timed out", "TimeoutError"),
    ].map((error) => CallError.response(error, telemetry).status);

    expect(answers).toEqual([499, 504]);
});
