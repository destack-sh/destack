import { sql } from "@destack/db";
import { Failure } from "@destack/error";
import { BATCH_LIMIT } from "@destack/object";
import type { TestCaller } from "@destack/object/test";
import { Digest, present, schema } from "@destack/schema";
import type { EventFilter } from "@destack/event";
import { Installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { ids } from "@destack/machine/test";
import {
    ACTION_EVENT,
    ANALYTICS_ATTRIBUTES,
    SESSION_ATTRIBUTE,
    SESSION_EVENTS,
    SESSION_STATUS_ATTRIBUTE,
    VISIT_EVENT,
} from "@destack/telemetry";
import { expect, refusal, test } from "@destack/test";
import {
    action,
    issue,
    issuePerson,
    log,
    session,
    span,
    type Until,
    visit,
    visitorSalt,
} from "../object/index.ts";
import observabilityPackage from "../package.ts";
import { NOTES, TestObservability } from "../test/index.ts";
import { EMITTER_ATTRIBUTES } from "@destack/telemetry/otlp";

/** The hexadecimal digits of a visitor's hash. */
const VISITOR_DIGITS = 32;

/** The milliseconds in a minute. */
const MINUTE = 60_000;

/** The microseconds in a millisecond, in which events are timed. */
const MICROSECONDS = 1000;

/** The browser a page's export came from, as its machine saw it. */
const BROWSER = {
    [EMITTER_ATTRIBUTES.address]: "203.0.113.7",
    [EMITTER_ATTRIBUTES.userAgent]: "Mozilla/5.0 (Macintosh)",
};

test("store forwarded exports", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();

    // forward two records as the machine, and a record and a failure as the member, who serves nothing
    const forwarded = await fixture.post(
        "logs",
        fixture.emitter.logs([
            { time: now, name: "note.saved", severity: 9 },
            { time: now + 1, name: "note.conflict", severity: 13 },
        ]),
    );
    const refused = await refusal(
        fixture.post(
            "logs",
            fixture.emitter.logs([{ time: now, name: "note.forged", severity: 9 }]),
            fixture.member,
        ),
    );
    const refusedException = await refusal(
        fixture.post(
            "logs",
            fixture.emitter.exceptions([fixture.renameFailure(now, "dana")]),
            fixture.member,
        ),
    );
    await fixture.count();
    const issues = await fixture.space.database.select().from(issue.table);
    const kept = await (
        await fixture.space.store()
    ).events.query(log.eventKind(), { scopes: [ids.space] });

    // post as JSON, to an unknown path, with GET, and as protobuf
    const endpoint = fixture.machine.endpoint(observabilityPackage);
    const exported = JSON.stringify(fixture.emitter.logs([{ time: now + 2, name: "note.saved" }]));
    const answer = async (path: string, request: RequestInit) => {
        const response = await endpoint.fetch(
            new Request(`https://observability.test${path}`, request),
        );

        return [response.status, response.headers.get("allow"), await response.text()];
    };
    const json = { "content-type": "application/json" };
    const answers = [
        await answer("/v1/logs", { method: "POST", headers: json, body: exported }),
        await answer("/v1/profiles", { method: "POST", headers: json, body: exported }),
        await answer("/v1/logs", { method: "GET" }),
        await answer("/v1/logs", {
            method: "POST",
            headers: { "content-type": "application/x-protobuf" },
            body: new Uint8Array([10, 0]),
        }),
    ];

    expect({
        forwarded,
        refused,
        refusedException,
        issues,
        kept: kept.events.map((event) => ({
            name: event.keys.name,
            installationId: event.keys.installationId,
            build: event.keys.build,
        })),
        answers,
    }).toEqual({
        forwarded: 200,
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", "items.0: log not found"],
        // refuse the member's exception, hidden from them, keeping neither its record nor an issue
        refusedException: ["NOT_FOUND", "OBJECT_NOT_FOUND", "items.0: exception not found"],
        issues: [],
        // keep the machine's records alone, stamped with the forwarder's installation and build
        kept: [
            { name: "note.saved", installationId: fixture.notes, build: fixture.manifest },
            { name: "note.conflict", installationId: fixture.notes, build: fixture.manifest },
        ],
        answers: [
            [200, null, "{}"],
            [404, null, ""],
            [405, "POST", ""],
            [415, null, ""],
        ],
    });
});

