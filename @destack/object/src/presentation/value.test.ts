import { through } from "@destack/access";
import { argument, LocaleTag, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import {
    Hours,
    type JsonValue,
    PartialDate,
    Repeat,
    schema,
    TimeZone,
    Timing,
} from "@destack/schema";
import { expect, test } from "@destack/test";
import { ActionInput, Cover, defineObject, field, Icon, ObjectFile } from "../index.ts";
import { space } from "../test/space.ts";
import { TextSpan } from "../sequence/mark.ts";
import { PLAIN_TEXT } from "../sequence/schema.ts";
import { ValueType } from "./value.ts";
import { textChunk } from "../text/object.ts";

/** The source locale's rendering. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });

/** Requests a space served, each with when it was due. */
const request = defineObject({
    name: "request",
    plural: "requests",
    title: t`${plural(argument("count"), { one: "request", other: "requests" })}`,
    scope: space,
    storage: {
        kind: "events",
        flush: { maxAge: { hours: 1 }, maxRows: 1000 },
        retention: { days: 30 },
        delivery: "at-most-once",
    },
    fields: {
        dueAt: field.time(),
        note: field.text(),
        language: field.string(LocaleTag),
        zone: field.string(TimeZone),
        data: field.json(schema.object({})),
    },
    access: { permissions: { read: through("scope", "read") } },
});

test("read an event's time to the millisecond", () => {
    // read the event's own time from microseconds, rounding down
    expect({
        event: timed("time", 1_796_329_408_033_999),
        field: timed("dueAt", 1_796_329_408_033),
    }).toEqual({
        event: [{ kind: "time", unit: "microsecond", precision: "millisecond" }, 1_796_329_408_033],
        field: [{ kind: "time", unit: "millisecond", precision: "minute" }, 1_796_329_408_033],
    });
});

test("name a language and a time zone in the reader's locale", () => {
    // read each field's kind from its schema, then name its value in English and German
    const german = Localization.of("de", [], { timeZone: "UTC" });
    const named = (name: string, value: string) => {
        const type = request.valueType(name);
        if (type.kind !== "language" && type.kind !== "zone") {
            throw new TypeError(`field '${name}' reads as ${type.kind}`);
        }

        return [type, ValueType.text(type, value, SOURCE), ValueType.text(type, value, german)];
    };

    expect({
        language: named("language", "fr"),
        zone: named("zone", "Europe/Zurich"),
    }).toEqual({
        language: [{ kind: "language" }, "French", "Französisch"],
        zone: [{ kind: "zone" }, "Central European Time", "Mitteleuropäische Zeit"],
    });
});

test("read a relation's values as objects", () => {
    // read a relation no field declares as objects
    expect(textChunk.valueType("parent")).toEqual({ kind: "object", types: "any" });
});

test("read a loaded object as its reference", () => {
    // refer from a reply to the request it answers
    const reply = defineObject({
        name: "reply",
        plural: "replies",
        title: t`${plural(argument("count"), { one: "reply", other: "replies" })}`,
        scope: space,
        fields: { request: field.reference(request) },
        access: { permissions: { read: through("scope", "read") } },
    });
    const reference = request.reference("space-1", "request-1");

    // read it as stored, loaded by a query, and absent
    const loaded = { scope: "space-1", id: "request-1", note: "Water the garden" };
    const values = [reference, loaded, null].map((each) =>
        reply.value({ request: each }, "request"),
    );

    expect(values).toEqual([reference, reference, undefined]);
});

test("write a reference as its identifier, a local one as stored", () => {
    const reference = request.reference("space-1", "request-1");
    const type = { kind: "object", types: "any" } as const;

    expect({
        reference: ValueType.plain(type, reference, SOURCE),
        local: ValueType.plain(type, "project-1", SOURCE),
    }).toEqual({ reference: "request-1", local: "project-1" });
});

test("read a text's blocks as plain text", () => {
    // read two paragraphs a line each from the row's spans, and refuse a string where they belong
    const blocks = ["First", "Second"].map((text, index) => ({
        key: String(index),
        type: "paragraph",
        value: null,
        spans: [{ text }],
        blocks: [],
    }));

    const spans = PLAIN_TEXT.flatten(blocks);
    const type = request.valueType("note");
    const read = (value: JsonValue) =>
        type.kind === "text" ? ValueType.text(type, value, SOURCE) : type;

    expect([read(spans), read([]), schema.array(TextSpan).safeParse("First").success]).toEqual([
        "First\nSecond",
        "",
        false,
    ]);
});

/** Read a request's time with its type, in milliseconds. */
function timed(name: string, value: number) {
    const type = request.valueType(name);

    return type.kind === "time" ? [type, ValueType.milliseconds(type, value)] : type;
}

test("read the file of a value", () => {
    // declare fields with files
    const poster = defineObject({
        name: "poster",
        plural: "posters",
        title: t`${plural(argument("count"), { one: "poster", other: "posters" })}`,
        scope: space,
        fields: {
            attachment: field.json(ObjectFile),
            cover: field.json(Cover),
            icon: field.json(Icon),
            note: field.json(schema.object({ file: schema.string() })),
        },
        access: { permissions: { read: through("scope", "read") } },
    });
    const file = ObjectFile.parse({
        parts: [],
        size: 0,
        name: "dusk.png",
        type: "image/png",
        image: null,
        signature: "AAAA",
    });
    const read = (name: string, value: JsonValue) =>
        ValueType.file(poster.valueType(name, {}), value);

    // read each value's file
    expect([
        read("attachment", file),
        read("cover", { file, focus: 0.5 }),
        read("icon", { file }),
        read("icon", { emoji: "🗺️" }),
        read("note", { file: "dusk.png" }),
    ]).toEqual([file, file, file, undefined, undefined]);

    // refuse a cover without its image
    expect(() => read("cover", { focus: 0.5 })).toThrow(
        JSON.stringify(
            [
                {
                    expected: "object",
                    code: "invalid_type",
                    path: ["file"],
                    message: "Invalid input: expected object, received undefined",
                },
            ],
            null,
            2,
        ),
    );

    // write a cover as its image's name
    expect(ValueType.plain(poster.valueType("cover", {}), { file, focus: 0.5 }, SOURCE)).toBe(
        "dusk.png",
    );
});

test("write every structure as plain text", () => {
    // declare a field of each structure
    const sheet = defineObject({
        name: "sheet",
        plural: "sheets",
        title: t`${plural(argument("count"), { one: "sheet", other: "sheets" })}`,
        scope: space,
        fields: {
            sizes: field.json(schema.array(schema.number())),
            margin: field.json(schema.object({ top: schema.number(), side: schema.number() })),
            widths: field.json(schema.record(schema.string(), schema.number())),
            retention: field.json(
                schema.union([schema.string(), schema.object({ days: schema.number() })]),
            ),
            data: field.json(schema.json()),
        },
        access: { permissions: { read: through("scope", "read") } },
    });
    const write = (name: string, value: JsonValue) =>
        ValueType.plain(sheet.valueType(name, {}), value, SOURCE);

    // write lists as items, members and entries as pairs, unions by branch, inner structures in parentheses
    expect([
        write("sizes", [1200, 3.5]),
        write("margin", { top: 8, side: 16 }),
        write("widths", { title: 240, owner: 120 }),
        write("retention", "forever"),
        write("retention", { days: 30 }),
        write("data", { tags: ["a", "b"], isDone: true, count: 1000, note: null }),
    ]).toEqual([
        "1,200, 3.5",
        "Top: 8, Side: 16",
        "title: 240, owner: 120",
        "forever",
        "Days: 30",
        "tags: (a, b), isDone: yes, count: 1,000",
    ]);

    // write a structure's values alone on one line
    const margin = ActionInput.structure(sheet.valueType("margin", {}));
    expect(margin && ValueType.line(margin, { top: 8, side: 16 }, SOURCE)).toBe("8, 16");

    // read only scalars, glyphs and files as one short text
    expect(
        ["sizes", "margin", "widths", "retention", "data"].map((name) =>
            ValueType.isScalar(sheet.valueType(name, {})),
        ),
    ).toEqual([false, false, false, false, false]);
});

test("tell a structure from a linked object, a person and a scalar", () => {
    // declare a visit with a value of each
    const visit = defineObject({
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        fields: {
            at: field.struct({ x: field.number().labeled(t`x`) }),
            space: field.reference(space),
            guest: field.subject(),
            note: field.string(),
        },
        access: { permissions: { read: through("scope", "read") } },
    });

    expect(
        ["at", "space", "guest", "note"].map((name) =>
            ValueType.isStructure(visit.valueType(name, {})),
        ),
    ).toEqual([true, false, false, false]);
});

test("write a timing as how often it repeats", () => {
    // declare a repeating report
    const report = defineObject({
        name: "report",
        plural: "reports",
        title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
        scope: space,
        fields: { timing: field.json(Timing) },
        access: { permissions: { read: through("scope", "read") } },
    });
    const plain = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" });
    const write = (timing: Timing) =>
        ValueType.plain(report.valueType("timing", {}), timing, plain);
    const calendar = { timing: "calendar", startsOn: "2026-03-23", timezone: "UTC" } as const;

    // write calendar rules in words, intervals by their length, one-offs by their time
    expect([
        write({ ...calendar, rule: { frequency: "weekly" }, at: "09:00" }),
        write({
            ...calendar,
            rule: { frequency: "weekly", interval: 2, byDay: [{ day: 1 }, { day: 4 }] },
            at: "14:30",
        }),
        write({ ...calendar, rule: { frequency: "daily" }, at: "08:00" }),
        write({ ...calendar, rule: { frequency: "monthly", interval: 3 }, at: "10:00" }),
        write({ ...calendar, rule: { frequency: "daily" }, at: "00:00", every: 60 }),
        write({
            ...calendar,
            rule: { frequency: "weekly", byDay: [1, 2, 3, 4, 5].map((day) => ({ day })) },
            at: "09:00",
            every: 120,
            lastAt: "17:00",
        }),
        write({ timing: "interval", interval: 3_600_000, startsAt: 0 }),
        write({ timing: "interval", interval: 900_000, startsAt: 0 }),
        write({ timing: "cron", cron: "0 9 * * 1-5", timezone: "UTC" }),
        write({ timing: "once", startsAt: Date.UTC(2026, 2, 23, 9) }),
        ValueType.isScalar(report.valueType("timing", {})),
    ]).toEqual([
        "Every week on Monday at 9:00 AM",
        "Every 2 weeks on Monday and Thursday at 2:30 PM",
        "Every day at 8:00 AM",
        "Every 3 months at 10:00 AM",
        "Every hour",
        "Every 2 hours on weekdays from 9:00 AM to 5:00 PM",
        "Every hour",
        "Every 15 minutes",
        "0 9 * * 1-5",
        // write a one-off as the locale writes its date and time, whose wording ICU owns
        plain.date(Date.UTC(2026, 2, 23, 9), { dateStyle: "medium", timeStyle: "short" }),
        true,
    ]);
});

test("write a repeat in words", () => {
    // declare a repeating meeting
    const meeting = defineObject({
        name: "meeting",
        plural: "meetings",
        title: t`${plural(argument("count"), { one: "meeting", other: "meetings" })}`,
        scope: space,
        fields: { repeat: field.json(Repeat) },
        access: { permissions: { read: through("scope", "read") } },
    });
    const plain = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" });
    const write = (...rules: Repeat["rules"]) =>
        ValueType.plain(
            meeting.valueType("repeat", {}),
            { rules, firstDay: 1, added: [], skipped: [] },
            plain,
        );

    // write the weekdays a rule lists, and when it ends
    expect([
        write({ frequency: "weekly" }),
        write({ frequency: "weekly", interval: 2, byDay: [{ day: 1 }, { day: 4 }] }),
        write({ frequency: "weekly", byDay: [1, 2, 3, 4, 5].map((day) => ({ day })) }),
        write({ frequency: "daily", count: 10 }),
        write({ frequency: "monthly", until: "2026-12-18" }),
    ]).toEqual([
        "Every week",
        "Every 2 weeks on Monday and Thursday",
        "Every week on weekdays",
        "Every day, 10 times",
        "Every month until Dec 18, 2026",
    ]);
});

test("write a date with and without its year", () => {
    // declare a person with a birthday
    const person = defineObject({
        name: "person",
        plural: "people",
        title: t`${plural(argument("count"), { one: "person", other: "people" })}`,
        scope: space,
        fields: { birthday: field.json(PartialDate) },
        access: { permissions: { read: through("scope", "read") } },
    });
    const plain = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" });
    const type = person.valueType("birthday", {});

    expect({
        texts: ["1988-03-14", "02-29"].map((date) => ValueType.plain(type, date, plain)),
        isScalar: ValueType.isScalar(type),
        icon: ValueType.icon(type),
    }).toEqual({ texts: ["Mar 14, 1988", "Feb 29"], isScalar: true, icon: "calendar" });
});

test("write weekly hours in words", () => {
    // declare a shop with its hours
    const shop = defineObject({
        name: "shop",
        plural: "shops",
        title: t`${plural(argument("count"), { one: "shop", other: "shops" })}`,
        scope: space,
        fields: { hours: field.json(schema.array(Hours)) },
        access: { permissions: { read: through("scope", "read") } },
    });
    const plain = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" });
    const write = (...hours: Hours[]) => ValueType.plain(shop.valueType("hours", {}), hours, plain);

    expect([
        write(
            { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" },
            { days: [1], from: "18:00", to: "19:00" },
        ),
        write({ days: [1, 2, 3, 4, 5, 6, 7], from: "10:00", to: "16:30" }),
    ]).toEqual([
        "Every week on weekdays from 9:00 AM to 5:00 PM, Every week on Monday from 6:00 PM to 7:00 PM",
        "Every day from 10:00 AM to 4:30 PM",
    ]);
});
