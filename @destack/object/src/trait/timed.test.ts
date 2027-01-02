import { refuseInput } from "../error/error.ts";
import { Timed, timed } from "./timed.ts";
import { intersection, principal, relation, resource, Role, through, union } from "@destack/access";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { PlainDate, present, Repeat, TimeZone } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { Scope } from "@destack/sync";
import { users } from "../../tests/fixture/user.ts";
import {
    authored,
    defineObject,
    definePackage,
    field,
    nested,
    RICH_TEXT,
    shareable,
    tracked,
    type ObjectType,
    presentable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { space } from "../test/space.ts";

/** Requests of a space, each from a start to an end, succeeding or failing. */
const request = defineObject({
    name: "request",
    plural: "requests",
    title: t`${plural(argument("count"), { one: "request", other: "requests" })}`,
    scope: space,
    fields: {
        start: field.time(),
        end: field.time().optional(),
        status: field.enum(["ok", "error"], {
            ok: { title: t`OK`, outcome: "success" },
            error: { title: t`Error`, outcome: "failure" },
        }),
        parent: field.string().optional(),
    },
    access: { permissions: { read: through("scope", "read") } },
    traits: [timed({ start: "start", end: "end" })],
});

/** Queries of a space, each from a start for a length in microseconds. */
const query = defineObject({
    name: "query",
    plural: "queries",
    title: t`${plural(argument("count"), { one: "query", other: "queries" })}`,
    scope: space,
    fields: { start: field.time(), length: field.duration("microsecond") },
    access: { permissions: { read: through("scope", "read") } },
    traits: [timed({ start: "start", duration: "length" })],
});

/** Sprints of a space, each over whole days from a start day to an end day. */
const sprint = defineObject({
    name: "sprint",
    plural: "sprints",
    title: t`${plural(argument("count"), { one: "sprint", other: "sprints" })}`,
    scope: space,
    fields: { startsOn: field.date(), endsOn: field.date().optional() },
    access: { permissions: { read: through("scope", "read") } },
    traits: [timed({ start: "startsOn", end: "endsOn" })],
});

/** Errands of a space, each due on a day. */
const errand = defineObject({
    name: "errand",
    plural: "errands",
    title: t`${plural(argument("count"), { one: "errand", other: "errands" })}`,
    scope: space,
    fields: { dueOn: field.date().optional() },
    access: { permissions: { read: through("scope", "read") } },
    traits: [timed({ start: "dueOn" })],
});

/** Flights of a space, each from a time in one zone to a time in another. */
const flight = defineObject({
    name: "flight",
    plural: "flights",
    title: t`${plural(argument("count"), { one: "flight", other: "flights" })}`,
    scope: space,
    fields: {
        startsAt: field.time(),
        endsAt: field.time(),
        zone: field.string(),
        endZone: field.string(),
    },
    access: { permissions: { read: through("scope", "read") } },
    traits: [timed({ start: "startsAt", end: "endsAt", zone: "zone", endZone: "endZone" })],
});

/** Meetings of a space, each at a time or over whole days, once or repeating. */
const meeting = defineObject(
    {
        name: "meeting",
        plural: "meetings",
        title: t`${plural(argument("count"), { one: "meeting", other: "meetings" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(),
            when: field.variant({
                timed: {
                    title: t`At a time`,
                    members: { startsAt: field.time(), endsAt: field.time(), zone: field.string() },
                },
                days: {
                    title: t`All day`,
                    members: { startsOn: field.date(), endsOn: field.date() },
                },
            }),
            repeat: field.json(Repeat).optional(),
            replaces: field
                .struct({
                    series: field
                        .reference((): ObjectType => meeting)
                        .local()
                        .inverse("changes"),
                    date: field.date(),
                })
                .optional(),
        },
        traits: [
            shareable({}),
            timed({
                in: "when",
                kinds: {
                    timed: { start: "startsAt", end: "endsAt", zone: "zone" },
                    days: { start: "startsOn", end: "endsOn" },
                },
                repeat: "repeat",
                replaces: "replaces",
                by: "write",
            }),
        ],
    },
    (method) => ({ create: method.create() }),
);

/** Meetings beside the platform's own types. */
const meetingPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), meeting],
});

/** Make the days of a trip. */
function trip(startsOn: string, endsOn: string) {
    return { kind: "days" as const, startsOn, endsOn };
}

/** Diaries of a space, whose helpers write lessons without organizing them. */
const diary = defineObject(
    {
        name: "diary",
        plural: "diaries",
        title: t`${plural(argument("count"), { one: "diary", other: "diaries" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        traits: [shareable({}), tracked({ by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** Lessons of a diary, whose price and notes a helper reads while they are open. */
const lesson = defineObject(
    {
        name: "lesson",
        plural: "lessons",
        title: t`${plural(argument("count"), { one: "lesson", other: "lessons" })}`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t`title`),
            when: field
                .variant({
                    days: {
                        title: t`All day`,
                        members: { startsOn: field.date(), endsOn: field.date() },
                    },
                })
                .labeled(t`when`),
            repeat: field
                .json(Repeat)
                .optional()
                .labeled(t`repeat`),
            replaces: field
                .struct({
                    series: field
                        .reference((): ObjectType => lesson)
                        .local()
                        .inverse("changes"),
                    date: field.date(),
                })
                .optional()
                .labeled(t`replaces`),
            helper: field
                .reference(principal.user)
                .optional()
                .relate("helper")
                .labeled(t`helper`),
            price: field
                .integer()
                .default(0)
                .guard({ read: "inspect" })
                .guardWrite("organize")
                .labeled(t`price`),
            notes: field
                .text(RICH_TEXT)
                .guard({ read: "inspect" })
                .labeled(t`notes`),
            isOpen: field
                .boolean()
                .default(false)
                .guardWrite("organize")
                .labeled(t`open`),
        },
        access: {
            attributes: { "is-open": "boolean" },
            relations: { helper: { subjects: [principal.user] } },
            permissions: {
                read: union(relation("helper"), through("parent", "read")),
                write: union(relation("helper"), through("parent", "write")),
                organize: through("parent", "write"),
                inspect: union(
                    through("parent", "read"),
                    intersection(relation("helper"), resource({ "is-open": { eq: true } })),
                ),
            },
            reserved: ["read", "write", "organize", "inspect"],
        },
        traits: [
            nested({ in: diary, add: "write", move: "organize" }),
            timed({
                in: "when",
                kinds: { days: { start: "startsOn", end: "endsOn" } },
                repeat: "repeat",
                replaces: "replaces",
                by: "write",
            }),
            authored({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** Diaries and lessons beside the platform's own types. */
const lessonPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), diary, lesson],
});

/** Open Alice's diary with a daily lesson Bob helps with, whose price and notes he may read. */
async function openLesson(isOpen: boolean) {
    // serve a private space of Alice
    const objects = await TestObjectStore.open({
        packages: [lessonPackage],
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const alice = objects.as(users.alice).client(lessonPackage);
    const { scope } = objects;

    // repeat a lesson each day
    const { id: diaryId } = await alice.diary.create({ scope, title: "Cello" });
    const { id } = await alice.lesson.create({
        scope,
        parent: { id: diaryId },
        title: "Cello",
        when: trip("2027-01-04", "2027-01-04"),
        repeat: { rules: [{ frequency: "daily" }], firstDay: 1, added: [], skipped: [] },
        helper: principal.user.reference(Scope.universe.id, users.bob),
        price: 40,
        notes: [{ text: "Bring the bow" }],
        isOpen,
    });
    const bob = objects.as(users.bob).client(lessonPackage);

    return { objects, alice, bob, scope, id, diaryId };
}

/** Read periods in UTC, at a fixed time now. */
const MOMENT = { timeZone: "UTC", now: 1000 } as const;

/** A day in milliseconds. */
const DAY = 86_400_000;

/** An hour in milliseconds. */
const HOUR = 3_600_000;

test("read periods by an end and by a duration", () => {
    const requests = present(request.timed, "the request times");
    const queries = present(query.timed, "the query times");

    expect({
        byEnd: requests.period({ start: 10, end: 25 }, MOMENT),
        byDuration: queries.period({ start: 10, length: 5000 }, MOMENT),
        open: requests.period({ start: 10, end: null }, MOMENT),
    }).toEqual({
        byEnd: { start: 10, end: 25 },
        byDuration: { start: 10, end: 15 },
        // run an open end to now
        open: { start: 10, end: 1000 },
    });
});

test("write periods back by an end and by a duration", () => {
    const requests = present(request.timed, "the request times");
    const queries = present(query.timed, "the query times");
    const period = { start: 10, end: 25 };

    // write the fields each type's period takes, a duration in its own unit, and read them back
    expect({
        inputs: [requests.inputs, queries.inputs],
        byEnd: requests.values({}, period, MOMENT),
        byDuration: queries.values({}, period, MOMENT),
        back: queries.period(queries.values({}, period, MOMENT), MOMENT),
    }).toEqual({
        inputs: [
            ["start", "end"],
            ["start", "length"],
        ],
        byEnd: { start: 10, end: 25 },
        byDuration: { start: 10, length: 15_000 },
        back: period,
    });
});

test("read and write periods over whole days", () => {
    // read a day's start, the end day through its last instant, and an open end to now
    const times = present(sprint.timed, "the sprint times");
    const zurich = { timeZone: "Europe/Zurich", now: Date.UTC(2026, 11, 10, 12) } as const;
    const start = Date.UTC(2026, 11, 1) - DAY / 24;

    expect({
        closed: times.period({ startsOn: "2026-12-01", endsOn: "2026-12-07" }, zurich),
        open: times.period({ startsOn: "2026-12-01", endsOn: null }, zurich),
        future: times.period({ startsOn: "2026-12-20", endsOn: null }, zurich),
        values: times.values({}, { start, end: start + 7 * DAY }, zurich),
        query: times.query({}, "Europe/Zurich", { start, end: start + 7 * DAY }),
    }).toEqual({
        closed: { start, end: start + 7 * DAY },
        open: { start, end: zurich.now },
        // run an open end at least through its start day
        future: { start: start + 19 * DAY, end: start + 20 * DAY },
        values: { startsOn: "2026-12-01", endsOn: "2026-12-07" },
        query: { where: { startsOn: { lte: "2026-12-07" } }, orderBy: { startsOn: "asc" } },
    });
});

test("move objects to a start, as long as before", () => {
    const requests = present(request.timed, "the request times");
    const queries = present(query.timed, "the query times");
    const sprints = present(sprint.timed, "the sprint times");

    expect({
        closed: requests.move({ start: 100, end: 400 }, 1000, MOMENT),
        open: requests.move({ start: 100, end: null }, 1000, MOMENT),
        duration: queries.move({ start: 100, length: 50_000 }, 1000, MOMENT),
        days: sprints.move({ startsOn: "2026-10-01", endsOn: "2026-10-08" }, 14 * DAY, MOMENT),
        unstarted: requests.move({ start: null, end: null }, 1000, MOMENT),
    }).toEqual({
        closed: { start: 1000, end: 1300 },
        open: { start: 1000, end: null },
        duration: { start: 1000, length: 50_000 },
        days: { startsOn: "1970-01-15", endsOn: "1970-01-22" },
        unstarted: {},
    });
});

test("place a day in the reader's zone and a time at its instant", () => {
    // read 4 January 2027 as a person in Honolulu and one in Auckland
    const times = present(meeting.timed, "the meeting times");
    const errands = present(errand.timed, "the errand times");
    const at = Date.UTC(2027, 0, 4, 9);
    const call = {
        when: { kind: "timed", startsAt: at, endsAt: at + HOUR, zone: "Europe/Zurich" },
        repeat: null,
    };
    const holiday = { when: { kind: "days", startsOn: "2027-01-04", endsOn: "2027-01-05" } };
    const read = (timeZone: TimeZone) => {
        const midnight = TimeZone.instant(timeZone, "2027-01-03", "00:00");
        const window = { start: midnight, end: midnight + 5 * DAY };
        const moment = { timeZone, now: at };

        return {
            call: times.occurrences(call, window, moment).map((each) => each.start - at),
            callOn: times.dates(call, window, moment),
            holidayOn: times.dates(holiday, window, moment),
            errandOn: errands.dates({ dueOn: "2027-01-04" }, window, moment),
        };
    };

    expect({ west: read("Pacific/Honolulu"), east: read("Pacific/Auckland") }).toEqual({
        west: {
            call: [0],
            callOn: ["2027-01-03"],
            holidayOn: ["2027-01-04", "2027-01-05"],
            errandOn: ["2027-01-04"],
        },
        east: {
            call: [0],
            callOn: ["2027-01-04"],
            holidayOn: ["2027-01-04", "2027-01-05"],
            errandOn: ["2027-01-04"],
        },
    });
});

test("repeat forever at one wall time within a window", () => {
    // repeat a ten o'clock call each Monday, across the change to summer time
    const times = present(meeting.timed, "the meeting times");
    const startsAt = Date.UTC(2027, 0, 4, 9);
    const weekly = {
        rules: [{ frequency: "weekly" as const }],
        firstDay: 1,
        added: [],
        skipped: ["2027-04-05"],
    };
    const call = {
        when: { kind: "timed", startsAt, endsAt: startsAt + HOUR, zone: "Europe/Zurich" },
        repeat: weekly,
    };
    const window = { start: Date.UTC(2027, 2, 22), end: Date.UTC(2027, 3, 13) };

    expect(
        times
            .occurrences(call, window, MOMENT)
            .map(({ date, start, end }) => [date, new Date(start).toISOString(), end - start]),
    ).toEqual([
        ["2027-03-22", "2027-03-22T09:00:00.000Z", HOUR],
        ["2027-03-29", "2027-03-29T08:00:00.000Z", HOUR],
        ["2027-04-12", "2027-04-12T08:00:00.000Z", HOUR],
    ]);
});

test("repeat a night at its wall times as the clocks change", () => {
    // repeat Saturday night in Zurich, whose clocks go forward on 28 March 2027
    const zone = "Europe/Zurich";
    const times = present(meeting.timed, "the meeting times");
    const night = {
        when: {
            kind: "timed",
            startsAt: TimeZone.instant(zone, "2027-03-20", "22:00"),
            endsAt: TimeZone.instant(zone, "2027-03-21", "06:00"),
            zone,
        },
        repeat: { rules: [{ frequency: "weekly", count: 2 }], firstDay: 1, added: [], skipped: [] },
    };
    const window = { start: night.when.startsAt, end: night.when.startsAt + 14 * DAY };

    expect(
        times
            .occurrences(night, window, MOMENT)
            .map(({ start, end }) => [TimeZone.time(zone, end), (end - start) / HOUR]),
    ).toEqual([
        ["06:00", 8],
        ["06:00", 7],
    ]);
});

test("move an object within its variant", () => {
    // keep the kind and the time zone, and end as long after as before
    const times = present(meeting.timed, "the meeting times");
    const call = { when: { kind: "timed", startsAt: 100, endsAt: 400, zone: "Asia/Tokyo" } };

    expect({
        property: times.property,
        inputs: times.inputs,
        moved: times.move(call, 1000, MOMENT),
        errand: present(errand.timed, "the errand times").move(
            { dueOn: "2026-10-01" },
            14 * DAY,
            MOMENT,
        ),
    }).toEqual({
        property: "when",
        inputs: ["when"],
        moved: { when: { kind: "timed", startsAt: 1000, endsAt: 1300, zone: "Asia/Tokyo" } },
        errand: { dueOn: "1970-01-15" },
    });
});

test("give an object's days a time, and its time whole days", () => {
    // a night in Tokyo and two days, read in Zurich
    const times = present(meeting.timed, "the meeting's times");
    const moment = { now: 0, timeZone: TimeZone.parse("Europe/Zurich") };
    const night = {
        when: {
            kind: "timed",
            startsAt: Date.UTC(2026, 9, 6, 14),
            endsAt: Date.UTC(2026, 9, 6, 16),
            zone: "Asia/Tokyo",
        },
    };
    const days = { when: { kind: "days", startsOn: "2026-10-08", endsOn: "2026-10-09" } };

    // the night meets two days in Tokyo, and the days start at nine in Zurich
    expect([times.convert(night, "days", moment), times.convert(days, "timed", moment)]).toEqual([
        { when: { kind: "days", startsOn: "2026-10-06", endsOn: "2026-10-07" } },
        {
            when: {
                kind: "timed",
                startsAt: Date.UTC(2026, 9, 8, 7),
                endsAt: Date.UTC(2026, 9, 8, 8),
                zone: "Europe/Zurich",
            },
        },
    ]);
});

test("give an object's start and end other time zones", () => {
    // a flight from Zurich to Tokyo, and a meeting in Tokyo
    const flights = present(flight.timed, "the flight's times");
    const meetings = present(meeting.timed, "the meeting's times");
    const zurich = TimeZone.parse("Europe/Zurich");
    const tokyo = TimeZone.parse("Asia/Tokyo");
    const london = TimeZone.parse("Europe/London");
    const departure = Date.UTC(2026, 9, 6, 11);
    const arrival = Date.UTC(2026, 9, 7, 0);
    const journey = { startsAt: departure, endsAt: arrival, zone: zurich, endZone: tokyo };
    const call = { when: { kind: "timed", startsAt: 0, endsAt: HOUR, zone: tokyo } };
    const days = { when: { kind: "days", startsOn: "2026-10-08", endsOn: "2026-10-09" } };

    expect({
        zones: [flights.zone(journey, "UTC"), flights.endZone(journey, "UTC")],
        single: [meetings.zone(call, "UTC"), meetings.endZone(call, "UTC")],
        hasZone: [meetings.hasZone(call), meetings.hasZone(days)],
        hasEndZone: [flights.hasEndZone(journey), meetings.hasEndZone(call)],
        kinds: [
            meetings.kind(true),
            meetings.kind(false),
            present(errand.timed, "days").kind(true),
        ],

        // the departure is at the same time of day in London, an hour later
        journey: flights.rezone(journey, london, tokyo, MOMENT),
        call: meetings.rezone(call, zurich, zurich, MOMENT),
        days: meetings.rezone(days, zurich, zurich, MOMENT),
    }).toEqual({
        zones: [zurich, tokyo],
        single: [tokyo, tokyo],
        hasZone: [true, false],
        hasEndZone: [true, false],
        kinds: ["days", "timed", undefined],
        journey: { startsAt: departure + HOUR, endsAt: arrival, zone: london, endZone: tokyo },
        call: { when: { kind: "timed", startsAt: 8 * HOUR, endsAt: 9 * HOUR, zone: zurich } },
        days: {},
    });
});

test("end after the start in another time zone, and as before once back", () => {
    // ten to twelve in Zurich
    const times = present(flight.timed, "the flight's times");
    const zurich = TimeZone.parse("Europe/Zurich");
    const tokyo = TimeZone.parse("Asia/Tokyo");
    const startsAt = Date.UTC(2026, 9, 7, 8);
    const morning = { startsAt, endsAt: startsAt + 2 * HOUR, zone: zurich, endZone: zurich };

    // noon in Tokyo is before ten in Zurich, so the end is on the next day
    const away = times.rezone(morning, zurich, tokyo, MOMENT);
    const back = times.rezone(away, zurich, zurich, MOMENT);
    expect([away, back]).toEqual([
        { startsAt, endsAt: Date.UTC(2026, 9, 8, 3), zone: zurich, endZone: tokyo },
        morning,
    ]);
});

test("last a day again once back from another time zone", () => {
    // from ten to ten the next day in Zurich, which is under a day with the end in Tokyo
    const times = present(flight.timed, "the flight's times");
    const zurich = TimeZone.parse("Europe/Zurich");
    const tokyo = TimeZone.parse("Asia/Tokyo");
    const startsAt = Date.UTC(2026, 9, 7, 8);
    const day = { startsAt, endsAt: startsAt + DAY, zone: zurich, endZone: zurich };

    const away = times.rezone(day, zurich, tokyo, MOMENT);
    const back = times.rezone(away, zurich, zurich, MOMENT);
    expect([away, back]).toEqual([
        { startsAt, endsAt: Date.UTC(2026, 9, 8, 1), zone: zurich, endZone: tokyo },
        day,
    ]);
});

test("end at a time of day after the start", () => {
    // two hours from ten, and two days from ten
    const times = present(flight.timed, "the flight's times");
    const zone = TimeZone.parse("UTC");
    const startsAt = Date.UTC(2026, 9, 7, 10);
    const short = { startsAt, endsAt: startsAt + 2 * HOUR, zone, endZone: zone };
    const long = { ...short, endsAt: startsAt + 2 * DAY };

    const ends = [
        times.endAt(short, "13:00", MOMENT),
        times.endAt(short, "09:00", MOMENT),
        times.endAt(long, "09:00", MOMENT),
    ];
    expect(ends.map((each) => each["endsAt"])).toEqual([
        Date.UTC(2026, 9, 7, 13),
        Date.UTC(2026, 9, 8, 9),
        Date.UTC(2026, 9, 9, 9),
    ]);
});

/** Read the times the variant of a type gives its input, absent for none. */
function timesOf(type: ObjectType): Timed | undefined {
    const valueType = type.valueType("when");

    return valueType.kind === "variant" ? valueType.times : undefined;
}

test("give the times of a variant that takes only a period", () => {
    // a visit takes a room beside its times, and a shift may stay open
    const access = { permissions: { read: through("scope", "read") } } as const;
    const kinds = { timed: { start: "startsAt", end: "endsAt" } } as const;
    const visit = defineObject({
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        fields: {
            when: field.variant({
                timed: {
                    title: t`At a time`,
                    members: {
                        startsAt: field.time(),
                        endsAt: field.time(),
                        room: field.string(),
                    },
                },
            }),
        },
        access,
        traits: [timed({ in: "when", kinds })],
    });
    const shift = defineObject({
        name: "shift",
        plural: "shifts",
        title: t`${plural(argument("count"), { one: "shift", other: "shifts" })}`,
        scope: space,
        fields: {
            when: field.variant({
                timed: {
                    title: t`At a time`,
                    members: { startsAt: field.time(), endsAt: field.time().optional() },
                },
            }),
        },
        access,
        traits: [timed({ in: "when", kinds })],
    });
    expect([timesOf(meeting), timesOf(visit), timesOf(shift)]).toEqual([
        meeting.timed,
        undefined,
        undefined,
    ]);
});

test("place a new object over a period", () => {
    const zoned = { now: 0, timeZone: "Asia/Tokyo" };
    const period = { start: 0, end: 14 * DAY };

    // write the kind and the time zone of a variant, and the day of a date
    expect([
        present(meeting.timed, "the meeting times").place(period, zoned),
        present(errand.timed, "the errand times").place(period, zoned),
    ]).toEqual([
        { when: { kind: "timed", startsAt: 0, endsAt: 14 * DAY, zone: "Asia/Tokyo" } },
        { dueOn: "1970-01-01" },
    ]);
});

test("start a new object at the next half hour of the reader's clock", () => {
    // read at one minute past nine in Kathmandu, a quarter hour off UTC's half hours
    const now = Date.UTC(2026, 8, 1, 3, 16);
    const next = present(meeting.timed, "the meeting times").next({
        now,
        timeZone: "Asia/Kathmandu",
    });

    expect(next).toEqual({
        when: {
            kind: "timed",
            startsAt: Date.UTC(2026, 8, 1, 3, 45),
            endsAt: Date.UTC(2026, 8, 1, 4, 45),
            zone: "Asia/Kathmandu",
        },
    });
});

test("write the time zones a new object leaves out", () => {
    const flights = present(flight.timed, "the flight's times");
    const meetings = present(meeting.timed, "the meeting's times");
    const [zurich, tokyo] = ["Europe/Zurich", "Asia/Tokyo"];
    const journey = { startsAt: 0, endsAt: HOUR };
    const days = { when: { kind: "days", startsOn: "2026-10-08", endsOn: "2026-10-09" } };
    const call = { when: { kind: "timed", startsAt: 0, endsAt: HOUR } };

    expect([
        flights.zoned(journey, zurich),
        flights.zoned({ ...journey, zone: tokyo }, zurich),
        flights.zoned({ ...journey, endZone: tokyo }, zurich),
        flights.zoned({ endsAt: HOUR }, zurich),
        meetings.zoned({ title: "Call", ...call }, zurich),
        meetings.zoned(days, zurich),
    ]).toEqual([
        { ...journey, zone: zurich, endZone: zurich },
        { ...journey, zone: tokyo, endZone: tokyo },
        { ...journey, zone: zurich, endZone: tokyo },
        { endsAt: HOUR },
        { title: "Call", when: { ...call.when, zone: zurich } },
        days,
    ]);
});

test("read a window's objects, begun before it or repeating into it", async () => {
    // serve a space's meetings
    await using objects = await TestObjectStore.open({
        packages: [meetingPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(meetingPackage);
    const { scope } = objects;
    const zone = "Europe/Zurich";
    const call = (day: number) => ({
        kind: "timed" as const,
        startsAt: Date.UTC(2027, 0, day, 9),
        endsAt: Date.UTC(2027, 0, day, 10),
        zone,
    });

    // add trips and calls around the week, and a call repeating on workdays
    const repeat: Repeat = {
        rules: [{ frequency: "weekly", byDay: [1, 2, 3, 4, 5].map((day) => ({ day })) }],
        firstDay: 1,
        added: [],
        skipped: ["2027-01-13"],
    };
    const rows = [
        { title: "past trip", when: trip("2027-01-01", "2027-01-10") },
        { title: "long trip", when: trip("2027-01-08", "2027-01-12") },
        { title: "past call", when: call(10) },
        { title: "call", when: call(13) },
        { title: "next call", when: call(18) },
        { title: "standup", when: call(4), repeat },
    ];
    for (const row of rows) {
        await client.meeting.create({ scope, ...row });
    }

    // read the week from Monday 11 January, beside another condition
    const window = {
        start: TimeZone.instant(zone, "2027-01-11", "00:00"),
        end: TimeZone.instant(zone, "2027-01-18", "00:00"),
    };
    const times = present(meeting.timed, "the meeting times");
    const found = await client.meeting.findMany({
        scope,
        where: { AND: [{ title: { ne: "call" } }, times.within(window, zone)] },
        orderBy: { title: "asc" },
    });

    expect(
        found.map((row) => [row.title, times.dates(row, window, { timeZone: zone, now: 0 })]),
    ).toEqual([
        ["long trip", ["2027-01-11", "2027-01-12"]],
        ["standup", ["2027-01-11", "2027-01-12", "2027-01-14", "2027-01-15"]],
    ]);
});

test("split one repeat off its series, then the following ones", async () => {
    // serve a call each Monday at nine in Zurich
    await using objects = await TestObjectStore.open({
        packages: [meetingPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(meetingPackage);
    const { scope } = objects;
    const zone = "Europe/Zurich";
    const at = (date: string, time: string) => TimeZone.instant(zone, date, time);
    const repeat: Repeat = {
        rules: [{ frequency: "weekly" }],
        firstDay: 1,
        added: [],
        skipped: [],
    };
    const { id } = await client.meeting.create({
        scope,
        title: "sync",
        when: {
            kind: "timed",
            startsAt: at("2027-01-04", "09:00"),
            endsAt: at("2027-01-04", "10:00"),
            zone,
        },
        repeat,
    });

    // move 18 January to the afternoon, and every one from 1 February to Tuesday
    const one = await client.meeting.split({
        scope,
        id,
        date: "2027-01-18",
        take: "one",
        period: { start: at("2027-01-18", "14:00"), end: at("2027-01-18", "15:00") },
    });
    await client.meeting.split({
        scope,
        id,
        date: "2027-02-01",
        take: "following",
        period: { start: at("2027-02-02", "09:00"), end: at("2027-02-02", "09:30") },
    });

    // read when each happens until the middle of February
    const times = present(meeting.timed, "the meeting times");
    const window = { start: at("2027-01-01", "00:00"), end: at("2027-02-15", "00:00") };
    const rows = await client.meeting.findMany({ scope });
    const placed = rows
        .map((row) => ({
            role: row.id === id ? "series" : row.id === one.id ? "one" : "following",
            title: row.title,
            replaces: row.replaces,
            times: times
                .occurrences(row, window, { timeZone: zone, now: 0 })
                .map((each) => [
                    each.date,
                    TimeZone.time(zone, each.start),
                    (each.end - each.start) / HOUR,
                ]),
        }))
        .toSorted((left, right) => left.role.localeCompare(right.role));

    expect(placed).toEqual([
        {
            role: "following",
            title: "sync",
            replaces: null,
            times: [
                ["2027-02-02", "09:00", 0.5],
                ["2027-02-09", "09:00", 0.5],
            ],
        },
        {
            role: "one",
            title: "sync",
            replaces: { series: meeting.reference(scope, id), date: "2027-01-18" },
            times: [["2027-01-18", "14:00", 1]],
        },
        {
            role: "series",
            title: "sync",
            replaces: null,
            times: [
                ["2027-01-04", "09:00", 1],
                ["2027-01-11", "09:00", 1],
                ["2027-01-25", "09:00", 1],
            ],
        },
    ]);
});

test("split a repeat at its own time by default", () => {
    // repeat a weekly call over the end of summer time, and weekly days
    const zone = "Europe/Zurich";
    const times = present(meeting.timed, "the meeting times");
    const at = (date: string, time: string) => TimeZone.instant(zone, date, time);
    const repeat = { rules: [{ frequency: "weekly" }], firstDay: 1, added: [], skipped: [] };
    const startsAt = at("2026-10-19", "09:00");
    const call = { kind: "timed", startsAt, endsAt: startsAt + HOUR, zone };
    const days = { kind: "days", startsOn: "2026-10-19", endsOn: "2026-10-20" };
    const split = (when: typeof call | typeof days, take: "one" | "following") =>
        times.split({ id: "x", when, repeat }, { date: "2026-10-26", take }).object["when"];

    // keep the wall time, and both days
    const kept = at("2026-10-26", "09:00");
    const keptDays = { kind: "days", startsOn: "2026-10-26", endsOn: "2026-10-27" };
    expect({
        call: split(call, "one"),
        calls: split(call, "following"),
        days: split(days, "one"),
    }).toEqual({
        call: { kind: "timed", startsAt: kept, endsAt: kept + HOUR, zone },
        calls: { kind: "timed", startsAt: kept, endsAt: kept + HOUR, zone },
        days: keptDays,
    });
});

test("refuse splits a series does not allow, and leave it as it was", async () => {
    // serve a call each Monday at nine, one of them skipped, which Bob may read
    await using objects = await TestObjectStore.open({
        packages: [meetingPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(meetingPackage);
    const { scope } = objects;
    const nine = Date.UTC(2027, 0, 4, 9);
    const { id } = await client.meeting.create({
        scope,
        title: "sync",
        when: { kind: "timed", startsAt: nine, endsAt: nine + HOUR, zone: "UTC" },
        repeat: {
            rules: [{ frequency: "weekly" }],
            firstDay: 1,
            added: [],
            skipped: ["2027-01-11"],
        },
    });
    await client.relationship.create({
        object: meeting.reference(scope, id),
        role: Role.VIEWER,
        subject: principal.user.reference(Scope.universe.id, users.bob),
    });
    const before = await client.meeting.findMany({ scope });

    // split at the skipped date, from the first date on, into whole days, and as Bob
    const period = { start: nine + 14 * DAY, end: nine + 14 * DAY + 2 * HOUR };
    const days = { start: "2027-01-18", end: "2027-01-18" };
    const base = { scope, id, date: "2027-01-18", take: "one", period } as const;
    const refusals = await Promise.allSettled([
        client.meeting.split({ ...base, date: "2027-01-11" }),
        client.meeting.split({ ...base, date: "2027-01-04", take: "following" }),
        client.meeting.split({ ...base, period: days }),
        objects.as(users.bob).client(meetingPackage).meeting.split(base),
    ]);

    // expect a reason each, and the series untouched
    const reasons = refusals.map((each) =>
        each.status === "rejected" && each.reason instanceof Error
            ? each.reason.message
            : each.status,
    );
    expect(reasons).toEqual([
        "invalid input: date: a date the object repeats on",
        "invalid input: date: a date after the first",
        "invalid input: period: instants",
        `permission 'meeting.write' is forbidden: user 'universe/${users.bob}' cannot write meeting '${scope}/${id}'`,
    ]);
    expect(await client.meeting.findMany({ scope })).toEqual(before);
});

test("split a series as a helper, keeping what only its organizer writes", async () => {
    // serve a daily lesson of Alice's diary, open to Bob, its helper
    const { alice, bob, scope, id, diaryId } = await openLesson(true);
    const base = { scope, id, date: "2027-01-06" } as const;

    // try to write the organizer's fields with the period
    const period = { start: "2027-01-07", end: "2027-01-07" };
    const forged = {
        ...period,
        price: 1,
        isOpen: false,
        parent: { id: "diary-1" },
        createdBy: principal.user.reference(Scope.universe.id, users.bob),
    };
    const refusal = await bob.lesson.split({ ...base, take: "one", period: forged }).then(
        () => "done",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(refusal).toBe(
        'invalid input: period: unrecognized keys: "price", "isOpen", "parent", "createdBy"',
    );

    // move one date, then split off the following ones
    const one = await bob.lesson.split({ ...base, take: "one", period });
    const following = await bob.lesson.split({ ...base, date: "2027-01-09", take: "following" });

    // expect the organizer's fields, author and diary on every lesson
    const rows = await alice.lesson.findMany({ scope });
    const read = await Promise.all(
        rows.map(async (row) => ({
            role: row.id === id ? "series" : row.id === one.id ? "one" : "following",
            startsOn: row.when.startsOn,
            price: row.price,
            isOpen: row.isOpen,
            author: row.createdBy?.id,
            editor: row.updatedBy?.id,
            diary: row.parent.id,
            notes: (await alice.lesson.get({ scope, id: row.id })).notes,
        })),
    );
    const same = {
        price: 40,
        isOpen: true,
        author: users.alice,
        editor: users.bob,
        diary: diaryId,
        notes: [{ text: "Bring the bow" }],
    };
    expect(following.type).toBe("lesson");
    expect(read.toSorted((left, right) => left.role.localeCompare(right.role))).toEqual([
        { role: "following", startsOn: "2027-01-09", ...same },
        { role: "one", startsOn: "2027-01-07", ...same },
        { role: "series", startsOn: "2027-01-04", ...same },
    ]);
});

test("refuse a split whose caller cannot read the whole series", async () => {
    // serve a daily lesson whose price and notes Bob, its helper, cannot read
    const { objects, alice, bob, scope, id } = await openLesson(false);
    const before = await alice.lesson.findMany({ scope });

    // split it as Bob, and as Carol, who cannot open the space
    const base = { scope, id, date: "2027-01-06", take: "one" } as const;
    const carol = objects.as(users.carol).client(lessonPackage);
    const refusals = await Promise.all(
        [bob, carol].map((client) =>
            client.lesson.split(base).then(
                () => "done",
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            ),
        ),
    );

    // expect both refused, and the series untouched
    expect(refusals).toEqual([
        `copy of lesson '${scope}/${id}' is forbidden: the caller cannot read all of it`,
        `scope '${scope}' not found`,
    ]);
    expect(await alice.lesson.findMany({ scope })).toEqual(before);
});

test("place timed objects on one axis", () => {
    // span the closed ones and the open one running to now
    const times = present(request.timed, "the request times");
    const axis = times.axis(
        [
            { id: "x", start: 100, end: 150 },
            { id: "y", start: 150, end: 300 },
            { id: "z", start: 120, end: null },
        ],
        MOMENT,
    );

    expect({
        window: axis?.window,
        entries: axis?.entries.map((each) => [each.row["id"], each.start, each.end]),
        empty: times.axis([], MOMENT),
    }).toEqual({
        window: { start: 100, end: 1000 },
        entries: [
            ["x", 100, 150],
            ["y", 150, 300],
            ["z", 120, 1000],
        ],
        empty: undefined,
    });
});

test("mark failures and the critical path", () => {
    // a request whose read runs first and whose write, then its commit, sets the end
    const times = present(request.timed, "the request times");
    const nesting = { id: "id", parent: "parent" };
    const rows = [
        { id: "request", parent: null, start: 0, end: 100, status: "ok" },
        { id: "read", parent: "request", start: 5, end: 30, status: "ok" },
        { id: "cache", parent: "request", start: 10, end: 20, status: "error" },
        { id: "write", parent: "request", start: 40, end: 95, status: "ok" },
        { id: "commit", parent: "write", start: 80, end: 94, status: "ok" },
        { id: "log", parent: "write", start: 45, end: 50, status: "ok" },
    ];
    const critical = times.critical(nesting, rows, MOMENT);

    expect({
        outcomes: rows.map((row) => [row.id, request.outcome(row)]),
        critical: rows.filter((row) => critical.has(row)).map((row) => row.id),
    }).toEqual({
        outcomes: [
            ["request", "success"],
            ["read", "success"],
            ["cache", "failure"],
            ["write", "success"],
            ["commit", "success"],
            ["log", "success"],
        ],
        critical: ["request", "read", "write", "commit", "log"],
    });
});

test("refuse a repeat without a time zone, and a period that ends before it starts", () => {
    // repeat at a time each reader would read in their own zone
    const alarm = defineObject({
        name: "alarm",
        plural: "alarms",
        title: t`${plural(argument("count"), { one: "alarm", other: "alarms" })}`,
        scope: space,
        fields: { startsAt: field.time(), repeat: field.json(Repeat).optional() },
        access: { permissions: { read: through("scope", "read") } },
    });

    expect(() => Timed.of(alarm, { start: "startsAt", repeat: "repeat" })).toThrow(
        new TypeError("'repeat' repeats times without a time zone field"),
    );

    // split a weekly call into one that ends before it starts
    const call = {
        id: "call",
        when: { kind: "timed", startsAt: 0, endsAt: HOUR, zone: "UTC" },
        repeat: { rules: [{ frequency: "weekly" }], firstDay: 1, added: [], skipped: [] },
    };
    const period = { start: 7 * DAY + HOUR, end: 7 * DAY };

    expect(() =>
        present(meeting.timed, "the meeting times").split(call, {
            date: "1970-01-08",
            take: "one",
            period,
        }),
    ).toThrow(
        refuseInput({ period }, [{ path: ["period"], message: "an end at or after the start" }]),
    );
});

test("tell whole days from times", () => {
    const daily = [request, query, sprint, errand, meeting].map((type) => [
        type.name,
        present(type.timed, `the times of ${type.name}`).isDaily,
    ]);

    expect(daily).toEqual([
        ["request", false],
        ["query", false],
        ["sprint", true],
        ["errand", true],
        ["meeting", false],
    ]);
});

test("refuse times of a field that holds none", () => {
    expect(
        () =>
            defineObject({
                name: "note",
                plural: "notes",
                title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
                scope: space,
                fields: { title: field.string(), length: field.duration("millisecond") },
                access: { permissions: { read: through("scope", "read") } },
                traits: [timed({ start: "title", duration: "length" })],
            }).timed,
    ).toThrow(new TypeError("note is timed by 'title', which is no time or date field"));
});

test.for([
    {
        title: "a time in the reader's time zone",
        when: {
            kind: "timed" as const,
            startsAt: Date.parse("2026-10-23T10:00+02:00"),
            endsAt: Date.parse("2026-10-23T10:30+02:00"),
            zone: "Europe/Zurich",
        },
        date: "2026-10-23",
        text: "Fri, Oct 23, 8:00 – 8:30 AM",
    },
    {
        title: "one whole day",
        when: trip("2026-10-26", "2026-10-26"),
        date: "2026-10-26",
        text: "Mon, Oct 26",
    },
    {
        title: "several whole days",
        when: trip("2026-10-26", "2026-10-28"),
        date: "2026-10-26",
        text: "Mon, Oct 26 – Wed, Oct 28",
    },
    {
        title: "nothing on another date",
        when: trip("2026-10-26", "2026-10-26"),
        date: "2026-10-27",
        text: undefined,
    },
])("write $title", ({ when, date, text }) => {
    const times = present(meeting.timed, "the meeting times");
    const locale = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" });
    const written = times.text({ when, repeat: null }, PlainDate.parse(date), locale, MOMENT);

    // compare with plain spaces, as Intl writes narrow ones
    expect(written?.replaceAll(/\s/gu, " ")).toEqual(text);
});

test("read the time of an object", () => {
    // define a letter by when it was sent, a visit by its start, and a page by its last edit
    const common = {
        title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
        scope: space,
        access: { permissions: { read: through("scope", "read") } },
    } as const;
    const letter = defineObject({
        ...common,
        name: "letter",
        plural: "letters",
        fields: { name: field.string(), sentAt: field.time() },
        traits: [presentable({ time: "sentAt" })],
    });
    const visit = defineObject({
        ...common,
        name: "visit",
        plural: "visits",
        fields: { name: field.string(), day: field.date().optional() },
        traits: [timed({ start: "day" }), presentable({ time: "day" })],
    });
    const page = defineObject({
        ...common,
        name: "page",
        plural: "pages",
        fields: { name: field.string() },
        traits: [presentable({})],
    });

    // read each time in Zurich
    const moment = { now: 0, timeZone: "Europe/Zurich" };
    expect({
        letter: letter.time({ sentAt: 5, updatedAt: 9 }, moment),
        visit: visit.time({ day: "2026-01-02", updatedAt: 9 }, moment),
        undated: visit.time({ day: null, updatedAt: 9 }, moment),
        page: page.time({ updatedAt: 9 }, moment),
    }).toEqual({ letter: 5, visit: Date.UTC(2026, 0, 1, 23), undated: undefined, page: 9 });

    // refuse a field without a time
    const note = defineObject({
        ...common,
        name: "note",
        plural: "notes",
        fields: { name: field.string() },
        traits: [presentable({ time: "name" })],
    });
    expect(() => note.presentation).toThrow(
        "object 'note' presents 'name' as its time, which is not a time or a 'timed' field",
    );
});