/** List the spans and logs of the space a caller reads. */
async function readRecords(caller: TestCaller) {
    // list both as the caller
    const client = caller.client(observabilityPackage);
    const spans = await client.span.findMany({ scope: ids.space });
    const logs = await client.log.findMany({ scope: ids.space });

    return {
        spans: spans.map((each) => ({ name: each.name, trace: each.trace })),
        logs: logs.map((each) => each.name),
    };
}

test("list exported spans and logs to the space's owner, none by a role reading every type", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();

    // export a span and a log as the machine, then let the member read every type
    await fixture.post(
        "traces",
        fixture.emitter.traces([
            {
                trace: "1".repeat(32),
                span: "2".repeat(16),
                name: "note.save",
                start: now,
                end: now + 5,
            },
        ]),
    );
    await fixture.post(
        "logs",
        fixture.emitter.logs([{ time: now, name: "note.saved", severity: 9 }]),
    );
    await fixture.allow([{ packageId: observabilityPackage.id, type: null, name: "read" }]);
    const owner = fixture.person(await fixture.space.universe.elevate(fixture.space.owner));

    // list both as each
    expect({ owner: await readRecords(owner), member: await readRecords(fixture.member) }).toEqual({
        owner: {
            spans: [{ name: "note.save", trace: "1".repeat(32) }],
            logs: ["note.saved"],
        },
        member: { spans: [], logs: [] },
    });
});

/** List a page of one log as a caller: its rows, and whether it is the last. */
async function listPage(caller: TestCaller) {
    const { items, cursor } = await caller
        .procedures(observabilityPackage)
        .log.list({ scope: ids.space, limit: 1 });

    return { count: items.length, isOver: cursor === null };
}

/** Count the logs of a minute by name as a caller, or read why it may not. */
async function countNames(caller: TestCaller, from: number) {
    const counted = caller.procedures(observabilityPackage).log.series({
        scope: ids.space,
        fold: "count",
        group: ["name"],
        from: from * MICROSECONDS,
        before: (from + MINUTE) * MICROSECONDS,
    });

    return await counted.then(
        ({ series }) => series.map(({ group }) => group),
        (error: unknown) => Failure.of(error).code,
    );
}

test("end a refused list of logs at once", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();

    // export three logs, then list them one a page as the member and as the owner
    const records = [0, 1, 2].map((each) => ({
        time: now + each,
        name: "note.saved",
        severity: 9,
    }));
    await fixture.post("logs", fixture.emitter.logs(records));
    await fixture.allow([{ packageId: observabilityPackage.id, type: null, name: "read" }]);
    const owner = fixture.person(await fixture.space.universe.elevate(fixture.space.owner));

    expect({ member: await listPage(fixture.member), owner: await listPage(owner) }).toEqual({
        member: { count: 0, isOver: true },
        owner: { count: 1, isOver: false },
    });

    // count them for the owner alone
    expect([await countNames(fixture.member, now), await countNames(owner, now)]).toEqual([
        "FORBIDDEN",
        [{ name: "note.saved" }],
    ]);
});

test("store exports past one append", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();

    // forward one record more than an append takes, as a machine's metrics export can
    const records = Array.from({ length: BATCH_LIMIT + 1 }, (_, index) => ({
        time: now + index,
        name: "note.saved",
    }));
    const forwarded = await fixture.post("logs", fixture.emitter.logs(records));
    const { events } = await fixture.space.store();
    const kept = await Array.fromAsync(events.export(log.eventKind(), { scopes: [ids.space] }));

    expect({ forwarded, kept: kept.length }).toEqual({
        forwarded: 200,
        kept: BATCH_LIMIT + 1,
    });
});

test("count concurrent exceptions once", async () => {
    await using fixture = await TestObservability.open();
    const exported = fixture.emitter.exceptions([
        fixture.renameFailure(fixture.clock.now(), "dana"),
    ]);

    // post the same export twice concurrently, as an exporter's overlapping retry does
    const posted = await Promise.all([
        fixture.post("logs", exported),
        fixture.post("logs", exported),
    ]);
    await fixture.count();

    // keep one issue counting the exception once
    const client = fixture.member.client(observabilityPackage);
    const issues = await client.issue.findMany({ scope: ids.space });
    expect({ posted, counts: issues.map((row) => [row.count, row.people]) }).toEqual({
        posted: [200, 200],
        counts: [[1, 1]],
    });
});

