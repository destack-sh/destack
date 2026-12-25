import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";
import { expect, refusal, test } from "@destack/test";
import { describeCollection, describeSource } from "../inspect/index.ts";
import { CalendarRecord, EventRecord } from "../record/index.ts";
import { defineCollection, defineSource } from "./index.ts";

/** A calendar. */
const calendar = defineObject(
    {
        name: "calendar",
        plural: "calendars",
        title: t`${plural(argument("count"), { one: "calendar", other: "calendars" })}`,
        fields: { name: field.string(), color: field.string() },
        access: { permissions: ["write"] },
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** An event of a calendar. */
const event = defineObject(
    {
        name: "event",
        plural: "events",
        title: t`${plural(argument("count"), { one: "event", other: "events" })}`,
        fields: { title: field.string(), description: field.string(), color: field.string() },
        access: { permissions: ["write"] },
        traits: [nested({ in: calendar, add: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

test("describe a collection and a source that meet at a record", () => {
    // declare what a provider has, and what fills an app's objects
    const calendars = defineCollection({ name: "calendar", record: CalendarRecord }, (method) => ({
        list: method.list(),
    }));
    const account = {
        issuer: "https://auth.test",
        resource: "https://api.test/v1",
        scopes: ["events"],
    };
    const events = defineCollection(
        { name: "event", record: EventRecord, of: calendars, account },
        (method) => ({ list: method.list() }),
    );
    const source = defineSource({
        name: "calendar",
        object: calendar,
        record: CalendarRecord,
        fields: ["name"],
        inside: [
            {
                object: event,
                record: EventRecord,
                fields: ["title", { name: "description", format: "markdown" }],
            },
        ],
    });

    // expect both to refer to the same record, and the source to the types alone
    const collected = describeCollection(events);
    const filled = describeSource(source);
    expect({ collected, filled }).toEqual({
        collected: {
            package: event.package,
            name: "event",
            record: EventRecord.reference,
            interval: null,
            account,
            of: "calendar",
            methods: { list: {} },
        },
        filled: {
            package: event.package,
            name: "calendar",
            object: calendar.typeReference,
            record: CalendarRecord.reference,
            fields: { name: "same" },
            inside: [
                {
                    object: event.typeReference,
                    record: EventRecord.reference,
                    fields: { title: "same", description: "markdown" },
                },
            ],
        },
    });
});

test("refuse a field the object type does not have", async () => {
    // fill an event with a field of the record that the event lacks
    const declared = refusal(() =>
        defineSource({ name: "event", object: event, record: EventRecord, fields: ["places"] }),
    );

    expect(await declared).toEqual([
        "BAD_REQUEST",
        "SOURCE_INVALID",
        "source 'event' is invalid: unknown field 'places'",
    ]);
});

test("refuse an entry of another shape", () => {
    // answer a calendar whose name is no text
    const calendars = defineCollection({ name: "calendar", record: CalendarRecord }, (method) => ({
        list: method.list(),
    }));
    const entry = calendars.entry("work", { name: "Work" });
    const damaged: unknown = JSON.parse('{ "name": 7 }');

    expect([entry, CalendarRecord.values.safeParse(damaged).success]).toEqual([
        {
            record: CalendarRecord.reference,
            key: "work",
            parent: null,
            values: { name: "Work" },
            version: null,
            fields: null,
            isRemovable: true,
        },
        false,
    ]);
});
