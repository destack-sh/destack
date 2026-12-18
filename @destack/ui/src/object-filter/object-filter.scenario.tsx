import * as style from "@destack/style";
import { type Message, t } from "@destack/locale";
import { ActionInput, type ActionType, Comparison, FilterField } from "@destack/object";
import { Condition, type JsonCondition, Moment, now } from "@destack/db";
import { defineScenario } from "@destack/scenario";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, useEnvironment } from "@destack/view";
import { Cluster } from "../cluster/index.ts";
import { Item, ItemContent, ItemTitle } from "../item/index.ts";
import { matchesFilter } from "./state.ts";
import { ObjectFilterInput } from "./input.tsx";
import { Header, HeaderActions, HeaderTitle } from "../header/index.ts";
import {
    ObjectFilter,
    ObjectFilterBar,
    ObjectFilterClear,
    ObjectFilterField,
    ObjectFilterItem,
    ObjectFilterGroup,
    ObjectFilterList,
    ObjectFilterMatch,
    ObjectFilterMenu,
    ObjectFilterAdd,
    ObjectFilterRemove,
    ObjectFilterValue,
    ObjectFilterValueContent,
    ObjectFilterValueIcons,
    ObjectFilterValueTrigger,
    ObjectFilterValueWords,
    useObjectFilterValue,
} from "./object-filter.tsx";
import { viewInteraction } from "@destack/view/scenario";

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
const PEOPLE = ["Ada", "Grace", "Barbara"].map((name) => ({
    value: name,
    title: name,
}));