test("manage issue states", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();
    const client = fixture.member.client(observabilityPackage);
    const read = async () =>
        present((await client.issue.findMany({ scope: ids.space }))[0], "the issue");

    // fail, ignore the issue for good, and fail again
    await fixture.post("logs", fixture.emitter.exceptions([fixture.renameFailure(now, "dana")]));
    await fixture.count();
    const opened = await read();
    await client.issue.ignore({
        ...issue.target(opened),
        until: { kind: "never" },
    });
    await fixture.post(
        "logs",
        fixture.emitter.exceptions([fixture.renameFailure(now + 1, "dana")]),
    );
    await fixture.count();
    const ignored = await read();

    // reopen it, which reopens it until its next failure, and refuse a revision the installation never ran
    const reopened = await client.issue.reopen({
        ...issue.target(ignored),
    });
    const foreign = schema
        .identifier("installation-revision")
        .parse("installation-revision-01996ab0-0000-7000-8000-0000000000f9");
    const resolve = (until: Until) =>
        refusal(
            client.issue.resolve({
                ...issue.target(reopened),
                until,
            }),
        );
    const refused = [
        await resolve({ kind: "revision", after: foreign }),
        await resolve({ kind: "count", count: 2 }),
    ];

    expect({
        ignored: [ignored.status, ignored.count, ignored.until],
        reopened: [reopened.status, reopened.until],
        refused,
    }).toEqual({
        ignored: ["ignored", 2, { kind: "never" }],
        reopened: ["unresolved", { kind: "event" }],
        refused: [
            [
                "BAD_REQUEST",
                "REVISION_INVALID",
                `revision '${foreign}' is invalid: not a revision of this installation`,
            ],
            [
                "BAD_REQUEST",
                "UNTIL_INVALID",
                "until count is invalid: the issue counted 2 events, at or past 2",
            ],
        ],
    });
});

test("group failures into issues", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();
    const trace = `${now.toString(16).padStart(12, "0")}${"a".repeat(20)}`;
    const spanId = "b".repeat(16);

    // fail twice for dana and once for erin, and refuse a missing note, which is a declared outcome
    await fixture.post(
        "logs",
        fixture.emitter.exceptions([
            { ...fixture.renameFailure(now, "dana"), trace, span: spanId },
            fixture.renameFailure(now + 1, "dana"),
            fixture.renameFailure(now + 2, "erin"),
            {
                time: now + 3,
                attributes: {
                    "error.type": "NOT_FOUND",
                    "exception.type": "CallError",
                    "exception.message": "no note",
                    "exception.escaped": true,
                },
            },
        ]),
    );

    // annotate the span the first failure was logged in with the same exception,
    //  and cancel another span, which annotates its abort without failing
    await fixture.post(
        "traces",
        fixture.emitter.traces([
            {
                trace,
                span: spanId,
                name: "note.rename",
                start: now - 1,
                end: now + 1,
                status: 2,
                attributes: { "enduser.id": "dana" },
                annotations: [
                    {
                        name: "exception",
                        time: now,
                        attributes: fixture.renameFailure(now, "dana").attributes,
                    },
                ],
            },
            {
                trace,
                span: "c".repeat(16),
                name: "rows",
                start: now + 2,
                end: now + 3,
                status: 0,
                attributes: {},
                annotations: [
                    {
                        name: "exception",
                        time: now + 3,
                        attributes: {
                            "error.type": "CLIENT_CLOSED_REQUEST",
                            "exception.type": "AbortError",
                            "exception.message": "signal is aborted without reason",
                            "exception.escaped": true,
                        },
                    },
                ],
            },
        ]),
    );

    // read the issues as the member, and the issue each event carries
    await fixture.count();
    const client = fixture.member.client(observabilityPackage);
    const issues = async () => await client.issue.findMany({ scope: ids.space });
    const opened = present((await issues())[0], "the issue");
    const { events } = await fixture.space.store();
    const stamped = async () => ({
        logs: (await events.query(log.eventKind(), { scopes: [ids.space] })).events.map(
            (event) => event.keys.issue,
        ),
        spans: (await events.query(span.eventKind(), { scopes: [ids.space] })).events.map(
            (event) => event.keys.issue,
        ),
    });
    const before = await stamped();

    // regress the issue once it fails again after the member resolves it
    await client.issue.resolve({
        ...issue.target(opened),
        until: { kind: "event" },
    });
    await fixture.post(
        "logs",
        fixture.emitter.exceptions([fixture.renameFailure(now + 10, "dana")]),
    );
    await fixture.count();
    const notes = await fixture
        .person(fixture.space.owner)
        .client(installationPackage)
        .installation.get({ scope: ids.space, id: fixture.notes });

    // read the served revision
    const revision = Installation.revision({
        desired: present(notes.desired, "the installation's desired revision"),
        current: present(notes.current, "the installation's current revision"),
        conditions: present(notes.conditions, "the installation's conditions"),
        generation: present(notes.generation, "the installation's generation"),
    });
    expect({
        opened: {
            title: opened.title,
            errorType: opened.errorType,
            culprit: opened.culprit,
            declaration: opened.declaration,
            level: opened.level,
            count: opened.count,
            people: opened.people,
            firstRevision: opened.firstRevision?.id,
        },
        people: (await fixture.space.database.select().from(issuePerson.table))
            .map(({ person }) => person)
            .toSorted(),
        before,
        regressed: (await issues()).map(({ status, count }) => ({ status, count })),
    }).toEqual({
        opened: {
            title: "RangeError: title is too long",
            errorType: "RangeError",
            culprit: `${NOTES.id}/src/note.ts#Note.rename`,
            declaration: `${NOTES.id}/src/note.ts#Note:object:note.rename:method`,
            level: "error",
            count: 4,
            people: 2,
            firstRevision: revision?.id,
        },
        people: ["dana", "erin"],
        before: { logs: [opened.id, opened.id, opened.id, null], spans: [opened.id, null] },
        regressed: [{ status: "regressed", count: 5 }],
    });
});

