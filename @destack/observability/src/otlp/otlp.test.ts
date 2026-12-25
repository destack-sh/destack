import { testHost } from "@destack/test/host";
import { Digest, schema } from "@destack/schema";
import { ids } from "@destack/machine/test";
import { refusal, expect, test } from "@destack/test";
import {
    ACTION_EVENT,
    SESSION_EVENTS,
    SESSION_STATUS_ATTRIBUTE,
    VISIT_EVENT,
} from "@destack/telemetry";
import { type TestLog, TestEmitter } from "../test/emitter.ts";
import { NOTES } from "../test/notes.ts";
import { EMITTER_ATTRIBUTES, OtlpExport } from "@destack/telemetry/otlp";
import { OtlpResource } from "./otlp.ts";
import { installation } from "@destack/installation/object";

/** The time the exports record at: 2027-01-15, in Unix milliseconds. */
const START = Date.UTC(2027, 0, 15, 12);

/** The notes installation that emits the exports. */
const NOTES_INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-000000000005");

/** The notes workload instance that emits the exports. */
const NOTES_INSTANCE = schema
    .identifier("instance")
    .parse("instance-01996ab0-0000-7000-8000-000000000006");

/** A second notes workload instance, logging the same lines at the same times. */
const OTHER_INSTANCE = schema
    .identifier("instance")
    .parse("instance-01996ab0-0000-7000-8000-000000000007");

/** A second installation of notes, logging the same lines at the same times. */
const OTHER_INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-000000000008");

/** The digest of the notes build's manifest. */
const NOTES_MANIFEST = Digest.parse(
    "8bdf50d6d97eea3aeea1819f64e41b24dfc909ad0d1e5e6edfd7c7ed48b24bd1",
);

/** The notes workload, its exports carrying the emitter its machine forwards them for. */
const emitter = new TestEmitter(
    {
        "service.name": NOTES.name,
        [EMITTER_ATTRIBUTES.installation]: NOTES_INSTALLATION,
        [EMITTER_ATTRIBUTES.instance]: NOTES_INSTANCE,
        [EMITTER_ATTRIBUTES.build]: NOTES_MANIFEST,
    },
    { name: NOTES.name, version: NOTES.version },
);

/** The microseconds in a millisecond. */
const MICROSECONDS = 1000;

/** The trace the scenarios record in, 32 hexadecimal digits. */
const TRACE = "a".repeat(32);

/** The span the scenarios record in, 16 hexadecimal digits. */
const SPAN = "b".repeat(16);

/** A metrics export of a delta counter increment and a cumulative one. */
function metricsExport(time: number) {
    const dataPoints = [{ timeUnixNano: TestEmitter.nanoseconds(time), asInt: "2" }];

    return emitter.metrics([
        { name: "note.saves", sum: { aggregationTemporality: 1, dataPoints } },
        { name: "note.render.cumulative", sum: { aggregationTemporality: 2, dataPoints } },
    ]);
}

/** Decode a logs export in a scope, answering its records' identities. */
async function identities(scope: string, exported: unknown) {
    const decoded = await OtlpResource.decode(
        new OtlpExport("logs", exported),
        scope,
        testHost().crypto,
    );

    return decoded.flatMap((each) => each.events.log.map((record) => record.id));
}

/** Decode an export in the space, answering its refusal. */
function decode(signal: "logs" | "metrics", body: unknown) {
    return refusal(OtlpResource.decode(new OtlpExport(signal, body), ids.space, testHost().crypto));
}

/** Emit as a page of the notes installation, under a person or none. */
function pageEmitter(person?: string) {
    return new TestEmitter(
        {
            [EMITTER_ATTRIBUTES.installation]: NOTES_INSTALLATION,
            [EMITTER_ATTRIBUTES.build]: NOTES_MANIFEST,
            ...(person === undefined ? {} : { [EMITTER_ATTRIBUTES.person]: person }),
        },
        { name: NOTES.name, version: NOTES.version },
    );
}

