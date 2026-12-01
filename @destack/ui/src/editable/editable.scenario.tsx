import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { editablePage } from "./editable.example.tsx";
import { Editable } from "./editable.tsx";

/** The title as it is read. */
const title = { css: "h1 [data-slot=editable-preview]" };

/** The title as it is written. */
const input = { css: "h1 [data-slot=editable-input]" };

/** Change a title by the keys, leave a change, and put an empty one back. */
export const editableRename = defineScenario({
    of: Editable,
    interaction: viewInteraction,
    name: "rename",
    description: t`Change a title by the keys, leave a change, and put an empty one back.`,
    from: editablePage,
    parameters: {},
    when: [
        { focus: title },
        { press: "Enter" },
        { fill: input, value: "Autumn in Porto" },
        { press: "Enter", then: [{ text: title, is: "Autumn in Porto" }] },
        { press: "Enter" },
        { fill: input, value: "Winter" },
        { press: "Escape", then: [{ text: title, is: "Autumn in Porto" }] },
        { press: "Enter" },
        { fill: input, value: "" },
        { press: "Enter", then: [{ text: title, is: "Autumn in Porto" }] },
    ],
});
