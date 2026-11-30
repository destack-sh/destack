import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { defineObject, field, RICH_TEXT, tagging } from "../src/index.ts";

/** Lists, which tasks are on. */
const list = defineObject({
    name: "list",
    plural: "lists",
    title: t`${plural(argument("count"), { one: "List", other: "Lists" })}`,
    scope: [principal.space],
    fields: { name: field.string(schema.string().min(1)).labeled(t.context("label")`Name`) },
});

/** Tasks with a field of each kind people filter by, and tags. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
    scope: [principal.space],
    fields: {
        title: field.string(schema.string().min(1)).labeled(t.context("label")`Title`),
        notes: field.text(RICH_TEXT).labeled(t.context("label")`Notes`),
        code: field.string(schema.string()),
        priority: field
            .integer({
                0: { title: t.context("option")`None` },
                1: { title: t.context("option")`Urgent` },
            })
            .default(0)
            .labeled(t.context("label")`Priority`),
        dueAt: field
            .time()
            .optional()
            .labeled(t.context("label")`Due`),
        list: field
            .reference(list, { delete: "keep" })
            .optional()
            .labeled(t.context("label")`List`),
    },
    attachments: [tagging.attach({ by: "write" })],
});

test("derive filters from labeled fields and attachments, leaving text in chunks out", () => {
    const filters = task
        .filters()
        .map(({ input, comparisons }) => [
            input.name,
            input.value.kind,
            comparisons.map((comparison) => comparison.name),
        ]);

    expect(filters).toEqual([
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
        ["priority", "choice", ["is", "is-not", "is-empty", "is-present"]],
        [
            "dueAt",
            "time",
            ["within", "before", "after", "since", "until", "between", "is-empty", "is-present"],
        ],
        ["list", "object", ["is", "is-not", "is-empty", "is-present"]],
        ["taggings", "object", ["has"]],
    ]);
});

test("compare an attachment through the object it points to, and read the comparison back", () => {
    const [has] = task.filters().find(({ input }) => input.name === "taggings")?.comparisons ?? [];
    const one = has?.write(["q4"]);
    const several = has?.write(["q4", "health"]);

    expect([one, several, one === undefined ? undefined : has?.read(one)]).toEqual([
        { tag: { id: "q4" } },
        { tag: { id: { in: ["q4", "health"] } } },
        ["q4"],
    ]);
});

test("derive sorts from labeled fields whose values order, then a record's times", () => {
    const sorts = task.sorts().map(({ name, value }) => [name, value.kind]);

    expect(sorts).toEqual([
        ["title", "text"],
        ["priority", "choice"],
        ["dueAt", "time"],
        ["createdAt", "time"],
        ["updatedAt", "time"],
    ]);
});

test("derive groupings from labeled fields with choices, leaving unordered lists out", () => {
    const groupings = task.groupings().map(({ name, value }) => [name, value.kind]);

    expect(groupings).toEqual([["priority", "choice"]]);
});
