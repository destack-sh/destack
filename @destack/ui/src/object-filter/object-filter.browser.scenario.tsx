import { t } from "@destack/locale";
import { ActionInput, FilterField } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { useLocationState } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectFilter } from "./object-filter.tsx";

/** The list of every task. */
const TASKS = {
    object: { packageId: import.meta.destack.package.id, type: "task" },
    within: {},
    filter: {},
};

/** The fields of a task a person filters by. */
const FILTERS = [
    new FilterField(
        new ActionInput({
            name: "title",
            label: t.context("label")`title`,
            presence: "optional",
            type: { kind: "text", form: "plain" },
        }),
    ),
];

/** Type into a filter of the page's entry, then between its letters. */
export const objectFilterTyping = defineScenario({
    of: ObjectFilter,
    interaction: viewInteraction,
    name: "typing",
    layout: "padded",
    render: () => {
        const entry = useLocationState();
        const filter = () => entry.state().list?.filter ?? {};

        return (
            <>
                <ObjectFilter
                    filters={FILTERS}
                    value={filter()}
                    onValueChange={(next) => entry.change({ list: { ...TASKS, filter: next } })}
                />
                <output>{JSON.stringify(filter())}</output>
            </>
        );
    },
    when: [
        { press: "f" },
        { fill: { role: "combobox", name: "Filter by" }, value: "title" },
        { press: "Enter", then: [{ focused: {}, is: "Title" }] },
        { press: "p" },
        { press: "l" },
        { press: "n" },
        { press: "ArrowLeft" },
        { press: "a" },
        {
            press: "n",
            then: [
                { focused: {}, is: "Title" },
                { value: { role: "textbox", name: "Title" }, is: "plann" },
                { texts: { css: "output" }, is: ['{"title":{"ilike":"%plann%"}}'] },
            ],
        },
    ],
});