test("decode under the emitter", async () => {
    // read a span for dana in her session and two records, one of them for nobody, in the notes instance's resource
    const [traced] = await OtlpResource.decode(
        new OtlpExport(
            "traces",
            emitter.traces([
                {
                    trace: TRACE,
                    span: SPAN,
                    name: "note.rename",
                    start: START,
                    end: START + 2,
                    status: 2,
                    attributes: {
                        "enduser.id": "dana",
                        "session.id": "session-1",
                        "sensitive.email": "dana@example.com",
                    },
                },
            ]),
        ),
        ids.space,
        testHost().crypto,
    );
    const [logged] = await OtlpResource.decode(
        new OtlpExport(
            "logs",
            emitter.logs([
                { time: START, name: "note.saved", severity: 9, trace: TRACE, span: SPAN },
                {
                    time: START + 1,
                    name: "note.conflict",
                    severity: 13,
                    attributes: { attempts: 2, "sensitive.token": "secret" },
                },
            ]),
        ),
        ids.space,
        testHost().crypto,
    );

    // stamp each with the forwarder's installation, instance and build, keep dana's email apart and drop the unclaimed token
    const stamp = {
        installation: installation.reference(ids.space, NOTES_INSTALLATION),
        build: NOTES_MANIFEST,
    };
    const instrumentation = { name: NOTES.name, version: NOTES.version };
    expect({
        emitter: traced?.emitter,
        spans: traced?.events.span.map(({ id: _id, ...span }) => span),
        logs: logged?.events.log.map(({ id: _id, ...record }) => record),
    }).toEqual({
        emitter: {
            scope: ids.space,
            installation: NOTES_INSTALLATION,
            instance: NOTES_INSTANCE,
            build: NOTES_MANIFEST,
        },
        spans: [
            {
                time: START * MICROSECONDS,
                ...stamp,
                name: "note.rename",
                trace: TRACE,
                span: SPAN,
                parent: null,
                status: "error",
                duration: 2 * MICROSECONDS,
                issue: null,
                session: "session-1",
                person: "dana",
                attributes: {},
                data: {
                    annotations: [],
                    links: [],
                    instance: NOTES_INSTANCE,
                    instrumentation,
                    personal: { email: "dana@example.com" },
                },
            },
        ],
        logs: [
            {
                time: START * MICROSECONDS,
                ...stamp,
                name: "note.saved",
                severity: 9,
                trace: TRACE,
                span: SPAN,
                issue: null,
                session: null,
                person: null,
                attributes: {},
                data: { instance: NOTES_INSTANCE, instrumentation },
            },
            {
                time: (START + 1) * MICROSECONDS,
                ...stamp,
                name: "note.conflict",
                severity: 13,
                trace: null,
                span: null,
                issue: null,
                session: null,
                person: null,
                attributes: { attempts: 2 },
                data: { instance: NOTES_INSTANCE, instrumentation },
            },
        ],
    });
});

test("identify records across retries", async () => {
    // read one export twice in the space, once in another scope, and the same line from other emitters
    const line = { time: START, name: "note.saved", severity: 9 };
    const exported = emitter.logs([line]);
    const otherInstance = emitter.with({ [EMITTER_ATTRIBUTES.instance]: OTHER_INSTANCE });
    const otherInstallation = emitter.with({
        [EMITTER_ATTRIBUTES.installation]: OTHER_INSTALLATION,
    });
    const otherVersion = new TestEmitter(emitter.resource, { ...emitter.scope, version: "2.0.0" });
    const identified = {
        first: await identities(ids.space, exported),
        retried: await identities(ids.space, exported),
        otherScope: await identities("space-01996ab0-0000-7000-8000-0000000000ff", exported),
        otherInstance: await identities(ids.space, otherInstance.logs([line])),
        otherInstallation: await identities(ids.space, otherInstallation.logs([line])),
        otherVersion: await identities(ids.space, otherVersion.logs([line])),
        page: await identities(
            ids.space,
            pageEmitter("user-01996ab0-0000-7000-8000-0000000000aa").logs([line]),
        ),
        otherPage: await identities(
            ids.space,
            pageEmitter("user-01996ab0-0000-7000-8000-0000000000ab").logs([line]),
        ),
    };

    // keep a retried export's identity, and give another scope and each other emitter their own
    expect(identified).toEqual({
        first: ["log-b5f65aad-6c92-84e1-bc22-ff3f60cc8775"],
        retried: ["log-b5f65aad-6c92-84e1-bc22-ff3f60cc8775"],
        otherScope: ["log-cb45eef1-9394-82a6-ba4a-ed272ae444f4"],
        otherInstance: ["log-8652604b-7e12-887c-9ddd-3b6eb12968c6"],
        otherInstallation: ["log-cbb7aa07-01ec-894a-b472-3ccdd0994db9"],
        otherVersion: ["log-dbf1c4f1-24a8-81e5-a7af-ca28251b723a"],
        page: ["log-6f3ad013-048a-89c1-99d3-427ca0511b8d"],
        otherPage: ["log-b6d80970-63a2-81ee-8f02-124eabd9a7db"],
    });
});

