import { type Message, t } from "@destack/locale";
import { ActionInput, type ActionValue, ObjectFilter } from "@destack/object";
import { Condition, type JsonCondition, now } from "@destack/db";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, For, useEnvironment } from "@destack/view";
import { Item, ItemContent, ItemTitle } from "../item/index.ts";
import { matchesFilter } from "./control.ts";
import {
    Filter,
    FilterClear,
    FilterField,
    FilterItem,
    FilterGroup,
    FilterList,
    FilterMatch,
    FilterMenu,
    FilterAdd,
    FilterRemove,
    FilterValue,
} from "./filter.tsx";

/** The styles of the examples. */
const styles = style.create({
    page: {
        display: "grid",
        gap: space[4],
        width: "100%",
    },
});

/** A day, in milliseconds. */
const DAY = 86_400_000;

/** The states of a task. */
const STATES = [
    { value: "open", title: t.context("option")`Open`, color: "gray" },
    { value: "doing", title: t.context("option")`Doing`, color: "blue" },
    { value: "done", title: t.context("option")`Done`, color: "green" },
] as const;

/** The people of a task. */
const PEOPLE = ["Ada", "Grace", "Barbara"].map((name) => ({ value: name, title: name }));

/** The fields of a task a person filters by. */
const FILTERS = [
    filterOf("title", t.context("label")`Title`, { kind: "text" }),
    filterOf("state", t.context("label")`State`, { kind: "choice", choices: STATES }),
    filterOf("assignee", t.context("label")`Assignee`, { kind: "person" }),
    filterOf("estimate", t.context("label")`Estimate`, { kind: "number", minimum: 0 }),
    filterOf("due", t.context("label")`Due`, { kind: "time" }),
    filterOf("isPinned", t.context("label")`Pinned`, { kind: "boolean" }),
];

/** The values a person picks for the filters that list none of their own. */
const CHOICES = { assignee: PEOPLE };

/** Tasks of Ada's that are open, or short and due this week. */
const NESTED: JsonCondition = Condition.json({
    AND: [
        { assignee: "Ada" },
        {
            OR: [
                { state: "open" },
                {
                    AND: [
                        { estimate: { lte: 2 } },
                        {
                            due: {
                                gte: now.start("week"),
                                lt: now.start("week").plus({ days: 7 }),
                            },
                        },
                    ],
                },
            ],
        },
    ],
});

/** Some tasks, due around now. */
function tasksAround(today: number) {
    return [
        { title: "Book the train", state: "open", assignee: "Ada", estimate: 1, due: today },
        { title: "Pack", state: "doing", assignee: "Grace", estimate: 2, due: today + 2 * DAY },
        { title: "Print tickets", state: "done", assignee: "Ada", estimate: 1, due: today - DAY },
        {
            title: "Book the hotel",
            state: "open",
            assignee: null,
            estimate: 3,
            due: today + 9 * DAY,
        },
    ];
}

/** Tasks narrowed by what a person filters by, as a query would be. */
export const filterTasks = defineScenario({
    of: Filter,
    name: "tasks",
    description: t`Tasks narrowed by what a person filters by, as a query would be.`,
    layout: "padded",
    render: () => {
        // match the tasks as the engine does
        const { clock, timeZone } = useEnvironment();
        const moment = { now: clock.now(), timeZone };
        const [where, setWhere] = createSignal<JsonCondition>({ state: { in: ["open", "doing"] } });
        const tasks = tasksAround(moment.now);
        const shown = () => tasks.filter((task) => matchesFilter(where(), task, moment));

        return (
            <div {...style.attrs(styles.page)}>
                <Filter
                    filters={FILTERS}
                    choices={CHOICES}
                    value={where()}
                    onValueChange={setWhere}
                />
                <div>
                    <For each={shown()}>
                        {(task) => (
                            <Item>
                                <ItemContent>
                                    <ItemTitle>{task.title}</ItemTitle>
                                </ItemContent>
                            </Item>
                        )}
                    </For>
                </div>
                <output>{JSON.stringify(where())}</output>
            </div>
        );
    },
});

/** Conditions of every kind, with a set of which any holds. */
export const filterSets = defineScenario({
    of: FilterList,
    name: "sets",
    description: t`Conditions of every kind, with a set of which any holds.`,
    layout: "padded",
    render: (properties) => (
        <Filter
            filters={FILTERS}
            choices={CHOICES}
            defaultValue={{
                AND: [
                    { title: { ilike: "%book%" } },
                    { estimate: { gte: 1, lte: 3 } },
                    { due: { lt: Date.UTC(2026, 10, 30) } },
                    { assignee: { isNull: true } },
                    { OR: [{ state: "open" }, { isPinned: true }] },
                ],
            }}
        >
            <FilterList {...properties} />
            <FilterAdd groups />
            <FilterMatch />
            <FilterClear />
        </Filter>
    ),
});

/** Conditions below each other with how they combine, and all of them under one button. */
export const filterBuilder = defineScenario({
    of: FilterGroup,
    name: "builder",
    description: t`Conditions below each other with how they combine, and all under one button.`,
    layout: "padded",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <Filter filters={FILTERS} choices={CHOICES} defaultValue={NESTED}>
                <FilterGroup />
            </Filter>
            <Filter filters={FILTERS} choices={CHOICES} defaultValue={NESTED}>
                <FilterMenu />
            </Filter>
        </div>
    ),
});

/** Conditions laid out by an app, without their comparison. */
export const filterParts = defineScenario({
    of: FilterItem,
    name: "parts",
    description: t`Conditions laid out by an app, without their comparison.`,
    layout: "padded",
    render: () => (
        <Filter
            filters={FILTERS}
            choices={CHOICES}
            defaultValue={{ state: "open", assignee: "Ada" }}
        >
            <FilterAdd variant="outline">Narrow</FilterAdd>
            <FilterList>
                {() => (
                    <FilterItem>
                        <FilterValue words={(values) => <b>{values.map(String).join(" or ")}</b>} />
                        <FilterField />
                        <FilterRemove />
                    </FilterItem>
                )}
            </FilterList>
        </Filter>
    ),
});

/** Filter a task's field by what it holds. */
function filterOf(name: string, label: Message, value: ActionValue): ObjectFilter {
    return new ObjectFilter(new ActionInput({ name, label, presence: "optional", value }));
}
