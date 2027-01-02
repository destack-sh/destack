import { type Comparison, TIME_SPANS } from "./comparison.ts";
import { FlagSet } from "../flag/flag.ts";
import { RelationGraph } from "../query/query.ts";
import { principal } from "@destack/access";
import { Filter, type JsonCondition, now } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { type JsonValue, present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import {
    defineObject,
    field,
    numbered,
    presentable,
    revision,
    RICH_TEXT,
    searchable,
    shareable,
    tagging,
} from "../index.ts";

/** Texts that a filter could misread. */
const WORDS = [
    ["plan"],
    ["plan", "the launch"],
    ["or"],
    ["null"],
    ["3"],
    ["a*b"],
    ['"50%_off" \\'],
];

/** A type of objects to compare with. */
const TYPE = { packageId: import.meta.destack.package.id, type: "task" };

/** Values to compare a field of each kind with. */
const SAMPLES: Readonly<Record<string, readonly (readonly JsonValue[])[]>> = {
    text: WORDS,
    choice: WORDS,
    person: WORDS,
    object: [...WORDS, [TYPE], ["plan", TYPE]],
    number: [[3], [-2, 1.5]],
    time: [[1_760_054_400_000, 1_760_140_800_000]],
    date: [["2026-10-09", "2026-10-12"]],
};

/** Lists, which tasks are on. */
const list = defineObject({
    name: "list",
    plural: "lists",
    title: t`${plural(argument("count"), { one: "list", other: "lists" })}`,
    scope: [principal.space],
    fields: { name: field.string(schema.string().min(1)).labeled(t.context("label")`name`) },
});

/** Tasks with a field of each kind people filter by, and tags. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
    scope: [principal.space],
    fields: {
        title: field.string(schema.string().min(1)).labeled(t.context("label")`title`),
        notes: field.text(RICH_TEXT).labeled(t.context("label")`notes`),
        code: field.string(schema.string()),
        priority: field
            .integer({
                0: { title: t.context("option")`None` },
                1: { title: t.context("option")`Urgent` },
            })
            .default(0)
            .labeled(t.context("label")`priority`),
        dueAt: field
            .time()
            .optional()
            .labeled(t.context("label")`due`),
        startsOn: field
            .date()
            .optional()
            .labeled(t.context("label")`start`),
        list: field
            .reference(list, { delete: "keep" })
            .optional()
            .labeled(t.context("label")`list`),
    },
    attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
});

/** Plans with a field of each kind. */
const plan = defineObject({
    name: "plan",
    plural: "plans",
    title: t`${plural(argument("count"), { one: "plan", other: "plans" })}`,
    scope: [principal.space],
    traits: [searchable({ text: ["title"] })],
    fields: {
        title: field.string(schema.string().min(1)).labeled(t.context("label")`title`),
        estimate: field
            .number()
            .optional()
            .labeled(t.context("label")`estimate`),
        state: field
            .enum({
                open: { title: t.context("option")`Open` },
                done: { title: t.context("option")`Done` },
            })
            .labeled(t.context("label")`state`),
        dueAt: field
            .time()
            .optional()
            .labeled(t.context("label")`due`),
        startsOn: field
            .date()
            .optional()
            .labeled(t.context("label")`start`),
        list: field
            .reference(list, { delete: "keep" })
            .optional()
            .labeled(t.context("label")`list`),
    },
});

test("label fields and attachments", () => {
    // read a field's label, an attachment's under its plural, and nothing for an unknown name
    const labels = [task.label("list"), task.label("taggings"), task.label("comments")];

    expect(labels).toEqual([t.context("label")`list`, t.context("label")`tags`, undefined]);
});

test("derive filters from fields", () => {
    const filters = task
        .filters({}, new RelationGraph([]))
        .map(({ input, comparisons }) => [
            input.name,
            input.type.kind,
            comparisons.map((comparison) => comparison.name),
        ]);

    // lead with the type's properties in their order, the other fields after
    expect(filters).toEqual([
        ["priority", "choice", ["is", "is-not", "is-empty", "is-present"]],
        [
            "dueAt",
            "time",
            ["within", "before", "after", "since", "until", "between", "is-empty", "is-present"],
        ],
        [
            "startsOn",
            "date",
            [
                "within",
                "on",
                "before",
                "after",
                "since",
                "until",
                "between",
                "is-empty",
                "is-present",
            ],
        ],
        ["list", "object", ["is", "is-not", "is-empty", "is-present"]],
        ["createdBy", "person", ["is", "is-not", "is-empty", "is-present"]],
        ["updatedBy", "person", ["is", "is-not", "is-empty", "is-present"]],
        [
            "title",
            "text",
            [
                "contains",
                "contains-not",
                "is",
                "is-not",
                "starts",
                "ends",
                "is-empty",
                "is-present",
            ],
        ],
        ["taggings", "object", ["has"]],
        ...["createdAt", "updatedAt"].map((name) => [
            name,
            "time",
            ["within", "before", "after", "since", "until", "between", "is-empty", "is-present"],
        ]),
    ]);
});

test("derive quick filters from tones, people and final states", () => {
    // declare a due date that shows as a danger, a person who may be missing, and a final state
    const overdue = { dueOn: { lt: now.date() }, status: { notIn: ["done"] } };
    const chore = defineObject({
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)).labeled(t.context("label")`title`),
            status: field
                .state({
                    initial: "todo",
                    final: ["done"],
                    moves: "any",
                    transitions: {},
                    states: {
                        todo: { title: t.context("option")`To do` },
                        done: { title: t.context("option")`Done` },
                    },
                })
                .labeled(t.context("label")`status`),
            assignee: field
                .subject()
                .optional()
                .labeled(t.context("label")`assignee`)
                .labeledNone(t.context("option")`No assignee`),
            dueOn: field
                .date()
                .optional()
                .labeled(t.context("label")`due`),
        },
        traits: [
            presentable({
                title: "title",
                properties: ["status", "assignee", { field: "dueOn", tone: { danger: overdue } }],
            }),
        ],
    });
    const changed = {
        updatedAt: {
            gte: { placeholder: "now1_0_week" },
            lt: { placeholder: "now1_604800000_week" },
        },
    };

    // offer all three for chores, and only what changed for tasks, which declare none of them
    expect(
        [chore, task].map((object) =>
            object.quickFilters().map(({ name, where }) => [name, where]),
        ),
    ).toEqual([
        [
            [
                "dueOn-overdue",
                { dueOn: { lt: { placeholder: "nowdate_0" } }, status: { notIn: ["done"] } },
            ],
            ["assignee-missing", { assignee: { isNull: true }, status: { notIn: ["done"] } }],
            ["changed", changed],
        ],
        [["changed", changed]],
    ]);
});

