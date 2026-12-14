import * as style from "@destack/style";
import { type Message, t } from "@destack/locale";
import { ActionInput, type ActionType } from "@destack/object";
import type { OrderBy } from "@destack/db";
import { defineScenario } from "@destack/scenario";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal } from "@destack/view";
import { Sort, SortAdd, SortClear, SortList } from "./sort.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The styles of the examples. */
const styles = style.create({
    page: {
        display: "grid",
        gap: space[4],
    },
});

/** The fields of a task a person sorts by. */
const SORTS = [
    sortOf("title", t.context("label")`Title`, { kind: "text", form: "plain" }),
    sortOf("estimate", t.context("label")`Estimate`, { kind: "number" }),
    sortOf("due", t.context("label")`Due`, {
        kind: "time",
        unit: "millisecond",
        precision: "minute",
    }),
    sortOf("state", t.context("label")`State`, { kind: "choice", choices: [], machine: undefined }),
];

/** An order a person edits, as a query takes it. */
export const sortTasks = defineScenario({
    of: Sort,
    name: "tasks",
    description: t`An order a person edits, as a query takes it.`,
    layout: "padded",
    render: () => {
        const [orderBy, setOrderBy] = createSignal<OrderBy>({ due: "desc", title: "asc" });

        return (
            <div {...style.attrs(styles.page)}>
                <Sort sorts={SORTS} value={orderBy()} onValueChange={setOrderBy} />
                <output>{JSON.stringify(orderBy())}</output>
            </div>
        );
    },
});

/** An order beside each other, its fields dragged. */
export const sortRow = defineScenario({
    of: SortList,
    name: "row",
    description: t`An order beside each other, its fields dragged.`,
    layout: "padded",
    render: (properties) => (
        <Sort sorts={SORTS} defaultValue={{ due: "asc", estimate: "desc" }}>
            <SortList {...properties} />
            <SortAdd />
            <SortClear />
        </Sort>
    ),
});

/** Sort tasks by a field holding a value of some kind. */
function sortOf(name: string, label: Message, type: ActionType): ActionInput {
    return new ActionInput({ name, label, presence: "optional", type });
}

/** The fields of an order. */
const items = { css: "[data-slot=sort-item]" };

/** Turn a field around, then remove each, which closes the panel. */
export const sortReverseAndRemove = defineScenario({
    of: Sort,
    interaction: viewInteraction,
    name: "reverseAndRemove",
    description: t`Turn a field around, then remove each, which closes the panel.`,
    from: sortTasks,
    parameters: {},
    when: [
        { click: { role: "button", name: "2 sorts" }, then: [{ count: items, is: 2 }] },
        {
            click: { role: "button", name: "Newest first" },
            then: [{ focused: {}, is: "Oldest first" }],
        },
        {
            click: { css: "[data-slot=sort-item][aria-label=Due] [data-slot=sort-remove]" },
            then: [{ focused: {}, is: "Remove sort" }],
        },
        {
            press: "Enter",
            then: [
                { focused: {}, is: "Sort" },
                { count: items, is: 0 },
            ],
        },
    ],
});
