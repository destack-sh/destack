import { through } from "@destack/access";
import { argument, LocaleTag, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { type JsonValue, schema, TimeZone } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Cover, defineObject, field, Icon, ObjectFile } from "../index.ts";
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

test("read the stored file a value is or holds", () => {
    // declare fields holding files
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
