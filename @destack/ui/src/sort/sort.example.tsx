import { type Message, t } from "@destack/locale";
import { ActionInput, type ActionValue } from "@destack/object";
import type { OrderBy } from "@destack/db";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal } from "@destack/view";
import { Sort, SortAdd, SortClear, SortList } from "./sort.tsx";

/** The styles of the examples. */
const styles = style.create({
    page: {
        display: "grid",
        gap: space[4],
    },
});

/** The fields of a task a person sorts by. */
const SORTS = [
    sortOf("title", t.context("label")`Title`, { kind: "text" }),
    sortOf("estimate", t.context("label")`Estimate`, { kind: "number" }),
    sortOf("due", t.context("label")`Due`, { kind: "time" }),
    sortOf("state", t.context("label")`State`, { kind: "choice", choices: [] }),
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
function sortOf(name: string, label: Message, value: ActionValue): ActionInput {
    return new ActionInput({ name, label, presence: "optional", value });
}
