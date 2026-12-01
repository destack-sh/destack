import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { createSignal, For } from "@destack/view";
import { SearchField } from "./search-field.tsx";

/** The notebooks to search. */
const NOTEBOOKS = ["Trips", "Work", "Recipes", "Garden"];

/** A list narrowed by what a person types. */
export const searchFieldNotebooks = defineScenario({
    of: SearchField,
    name: "notebooks",
    description: t`A list narrowed by what a person types.`,
    render: (properties) => {
        const [text, setText] = createSignal("");
        const found = () =>
            NOTEBOOKS.filter((name) => name.toLowerCase().includes(text().toLowerCase()));

        return (
            <div>
                <SearchField {...properties} value={text()} onValueChange={setText} />
                <ul>
                    <For each={found()}>{(name) => <li>{name}</li>}</For>
                </ul>
            </div>
        );
    },
    when: [{ set: { placeholder: "Find a notebook" } }],
});
