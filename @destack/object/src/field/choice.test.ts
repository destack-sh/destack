import { none } from "@destack/access";
import { defineIcon } from "@destack/icon/declare";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { schema, toJsonSchema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { defineObject, ObjectDescription, ObjectTypePool } from "../object/index.ts";
import { Choice } from "../presentation/choice.ts";
import { Layout } from "../presentation/layout.ts";
import { ValueType } from "../presentation/value.ts";
import { orderable } from "../trait/index.ts";
import { space } from "../test/space.ts";
import { RICH_TEXT } from "../sequence/rich.ts";
import { field } from "./field.ts";

/** The locale declarations are written in. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });

/** Statuses people order and add themselves, each in a category code reads. */
const status = defineObject({
    name: "status",
    plural: "statuses",
    title: t`${plural(argument("count"), { one: "status", other: "statuses" })}`,
    scope: space,
    traits: [orderable()],
    fields: {
        name: field.string(),
        category: field.enum(["open", "done"]),
    },
});

/** Tasks with a titled priority, a plain size, a titled state and one of the people's statuses. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
    scope: space,
    traits: [orderable({ within: "status", move: "write" })],
    fields: {
        title: field.string(),
        priority: field.enum({
            low: { title: t`Low`, icon: "arrow-down", color: "gray" },
            urgent: { title: t`Urgent`, icon: "triangle-exclamation-point", color: "red" },
        }),
        size: field.enum(["s", "l"]),
        review: field.state({
            initial: "asked",
            final: ["approved", "refused"],
            completed: "approved",
            states: {
                asked: { title: t`Asked` },
                approved: { title: t`Approved`, color: "green" },
            },
            transitions: {
                approve: { from: ["asked"], to: "approved", permission: "write" },
                refuse: { from: ["asked"], to: "refused", permission: "write" },
            },
        }),
        status: field.reference(status),
    },
    access: { permissions: { write: none() } },
});

test("list choice values in order", () => {
    expect(
        [task.fields.priority, task.fields.size, task.fields.review, task.fields.title].map(
            (each) => each.choices?.map((choice) => Choice.of(choice, SOURCE)),
        ),
    ).toEqual([
        [
            { value: "low", title: "Low", icon: { icon: "arrow-down" }, color: "gray" },
            {
                value: "urgent",
                title: "Urgent",
                icon: { icon: "triangle-exclamation-point" },
                color: "red",
            },
        ],
        [
            { value: "s", title: "s" },
            { value: "l", title: "l" },
        ],
        [
            { value: "asked", title: "Asked" },
            { value: "approved", title: "Approved", color: "green" },
            { value: "refused", title: "refused" },
        ],
        undefined,
    ]);
});

test("store integer choices", () => {
    // declare a rank of three numbers, two looking as declared
    const rank = field.integer({
        0: { title: t`None`, icon: "minus" },
        1: { title: t`Urgent`, color: "red" },
        4: { title: t`Low` },
    });
    const column = rank.column("rank", "test", "durable");

    expect({
        choices: rank.choices?.map((choice) => Choice.of(choice, SOURCE)),
        stored: [0, 1, 2, 4].map((value) => column.definition.schema.safeParse(value).success),
        // write the numbers as JSON Schema's enum, as a method's input describes them
        described: toJsonSchema(column.definition.schema),
    }).toEqual({
        choices: [
            { value: 0, title: "None", icon: { icon: "minus" } },
            { value: 1, title: "Urgent", color: "red" },
            { value: 4, title: "Low" },
        ],
        stored: [true, true, false, true],
        described: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "number",
            enum: [0, 1, 4],
        },
    });
});

test("read a declared icon as its plain name", () => {
    // choose from numbers, one drawn by a declared icon
    const bar = defineIcon({ name: "bar", drawing: { body: '<rect width="3" height="9"/>' } });
    const priority = field.integer({ 0: { title: t`None`, icon: bar } });

    // expect plain data, which any JSON reader takes
    expect(priority.choices).toStrictEqual([
        { value: 0, title: t`None`, icon: { package: bar.package, name: "bar" } },
    ]);
});

test("refuse non-integer keys", () => {
    expect(() => field.integer({ high: { title: t`High` } })).toThrow(
        new TypeError("an integer field's choices are keyed by whole numbers"),
    );
});

test("roundtrip choice looks", () => {
    // declare the type anew from its description as JSON stores it
    const stored = schema.json().parse(JSON.parse(JSON.stringify(ObjectDescription.of(task))));
    const [declared] = ObjectTypePool.of([space, status]).declare([
        ObjectDescription.parse(stored),
    ]);

    expect(["priority", "size", "review"].map((name) => declared?.fields[name]?.choices)).toEqual([
        task.fields.priority.choices,
        task.fields.size.choices,
        task.fields.review.choices,
    ]);
});

test("refuse invalid looks", () => {
    // declare a state machine with a state too many
    expect(() =>
        field.state({
            initial: "asked",
            final: ["approved"],
            states: { lost: { title: t`Lost` } },
            transitions: { approve: { from: ["asked"], to: "approved", permission: "write" } },
        }),
    ).toThrow(new TypeError("state 'lost' is invalid: no transition reaches it"));

    // declare a start in a state the machine lacks
    expect(() =>
        field.state({
            initial: "asked",
            starts: { lost: { title: { isNotNull: true } } },
            final: ["approved"],
            transitions: { approve: { from: ["asked"], to: "approved", permission: "write" } },
        }),
    ).toThrow(new TypeError("start state 'lost' is invalid: no transition reaches it"));

    // complete in a state that ends nothing
    expect(() =>
        field.state({
            initial: "asked",
            final: ["approved"],
            completed: "asked",
            transitions: { approve: { from: ["asked"], to: "approved", permission: "write" } },
        }),
    ).toThrow(new TypeError("completed state 'asked' is invalid: not a final state"));

    // allow an enum without values, as a select starts empty, but refuse its column
    expect(field.enum({}).choices).toEqual([]);
    expect(() => field.enum({}).column("stage", "test", "durable")).toThrow(
        new TypeError("enum column 'stage' needs a value"),
    );
});

test("tell completed objects from finished ones", () => {
    // read a task in each state of its review
    expect(task.isCompletable).toBe(true);
    expect(
        ["asked", "approved", "refused"].map((review) => ({
            isCompleted: task.isCompleted({ review }),
            isFinished: task.isFinished({ review }),
        })),
    ).toEqual([
        { isCompleted: false, isFinished: false },
        { isCompleted: true, isFinished: true },
        { isCompleted: false, isFinished: true },
    ]);
});

test("read stale stored values", () => {
    expect([
        chosen("priority", "urgent"),
        chosen("priority", "gone"),
        chosen("review", "approved"),
    ]).toEqual([
        {
            value: "urgent",
            title: "Urgent",
            icon: { icon: "triangle-exclamation-point" },
            color: "red",
        },
        { value: "gone", title: "gone" },
        { value: "approved", title: "Approved", color: "green", stage: "final" },
    ]);
});

test("group by reference order", () => {
    // group two tasks by status, one with a status that is gone
    const layout = Layout.of({
        name: "board",
        title: t`Board`,
        display: { kind: "board" },
        groupBy: ["status"],
        hasEmptyGroups: true,
    });
    const rows = [
        { title: "a", status: status.reference("space-1", "status-2") },
        { title: "b", status: status.reference("space-1", "status-9") },
    ];
    const groups = task.groups(layout, rows, [["status-1", "status-2"]]);

    // a reference lists no values of its own, so the caller gives the referenced objects' order
    expect({
        listed: task.groupValues(layout, "status"),
        groups: groups.map((group) => [group.value, group.rows.map((row) => row.title)]),
    }).toEqual({
        listed: undefined,
        groups: [
            ["status-1", []],
            ["status-2", ["a"]],
            [null, ["b"]],
        ],
    });
});

test("order within references", () => {
    expect({ ordering: task.ordering, moves: task.method("move").fields }).toEqual({
        ordering: { within: ["statusId"] },
        moves: ["title", "priority", "size", "review", "status"],
    });
});

test("keep text marks", () => {
    expect([
        field.text(RICH_TEXT).labeled(t`notes`).textSchema,
        field.string().labeled(t`title`).textSchema,
    ]).toEqual([field.text(RICH_TEXT).textSchema, undefined]);
});

/** Read a task's value as its choice, with a state's stage. */
function chosen(name: string, value: string) {
    const type = task.valueType(name);

    return type.kind === "choice"
        ? { ...ValueType.choice(type, value, SOURCE), stage: ValueType.stage(type, value) }
        : type;
}