test("count retried exports once", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();

    // post the same two failures twice, as an exporter retrying a lost response does
    const exported = fixture.emitter.exceptions([
        fixture.renameFailure(now, "dana"),
        fixture.renameFailure(now + 1, "erin"),
    ]);
    await fixture.post("logs", exported);
    await fixture.post("logs", exported);
    await fixture.count();

    // keep each record once, and one issue counting each failure once
    const issues = await fixture.space.database.select().from(issue.table);
    const logs = await (
        await fixture.space.store()
    ).events.query(log.eventKind(), { scopes: [ids.space] });
    expect({
        logs: logs.events.length,
        issues: issues.map(({ count, people }) => ({ count, people })),
    }).toEqual({ logs: 2, issues: [{ count: 2, people: 2 }] });
});

test("log no results of an export", async () => {
    // post a record and a failure
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();
    await fixture.post("logs", fixture.emitter.logs([{ time: now, name: "note.saved" }]));
    await fixture.post("logs", fixture.emitter.exceptions([fixture.renameFailure(now, "dana")]));

    // read the results the log keeps of appended events
    const requests = await fixture.space.database.all(
        sql`SELECT results FROM ${sql.relation("__destack_log")} WHERE kind = 'begin' AND results LIKE '%"ids":%'`,
    );
    expect(requests).toEqual([]);
});

test("record page analytics", async () => {
    // open the space minutes before a UTC midnight
    const midnight = Date.UTC(2026, 9, 17);
    await using fixture = await TestObservability.open(midnight - 5 * MINUTE);
    const now = fixture.clock.now();
    const page = fixture.emitter.with(BROWSER);
    const visited = (time: number) =>
        page.logs([
            {
                time,
                name: VISIT_EVENT,
                attributes: {
                    [ANALYTICS_ATTRIBUTES.route]: "/notes/:id",
                    "session.id": "session-1",
                },
            },
        ]);

    // visit a note, share it, and visit again just past midnight
    await fixture.post("logs", visited(now));
    await fixture.post(
        "logs",
        page.logs([
            {
                time: now + 1,
                name: ACTION_EVENT,
                attributes: { [ANALYTICS_ATTRIBUTES.action]: "note.shared", audience: "space" },
            },
        ]),
    );
    await fixture.simulation.run(midnight + 1);
    await fixture.post("logs", visited(midnight + 1));

    // read the visits once both arrived, the action, the logs and the salts kept
    const { events } = await fixture.space.store();
    const scopes: EventFilter = { scopes: [ids.space] };
    const read = async () => (await events.query(visit.eventKind(), scopes)).events;
    await fixture.simulation.until(async () => (await read()).length === 2);
    const visits = await read();
    const actions = (await events.query(action.eventKind(), scopes)).events;
    const logs = (await events.query(log.eventKind(), scopes)).events;
    const salts = await fixture.space.database.select().from(visitorSalt.table);
    const hashed = async (day: string) => {
        const salt = present(
            salts.find((each) => each.day === day),
            `the salt of ${day}`,
        ).salt;
        const browser = [
            fixture.notes,
            BROWSER[EMITTER_ATTRIBUTES.address],
            BROWSER[EMITTER_ATTRIBUTES.userAgent],
        ];
        const digest = await Digest.of([salt, ...browser].join("\n"), fixture.environment.crypto);

        return digest.slice(0, VISITOR_DIGITS);
    };
    const today = new Date(now).toISOString().slice(0, 10);
    const tomorrow = new Date(midnight).toISOString().slice(0, 10);

    // hash one visitor alike within a day and apart across days, under each day's salt
    expect({
        routes: visits.map((event) => event.keys.route),
        visitors: [visits[0], actions[0], visits[1]].map((event) => event?.keys.visitor),
        logs: logs.length,
        salts: salts.map((salt) => salt.day),
    }).toEqual({
        routes: ["/notes/:id", "/notes/:id"],
        visitors: [await hashed(today), await hashed(today), await hashed(tomorrow)],
        logs: 0,
        salts: [today, tomorrow],
    });
});