/** Read the first comparison of a task's field, its span relative to the moment. */
function within(name: string) {
    return task.filters({}, new RelationGraph([])).find(({ input }) => input.name === name)
        ?.comparisons[0];
}

test("compare spans of times and dates", () => {
    // write this week as times and as dates from now, and read each back
    const times = within("dueAt")?.write(["this-week"]);
    const dates = within("startsOn")?.write(["this-week"]);

    expect({
        times,
        dates,
        read: [
            times === undefined ? undefined : within("dueAt")?.read(times),
            dates === undefined ? undefined : within("startsOn")?.read(dates),
        ],
    }).toEqual({
        times: { gte: { placeholder: "now1_0_week" }, lt: { placeholder: "now1_604800000_week" } },
        dates: {
            gte: { placeholder: "nowdate_0_week" },
            lt: { placeholder: "nowdate_604800000_week" },
        },
        read: [["this-week"], ["this-week"]],
    });
});

test("compare attachments", () => {
    const [has] =
        task.filters({}, new RelationGraph([])).find(({ input }) => input.name === "taggings")
            ?.comparisons ?? [];
    const one = has?.write(["q4"]);
    const several = has?.write(["q4", "health"]);

    expect([one, several, one === undefined ? undefined : has?.read(one)]).toEqual([
        { tag: { id: "q4" } },
        { tag: { id: { in: ["q4", "health"] } } },
        ["q4"],
    ]);
});