/** The fields of a task a person filters by. */
const FILTERS = [
    filterOf("title", t.context("label")`Title`, { kind: "text", form: "plain" }),
    filterOf("state", t.context("label")`State`, {
        kind: "choice",
        choices: STATES,
        machine: undefined,
    }),
    filterOf("assignee", t.context("label")`Assignee`, { kind: "person" }),
    filterOf("estimate", t.context("label")`Estimate`, {
        kind: "number",
        minimum: 0,
    }),
    filterOf("due", t.context("label")`Due`, {
        kind: "time",
        unit: "millisecond",
        precision: "minute",
    }),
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
        {
            title: "Book the train",
            state: "open",
            assignee: "Ada",
            estimate: 1,
            due: today,
        },
        {
            title: "Pack",
            state: "doing",
            assignee: "Grace",
            estimate: 2,
            due: today + 2 * DAY,
        },
        {
            title: "Print tickets",
            state: "done",
            assignee: "Ada",
            estimate: 1,
            due: today - DAY,
        },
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
export const objectFilterTasks = defineScenario({
    of: ObjectFilter,
    name: "tasks",
    layout: "padded",
    render: () => {
        // match the tasks as the engine does
        const moment = Moment.of(useEnvironment());
        const [where, setWhere] = createSignal<JsonCondition>({
            state: { in: ["open", "doing"] },
        });
        const tasks = tasksAround(moment.now);
        const shown = () => tasks.filter((task) => matchesFilter(where(), task, moment));

        return (
            <div {...style.attrs(styles.page)}>
                <ObjectFilter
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

/** Tasks whose type searches their text, filtered by a field or searched from one menu. */
export const objectFilterSearch = defineScenario({
    of: ObjectFilter,
    name: "search",
    layout: "padded",
    render: () => {
        const [where, setWhere] = createSignal<JsonCondition>({ state: { in: ["open"] } });
        const search = new FilterField(
            new ActionInput({
                name: "search",
                label: t.context("label")`Text`,
                presence: "optional",
                type: { kind: "text", form: "plain" },
            }),
            [Comparison.search],
        );

        return (
            <div {...style.attrs(styles.page)}>
                <ObjectFilter
                    filters={[...FILTERS, search]}
                    choices={CHOICES}
                    value={where()}
                    onValueChange={setWhere}
                />
                <output>{JSON.stringify(where())}</output>
            </div>
        );
    },
});

/** Tasks filtered by text a person writes, its conditions as chips, the matches counted. */
export const objectFilterText = defineScenario({
    of: ObjectFilterInput,
    name: "text",
    layout: "padded",
    render: () => {
        // match the tasks as the engine does
        const moment = Moment.of(useEnvironment());
        const [where, setWhere] = createSignal<JsonCondition>({
            state: { in: ["open", "doing"] },
            estimate: { lte: 2 },
        });
        const tasks = tasksAround(moment.now);
        const shown = () => tasks.filter((task) => matchesFilter(where(), task, moment));

        return (
            <div {...style.attrs(styles.page)}>
                <ObjectFilter
                    filters={FILTERS}
                    choices={CHOICES}
                    value={where()}
                    onValueChange={setWhere}
                >
                    <ObjectFilterInput
                        aria-label="Filter"
                        placeholder="Filter by status:open, -assignee:Ada, estimate:>2"
                    />
                    <ObjectFilterBar>
                        <ObjectFilterList />
                        <ObjectFilterClear />
                    </ObjectFilterBar>
                </ObjectFilter>
                <output>
                    {shown().length} of {tasks.length} tasks
                </output>
            </div>
        );
    },
});

/** A list's header with the filter's button, and its conditions in a row under it. */
export const objectFilterBarTasks = defineScenario({
    of: ObjectFilterBar,
    name: "tasks",
    render: () => {
        const [where, setWhere] = createSignal<JsonCondition>({
            state: { in: ["open"] },
        });

        return (
            <ObjectFilter
                filters={FILTERS}
                choices={CHOICES}
                value={where()}
                onValueChange={setWhere}
            >
                <Header>
                    <HeaderTitle>Tasks</HeaderTitle>
                    <HeaderActions>
                        <ObjectFilterAdd />
                    </HeaderActions>
                </Header>
                <ObjectFilterBar>
                    <ObjectFilterList />
                    <ObjectFilterMatch />
                    <ObjectFilterClear />
                </ObjectFilterBar>
            </ObjectFilter>
        );
    },
});

/** Conditions of every kind, with a set of which any holds. */
export const objectFilterSets = defineScenario({
    of: ObjectFilterList,
    name: "sets",
    layout: "padded",
    render: (properties) => (
        <ObjectFilter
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
            <Cluster space="2" align="center">
                <ObjectFilterList {...properties} />
                <ObjectFilterAdd groups />
                <ObjectFilterMatch />
                <ObjectFilterClear />
            </Cluster>
        </ObjectFilter>
    ),
});

/** Conditions below each other with how they combine, and all of them under one button. */
export const objectFilterBuilder = defineScenario({
    of: ObjectFilterGroup,
    name: "builder",
    layout: "padded",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <ObjectFilter filters={FILTERS} choices={CHOICES} defaultValue={NESTED}>
                <ObjectFilterGroup />
            </ObjectFilter>
            <ObjectFilter filters={FILTERS} choices={CHOICES} defaultValue={NESTED}>
                <ObjectFilterMenu />
            </ObjectFilter>
        </div>
    ),
});

/** Conditions laid out by an app, without their comparison. */
export const objectFilterParts = defineScenario({
    of: ObjectFilterItem,
    name: "parts",
    layout: "padded",
    render: () => (
        <ObjectFilter
            filters={FILTERS}
            choices={CHOICES}
            defaultValue={{ state: "open", assignee: "Ada" }}
        >
            <Cluster space="2" align="center">
                <ObjectFilterAdd variant="outline">Narrow</ObjectFilterAdd>
                <ObjectFilterList>
                    {() => (
                        <ObjectFilterItem>
                            <ObjectFilterValue>
                                <ObjectFilterValueTrigger>
                                    <ObjectFilterValueIcons />
                                    <ObjectFilterValueWords>
                                        <OrWords />
                                    </ObjectFilterValueWords>
                                </ObjectFilterValueTrigger>
                                <ObjectFilterValueContent />
                            </ObjectFilterValue>
                            <ObjectFilterField />
                            <ObjectFilterRemove />
                        </ObjectFilterItem>
                    )}
                </ObjectFilterList>
            </Cluster>
        </ObjectFilter>
    ),
});

/** Filter a task's field by what it holds. */
function filterOf(name: string, label: Message, type: ActionType): FilterField {
    return new FilterField(new ActionInput({ name, label, presence: "optional", type }));
}

/** Write a condition's values joined by "or", in bold. */
function OrWords(): JSX.Element {
    const rule = useObjectFilterValue();

    return <b>{rule().values.map(String).join(" or ")}</b>;
}

/** The buttons of what conditions compare with. */
const values = { css: "[data-slot=filter-value]" };

/** Add a value by its name, then a text by its field, and remove both by the keyboard. */
export const objectFilterAddAndRemoveByKeyboard = defineScenario({
    of: ObjectFilter,
    interaction: viewInteraction,
    name: "addAndRemoveByKeyboard",
    from: objectFilterTasks,
    parameters: {},
    when: [
        { press: "f", then: [{ focused: {}, is: "Filter by…" }] },
        { fill: { role: "combobox", name: "Filter by…" }, value: "grace" },
        {
            press: "Enter",
            then: [
                { focused: {}, is: "Grace" },
                { count: values, is: 2 },
                { visible: { text: "Book the train" }, is: false },
            ],
        },
        { press: "f" },
        { fill: { role: "combobox", name: "Filter by…" }, value: "title" },
        { press: "Enter", then: [{ focused: {}, is: "Title" }] },
        { fill: { role: "textbox", name: "Title" }, value: "pa" },
        { press: "Enter", then: [{ focused: {}, is: "pa" }] },
        { press: "Tab" },
        {
            press: "Enter",
            then: [
                { focused: {}, is: "Remove filter" },
                { count: values, is: 2 },
            ],
        },
        { press: "Enter", then: [{ count: values, is: 1 }] },
    ],
});

/** Search the tasks' text from the filter's menu, the search kept in view under the matches. */
export const objectFilterSearchText = defineScenario({
    of: ObjectFilter,
    interaction: viewInteraction,
    name: "searchText",
    from: objectFilterSearch,
    parameters: {},
    when: [
        { press: "f", then: [{ focused: {}, is: "Search or filter…" }] },
        {
            fill: { role: "combobox", name: "Search or filter…" },
            value: "book",
            then: [{ visible: { role: "option", name: "Search “book”" }, is: true }],
        },
        { click: { role: "option", name: "Search “book”" }, then: [{ count: values, is: 2 }] },
    ],
});