test("refuse a cumulative metric", async () => {
    expect(await decode("metrics", metricsExport(START))).toEqual([
        "BAD_REQUEST",
        "TEMPORALITY_INVALID",
        "metric 'note.render.cumulative' is invalid: cumulative and must export deltas",
    ]);
});

test("refuse incomplete records", async () => {
    // read a logs export of one record, then of the same record without its time
    const logs = (records: readonly TestLog[]) => decode("logs", emitter.logs(records));
    const timed = emitter.logs([{ time: START, name: "note.saved", severity: 9 }]);
    const untimed = {
        resourceLogs: timed.resourceLogs.map((group) => ({
            ...group,
            scopeLogs: group.scopeLogs.map((scoped) => ({
                ...scoped,
                logRecords: scoped.logRecords.map(({ timeUnixNano: _time, ...record }) => record),
            })),
        })),
    };

    // write a delta sum point without a value, and an explicit-bucket histogram
    const points = [{ timeUnixNano: TestEmitter.nanoseconds(START) }];
    const unvalued = emitter.metrics([
        { name: "note.saves", sum: { aggregationTemporality: 1, dataPoints: points } },
    ]);
    const bucketed = emitter.metrics([
        { name: "note.render", histogram: { aggregationTemporality: 1, dataPoints: [] } },
    ]);

    // refuse each with its own reason
    expect({
        unnamed: await logs([{ time: START, name: "" }]),
        untimed: await decode("logs", untimed),
        unrouted: await logs([{ time: START, name: VISIT_EVENT }]),
        nameless: await logs([{ time: START, name: ACTION_EVENT }]),
        unended: await logs([{ time: START, name: SESSION_EVENTS.end }]),
        unknown: await logs([
            {
                time: START,
                name: SESSION_EVENTS.end,
                attributes: { [SESSION_STATUS_ATTRIBUTE]: "lost" },
            },
        ]),
        unvalued: await decode("metrics", unvalued),
        bucketed: await decode("metrics", bucketed),
    }).toEqual({
        unnamed: ["BAD_REQUEST", "LOG_EVENT_REQUIRED", "log record event name is required"],
        untimed: [
            "BAD_REQUEST",
            "LOG_TIME_REQUIRED",
            "time of log record 'note.saved' is required",
        ],
        unrouted: ["BAD_REQUEST", "VISIT_ROUTE_REQUIRED", "visit route is required"],
        nameless: ["BAD_REQUEST", "ACTION_NAME_REQUIRED", "action name is required"],
        unended: ["BAD_REQUEST", "SESSION_STATUS_REQUIRED", "session end status is required"],
        unknown: [
            "BAD_REQUEST",
            "SESSION_STATUS_INVALID",
            `session status "lost" is invalid: must be a known status`,
        ],
        unvalued: [
            "BAD_REQUEST",
            "POINT_VALUE_REQUIRED",
            "point value of metric 'note.saves' is required",
        ],
        bucketed: [
            "BAD_REQUEST",
            "METRIC_INVALID",
            "metric 'note.render' is invalid: must be a delta sum, gauge or exponential histogram",
        ],
    });
});

test("take a page's person", async () => {
    // export as a page, whose machine stamps no instance, verified as a person or anonymous
    const verifiedPerson = "user-01996ab0-0000-7000-8000-0000000000aa";
    const claimed = [{ time: START, name: "note.saved", attributes: { "enduser.id": "dana" } }];

    // keep the verified person and the person a workload's record names, and refuse a page's claim of dana
    const refusedClaim = [
        "FORBIDDEN",
        "PERSON_DENIED",
        "person 'dana' is forbidden: unverified machine",
    ];
    expect({
        verified: await personsOf(
            pageEmitter(verifiedPerson).logs([{ time: START, name: "note.saved" }]),
        ),
        workload: await personsOf(emitter.logs(claimed)),
        forged: await decode("logs", pageEmitter(verifiedPerson).logs(claimed)),
        anonymous: await decode("logs", pageEmitter().logs(claimed)),
    }).toEqual({
        verified: [verifiedPerson],
        workload: ["dana"],
        forged: refusedClaim,
        anonymous: refusedClaim,
    });
});

/** Decode a logs export in the space, reading the person of each log record. */
async function personsOf(exported: unknown): Promise<(string | null)[]> {
    const resources = await OtlpResource.decode(
        new OtlpExport("logs", exported),
        ids.space,
        testHost().crypto,
    );

    return resources.flatMap((resource) => resource.events.log.map((event) => event.person));
}
