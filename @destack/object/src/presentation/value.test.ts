import { through } from "@destack/access";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { defineObject, field } from "../index.ts";
import { space } from "../test/space.ts";
import { TextSpan } from "../sequence/mark.ts";
import { PLAIN_TEXT } from "../sequence/schema.ts";
import { ObjectValue } from "./value.ts";

/** The source locale's rendering. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });

/** Requests a space served, each with when it was due. */
const request = defineObject({
    name: "request",
    plural: "requests",
    title: t`${plural(argument("count"), { one: "Request", other: "Requests" })}`,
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
        data: field.json(schema.object({})),
    },
    access: { permissions: { read: through("scope", "read") } },
});

test("read an event's time to the millisecond", () => {
    expect({
        // read the event's own time from microseconds, rounding down
        event: ObjectValue.of(request, "time", 1_796_329_408_033_999, SOURCE),
        field: ObjectValue.of(request, "dueAt", 1_796_329_408_033, SOURCE),
    }).toEqual({
        event: { kind: "time", value: 1_796_329_408_033, precision: "millisecond" },
        field: { kind: "time", value: 1_796_329_408_033, precision: "minute" },
    });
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

    expect([
        ObjectValue.of(request, "note", spans, SOURCE),
        ObjectValue.of(request, "note", [], SOURCE),
        schema.array(TextSpan).safeParse("First").success,
    ]).toEqual([{ kind: "text", value: "First\nSecond" }, { kind: "text", value: "" }, false]);
});