test("conceal the data of a visit from a viewer", async () => {
    // record a visit with a path and an address of a person
    await using fixture = await TestObservability.open();
    const attributes = {
        [ANALYTICS_ATTRIBUTES.route]: "/notes/:id",
        [ANALYTICS_ATTRIBUTES.path]: "/notes/secret",
        "enduser.id": "dana",
        "sensitive.email": "dana@example.com",
    };
    const visited = { time: fixture.clock.now(), name: VISIT_EVENT, attributes };
    await fixture.post("logs", fixture.emitter.with(BROWSER).logs([visited]));

    // read it with `read`: `manage` gives both `observe` and `reveal`
    await fixture.allow([{ packageId: observabilityPackage.id, type: null, name: "read" }]);
    const { visit: visits } = fixture.member.procedures(observabilityPackage);
    const target = { spaceId: ids.space };
    const range = { from: 0, before: Number.MAX_SAFE_INTEGER, fold: "count" } as const;
    const where = { "data.path": "/notes/secret" };
    const { items } = await visits.list(target);
    const { series } = await visits.series({ ...target, ...range, group: ["person"] });

    // show the person without the path, and refuse to group, fold or filter by it
    const refused = [
        "BAD_REQUEST",
        "FIELD_INVALID",
        "field 'data.path' is invalid: missing in 'visit'",
    ];
    expect({
        items: items.map(({ person, route, data }) => ({ person, route, data })),
        persons: series.map(({ group }) => group),
        refused: await Promise.all([
            refusal(visits.list({ ...target, where })),
            refusal(visits.series({ ...target, ...range, group: [], where })),
            refusal(visits.series({ ...target, ...range, group: ["person", "data.path"] })),
            refusal(
                visits.series({
                    ...target,
                    ...range,
                    fold: "max",
                    measure: "data.path",
                    group: [],
                }),
            ),
        ]),
    }).toEqual({
        items: [{ person: "dana", route: "/notes/:id", data: undefined }],
        persons: [{ person: "dana" }],
        refused: [refused, refused, refused, refused],
    });
});

test("record session ends", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();

    // end one crashed session after a failure, and one session without failures
    await fixture.post(
        "logs",
        fixture.emitter.logs([
            {
                time: now,
                name: "note.failed",
                severity: 17,
                attributes: { [SESSION_ATTRIBUTE]: "session-1" },
            },
            {
                time: now + 1,
                name: SESSION_EVENTS.end,
                severity: 9,
                attributes: {
                    [SESSION_ATTRIBUTE]: "session-1",
                    [SESSION_STATUS_ATTRIBUTE]: "crashed",
                },
            },
            {
                time: now + 2,
                name: SESSION_EVENTS.end,
                severity: 9,
                attributes: { [SESSION_ATTRIBUTE]: "session-2", [SESSION_STATUS_ATTRIBUTE]: "ok" },
            },
        ]),
    );

    // read the failure's session, and count the sessions per build and status
    const { events } = await fixture.space.store();
    const logs = (await events.query(log.eventKind(), { scopes: [ids.space] })).events;
    const health = await events.series(
        session.eventKind(),
        { scopes: [ids.space] },
        { fold: "count", group: ["build", "status"] },
    );

    // expect the failure in the crashed session, and one crashed and one clean session of the build
    expect({
        sessions: logs.map((event) => event.keys.session),
        health: health
            .map((series) => ({
                build: series.group["build"],
                status: series.group["status"],
                count: series.steps[0]?.value,
            }))
            .toSorted((left, right) => String(left.status).localeCompare(String(right.status))),
    }).toEqual({
        sessions: ["session-1"],
        health: [
            { build: fixture.manifest, status: "crashed", count: 1 },
            { build: fixture.manifest, status: "ok", count: 1 },
        ],
    });
});