test("compare a reference to any type by object and type", () => {
    // compare a revision's object with one note, all tasks, and both
    const [is] = revision.filter("parent", {}, new RelationGraph([]))?.comparisons ?? [];
    const tasks = { packageId: task.package.id, type: "task" };
    const written = [["plan"], [tasks], ["plan", tasks]].map((values) => is?.write(values));

    expect({
        written,
        read: written.map((each) => (each === undefined ? undefined : is?.read(each))),
    }).toEqual({
        written: [{ id: "plan" }, tasks, { in: [{ id: "plan" }, tasks] }],
        read: [["plan"], [tasks], ["plan", tasks]],
    });
});

test("write a filter's condition by its default comparison", () => {
    // match a list, several lists, another list or none, a tag through its taggings, and nothing
    const lists = task.filter("list", {}, new RelationGraph([]));
    const tags = task.filter("taggings", {}, new RelationGraph([]));
    const [, isNot] = lists?.comparisons ?? [];

    expect([
        lists?.where(["work"]),
        isNot?.write(["work"]),
        lists?.where(["work", "home"]),
        tags?.where(["q4"]),
        lists?.where([]),
        task.filter("code", {}, new RelationGraph([])),
    ]).toEqual([
        { list: { id: "work" } },
        { id: { OR: [{ ne: "work" }, { isNull: true }] } },
        { list: { id: { in: ["work", "home"] } } },
        { taggings: { tag: { id: "q4" } } },
        undefined,
        undefined,
    ]);
});

test("derive sorts from fields", () => {
    const sorts = task.sorts({}, new RelationGraph([])).map(({ name, type }) => [name, type.kind]);

    expect(sorts).toEqual([
        ["title", "text"],
        ["priority", "choice"],
        ["dueAt", "time"],
        ["startsOn", "date"],
        ["createdAt", "time"],
        ["updatedAt", "time"],
    ]);
});

test("sort by the fields people see and the number", () => {
    // share numbered plans, whose access people see in a dialog of its own
    const numberedPlan = defineObject({
        name: "plan",
        plural: "plans",
        title: t`${plural(argument("count"), { one: "plan", other: "plans" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        traits: [presentable({ properties: ["owner"] }), numbered({ prefix: "#" }), shareable({})],
    });
    const sorts = numberedPlan.sorts({}, new RelationGraph([])).map(({ name }) => name);

    expect(sorts).toEqual(["title", "number", "createdAt", "updatedAt"]);
});

test("derive groupings from fields", () => {
    const groupings = task
        .groupings({}, new RelationGraph([]))
        .map(({ name, type }) => [name, type.kind]);

    expect(groupings).toEqual([["priority", "choice"]]);
});

test("read back every filter", () => {
    // write each comparison of each filter of plans and revisions
    const relations = new RelationGraph([plan, list]);
    const types = [plan, revision].map((type) => {
        const options = FlagSet.options(type, relations);
        const conditions = type.filters({}, relations).flatMap(({ input, comparisons }) =>
            comparisons.flatMap((comparison) =>
                samplesOf(input.type.kind, comparison).flatMap((values): JsonCondition[] => {
                    const written = comparison.write(values);

                    return written === undefined ? [] : [{ [input.name]: written }];
                }),
            ),
        );

        return { options, conditions };
    });

    // read each alone and beside a search
    const read = types.map(({ options, conditions }) => ({
        alone: conditions.map((each) => Filter.parse(Filter.format(each, options), options)),
        searched:
            options.isSearched === true
                ? conditions.map((each) => Filter.format(searching(each), options))
                : [],
    }));
    expect(
        read.map(({ alone, searched }, index) => ({
            alone,
            searched: searched.map((text) =>
                Filter.parse(text, present(types[index], "a type").options),
            ),
        })),
    ).toEqual(
        types.map(({ options, conditions }) => ({
            alone: conditions,
            searched: options.isSearched === true ? conditions.map(searching) : [],
        })),
    );
});

/** Search for reserved words beside a condition. */
function searching(condition: JsonCondition): JsonCondition {
    return Object.hasOwn(condition, "SEARCH")
        ? condition
        : { AND: [condition, { SEARCH: "plan or launch" }] };
}

/** List values to compare a field with. */
function samplesOf(kind: string, { arity }: Comparison): readonly (readonly JsonValue[])[] {
    return arity === "span" ? TIME_SPANS.map(({ name }) => [name]) : (SAMPLES[kind] ?? []);
}
