import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { tagFieldNote } from "./tag-field.example.tsx";
import { TagField } from "./tag-field.tsx";

/** The tags. */
const tags = { css: "[data-slot=tag-field-item]" };

/** The text of the next tag. */
const input = { css: "[data-slot=tag-field-input]" };

/** Add a tag by Enter, go to it by Backspace, and remove it by another. */
export const tagFieldType = defineScenario({
    of: TagField,
    interaction: viewInteraction,
    name: "type",
    description: t`Add a tag by Enter, go to it by Backspace, and remove it by another.`,
    from: tagFieldNote,
    parameters: {},
    when: [
        { click: input },
        { fill: input, value: "food" },
        {
            press: "Enter",
            then: [
                { texts: tags, is: ["travel", "lisbon", "spring", "food"] },
                { value: input, is: "" },
            ],
        },
        { press: "Backspace" },
        {
            press: "Backspace",
            then: [
                { texts: tags, is: ["travel", "lisbon", "spring"] },
                { text: { role: "status" }, is: "Removed ⁨food⁩" },
            ],
        },
    ],
});
