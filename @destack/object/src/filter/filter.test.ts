import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { defineObject, field, RICH_TEXT, tagging } from "../index.ts";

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
        startsOn: field
            .date()
            .optional()
            .labeled(t.context("label")`Start`),
        list: field
            .reference(list, { delete: "keep" })
            .optional()
            .labeled(t.context("label")`List`),
    },
    attachments: [tagging.attach({ by: "write", label: t.context("label")`Tags` })],
});

test("label fields and attachments", () => {
    // read a field's label, an attachment's under its plural, and nothing for an unknown name
    const labels = [task.label("list"), task.label("taggings"), task.label("comments")];

    expect(labels).toEqual([t.context("label")`List`, t.context("label")`Tags`, undefined]);
});

test("derive filters from fields", () => {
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
        ["taggings", "object", ["has"]],
    ]);
});

/** Read the first comparison of a task's field, its span relative to the moment. */
function within(name: string) {
    return task.filters().find(({ input }) => input.name === name)?.comparisons[0];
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
    const [has] = task.filters().find(({ input }) => input.name === "taggings")?.comparisons ?? [];
    const one = has?.write(["q4"]);
    const several = has?.write(["q4", "health"]);

    expect([one, several, one === undefined ? undefined : has?.read(one)]).toEqual([
        { tag: { id: "q4" } },
        { tag: { id: { in: ["q4", "health"] } } },
        ["q4"],
    ]);
});

test("write a filter's condition by its default comparison", () => {
    // match a list, several lists, another list or none, a tag through its taggings, and nothing
    const lists = task.filter("list");
    const tags = task.filter("taggings");
    const [, isNot] = lists?.comparisons ?? [];

    expect([
        lists?.where(["work"]),
        isNot?.write(["work"]),
        lists?.where(["work", "home"]),
        tags?.where(["q4"]),
        lists?.where([]),
        task.filter("code"),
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
    const sorts = task.sorts().map(({ name, value }) => [name, value.kind]);

    expect(sorts).toEqual([
        ["title", "text"],
        ["priority", "choice"],
        ["dueAt", "time"],
        ["startsOn", "date"],
        ["createdAt", "time"],
        ["updatedAt", "time"],
    ]);
});

test("derive groupings from fields", () => {
    const groupings = task.groupings().map(({ name, value }) => [name, value.kind]);

    expect(groupings).toEqual([["priority", "choice"]]);
});
