import { schema } from "@destack/schema";
import { expect, expectTypeOf, test } from "vitest";
import { defineErrorFamily, type RetryAfterOption } from "./family.ts";
import { Failure } from "./failure.ts";

/** A note package's errors, one with typed data. */
const NoteError = defineErrorFamily(
    {
        reasons: {
            NOTE_NOT_FOUND: {},
            NOTE_BLOCKED: {
                data: schema.object({ holder: schema.string().min(3) }),
                description: "Someone else edits the note.",
            },
        },
    },
    { package: { name: "@destack/note" } },
);

/** A note server's errors, one of them unavailable. */
const NoteServerError = defineErrorFamily(
    { reasons: { NOTE_UNAVAILABLE: {} } },
    { package: { name: "@destack/note" } },
);

/** Another package's errors with a reason of the same name. */
const PageError = defineErrorFamily(
    { reasons: { NOTE_NOT_FOUND: {} } },
    { package: { name: "@destack/page" } },
);

test("declare a package's reasons", () => {
    // fail with a reason without data and one with data
    const missing = NoteError.of("NOTE_NOT_FOUND", "note note-1 not found");
    const locked = NoteError.of("NOTE_BLOCKED", "cannot edit note 'note-1': locked", {
        data: { holder: "ada" },
        cause: missing,
    });

    // decode failures as a call returns them
    const decoded = Failure.error(missing.toCallError());
    const received = Failure.error(locked.toCallError());
    const foreign = Failure.error({ ...locked.toCallError(), data: { holder: 7 } });

    // convert, recognise and describe them
    expect({
        calls: [missing.toCallError(), locked.toCallError()],
        cause: locked.cause,
        is: [
            NoteError.is(missing),
            NoteError.is(missing, "NOTE_NOT_FOUND"),
            NoteError.is(missing, "NOTE_BLOCKED"),
            PageError.is(missing),
            NoteError.is(new Error("note note-1 not found")),
            NoteError.is(decoded, "NOTE_NOT_FOUND"),
            PageError.is(decoded),
            NoteError.is(received, "NOTE_BLOCKED"),
            NoteError.is(foreign, "NOTE_BLOCKED"),
        ],
        data: NoteError.is(received, "NOTE_BLOCKED") ? received.data : undefined,
        described: NoteError.describe(),
        descriptions: [
            NoteError.description(locked.toCallError()),
            NoteError.description(missing.toCallError()),
            PageError.description(locked.toCallError()),
        ],
    }).toEqual({
        calls: [
            {
                code: "NOT_FOUND",
                reason: "NOTE_NOT_FOUND",
                domain: "@destack/note",
                message: "note note-1 not found",
            },
            {
                code: "PRECONDITION_FAILED",
                reason: "NOTE_BLOCKED",
                domain: "@destack/note",
                message: "cannot edit note 'note-1': locked",
                data: { holder: "ada" },
            },
        ],
        cause: missing,
        is: [true, true, false, false, false, true, false, true, false],
        data: { holder: "ada" },
        described: [
            { domain: "@destack/note", reason: "NOTE_NOT_FOUND", code: "NOT_FOUND" },
            { domain: "@destack/note", reason: "NOTE_BLOCKED", code: "PRECONDITION_FAILED" },
        ],
        // read the text of a reason with one, none without, and none for another domain
        descriptions: ["Someone else edits the note.", undefined, undefined],
    });
});

test("refuse invalid data", () => {
    // fail with a holder shorter than the schema allows
    let issues: unknown;
    try {
        NoteError.of("NOTE_BLOCKED", "cannot edit note 'note-1': locked", {
            data: { holder: "a" },
        });
    } catch (error) {
        issues = error instanceof schema.Error ? error.issues : error;
    }

    // refuse it with the schema's one issue on the holder
    expect(issues).toEqual([
        {
            origin: "string",
            code: "too_small",
            minimum: 3,
            inclusive: true,
            path: ["holder"],
            message: "Too small: expected string to have >=3 characters",
        },
    ]);
});

test("state a wait on unavailable failures alone", () => {
    // state a wait on an unavailable note
    const unavailable = NoteServerError.of("NOTE_UNAVAILABLE", "note is unavailable: moving", {
        retryAfter: 1500,
    });

    // take a wait on unavailable and exhausted reasons, and refuse it on others
    expectTypeOf<RetryAfterOption<"NOTE_UNAVAILABLE">>().toEqualTypeOf<{
        readonly retryAfter?: number;
    }>();
    expectTypeOf<RetryAfterOption<"NOTE_EXHAUSTED">>().toEqualTypeOf<{
        readonly retryAfter?: number;
    }>();
    expectTypeOf<RetryAfterOption<"NOTE_NOT_FOUND">>().toEqualTypeOf<{
        readonly retryAfter?: never;
    }>();

    // carry the wait to the call error a caller receives
    expect(Failure.of(unavailable)).toEqual({
        code: "SERVICE_UNAVAILABLE",
        reason: "NOTE_UNAVAILABLE",
        domain: "@destack/note",
        message: "note is unavailable: moving",
        retryAfter: 1500,
    });
});

test("declare family audiences", () => {
    // declare one family of each audience and fail with each
    const HostError = defineErrorFamily(
        { reasons: { DISK_BROKEN: {} }, audience: "host" },
        { package: { name: "@destack/disk" } },
    );
    const full = HostError.of("DISK_BROKEN", "the disk at /var/data is full");
    const missing = NoteError.of("NOTE_NOT_FOUND", "note note-1 not found");

    expect([NoteError.audience, missing.audience, HostError.audience, full.audience]).toEqual([
        "caller",
        "caller",
        "host",
        "host",
    ]);
});

test("read a peer's failed statuses as a gateway", () => {
    const SyncError = defineErrorFamily(
        {
            reasons: {
                SOURCE_NOT_FOUND: {},
                SOURCE_UNAVAILABLE: {},
                SOURCE_UNREACHABLE: {},
                SOURCE_BROKEN: {},
            },
        },
        { package: { name: "@destack/sync" } },
    );
    const read = (status: number) =>
        Failure.of(SyncError.peer("SOURCE", status, "could not read", { retryAfter: 2000 }));

    // read each status as a gateway
    expect(
        [404, 410, 429, 503, 408, 500, 502, 200, 400, 401, 403].map((status) => {
            const failure = read(status);

            return [status, failure.reason, failure.retryAfter, Failure.isTransient(failure)];
        }),
    ).toEqual([
        [404, "SOURCE_NOT_FOUND", undefined, false],
        [410, "SOURCE_NOT_FOUND", undefined, false],
        [429, "SOURCE_UNAVAILABLE", 2000, true],
        [503, "SOURCE_UNAVAILABLE", 2000, true],
        [408, "SOURCE_UNREACHABLE", undefined, true],
        [500, "SOURCE_UNREACHABLE", undefined, true],
        [502, "SOURCE_UNREACHABLE", undefined, true],
        [200, "SOURCE_UNREACHABLE", undefined, true],
        [400, "SOURCE_BROKEN", undefined, false],
        [401, "SOURCE_BROKEN", undefined, false],
        [403, "SOURCE_BROKEN", undefined, false],
    ]);
});
