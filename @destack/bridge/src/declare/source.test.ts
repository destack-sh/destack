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

/** Define a letter with or without what a planned object requires. */
const letter = (isInternal: boolean, isMovable: boolean) =>
    defineObject(
        {
            name: "letter",
            plural: "letters",
            title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
            fields: {
                title: field.string(),
                sendAt: field.time().optional(),
                calendar: field.reference(calendar),
                isPrivate: field.boolean(),
            },
            access: { permissions: ["write"] },
            traits: [
                isMovable
                    ? nested({ in: event, optional: true, add: "write", move: "write" })
                    : nested({ in: event, add: "write" }),
            ],
        },
        (method) => ({
            create: method.create({ permission: "write" }),
            update: method.update({
                permission: "write",
                ...(isInternal ? { visibility: "package" } : {}),
            }),
        }),
    );

test("describe a collection and a source of one record type", () => {
    // declare a collection and a source
    const calendars = defineCollection(
        { name: "calendar", records: [CalendarRecord] },
        (method) => ({
            list: method.list(),
        }),
    );
    const account = {
        issuer: "https://auth.test",
        resource: "https://api.test/v1",
        scopes: ["events"],
    };
    const events = defineCollection(
        { name: "event", records: [EventRecord], of: calendars, account },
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

    // expect the same record type in both
    const collected = describeCollection(events);
    const filled = describeSource(source);
    expect({ collected, filled }).toEqual({
        collected: {
            package: event.package,
            name: "event",
            types: [EventRecord.reference],
            interval: null,
            format: 1,
            limit: null,
            paths: [],
            account: {
                issuer: "https://auth.test",
                resource: "https://api.test/v1",
                scopes: ["events"],
            },
            of: "calendar",
            methods: { list: {} },
        },
        filled: {
            package: event.package,
            name: "calendar",
            action: calendar.action("create").reference,
            object: calendar.typeReference,
            type: CalendarRecord.reference,
            fields: { name: "same" },
            inside: [
                {
                    object: event.typeReference,
                    type: EventRecord.reference,
                    fields: { title: "same", description: "markdown" },
                },
            ],
        },
    });
});

test("refuse an unknown field", async () => {
    // map a field that the record lacks
    const declared = refusal(() =>
        defineSource({ name: "event", object: event, record: EventRecord, fields: ["places"] }),
    );

    expect(await declared).toEqual([
        "BAD_REQUEST",
        "SOURCE_INVALID",
        "source 'event' is invalid: unknown field 'places'",
    ]);
});

test("refuse HTML outside a file field", async () => {
    // map the description of an event to a string field
    const declared = refusal(() =>
        defineSource({
            name: "event",
            object: event,
            record: EventRecord,
            fields: ["title", { name: "description", format: "html" }],
        }),
    );

    expect(await declared).toEqual([
        "BAD_REQUEST",
        "SOURCE_INVALID",
        "source 'event' is invalid: 'description' must be a file field",
    ]);
});

test("refuse a type without a create method", async () => {
    // map records to a type that nobody creates
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            fields: { title: field.string() },
            access: { permissions: ["write"] },
        },
        () => ({}),
    );
    const declared = refusal(() =>
        defineSource({ name: "event", object: note, record: EventRecord, fields: ["title"] }),
    );

    expect(await declared).toEqual([
        "BAD_REQUEST",
        "SOURCE_INVALID",
        "source 'event' is invalid: type 'note' has no create method",
    ]);
});

test("refuse a new object without its place", async () => {
    // declare a source of letters
    const define = async (
        object: ReturnType<typeof letter>,
        place: { readonly createAt?: "sendAt"; readonly root?: "title" | "calendar" },
    ) =>
        (
            await refusal(() =>
                defineSource({
                    name: "post",
                    object,
                    record: EventRecord,
                    fields: ["title"],
                    ...place,
                }),
            )
        )[2];

    expect([
        await define(letter(false, true), { createAt: "sendAt" }),
        await define(letter(true, true), { root: "title" }),
        await define(letter(true, false), { root: "calendar" }),
    ]).toEqual([
        "source 'post' is invalid: 'update' of 'letter' must be of its package",
        "source 'post' is invalid: 'title' must be a reference field",
        "source 'post' is invalid: 'letter' must have an optional parent and move",
    ]);
});

test("refuse an included object without its fields", async () => {
    // include an object by a field of another kind
    const includes = [
        { field: "title", when: "isPrivate" },
        { field: "calendar", when: "title" },
    ];
    const refused = [];
    for (const include of includes) {
        const [, , message] = await refusal(() =>
            defineSource({
                name: "post",
                object: letter(true, true),
                record: EventRecord,
                fields: ["title"],
                include,
            }),
        );
        refused.push(message);
    }

    expect(refused).toEqual([
        "source 'post' is invalid: 'title' must be a reference field",
        "source 'post' is invalid: 'title' must be a boolean field",
    ]);
});

test("refuse invalid values", () => {
    // build a calendar, then read one with an invalid name
    const entry = CalendarRecord.record("work", { name: "Work" });
    const damaged: unknown = JSON.parse('{ "name": 7 }');

    expect([entry, CalendarRecord.values.safeParse(damaged).success]).toEqual([
        {
            type: CalendarRecord.reference,
            key: "work",
            parent: null,
            values: { name: "Work" },
            version: null,
            createdAt: null,
            updatedAt: null,
            fields: null,
            isDeletable: true,
            deletedInside: "unknown",
            creation: null,
        },
        false,
    ]);
});
