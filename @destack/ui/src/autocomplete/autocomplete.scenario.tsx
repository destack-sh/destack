import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { autocompleteFruit } from "./autocomplete.example.tsx";
import { Autocomplete } from "./autocomplete.tsx";

/** Filter a list box by typing, move its focus from the search and choose with Enter. */
export const autocompleteFilterMoveAndChoose = defineScenario({
    of: Autocomplete,
    interaction: viewInteraction,
    name: "filterMoveAndChoose",
    description: t`Filter a list box by the typed text and its keywords, move its focus from the search with the arrow keys, and choose with Enter.`,
    from: autocompleteFruit,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Fruit" },
            value: "an",
            then: [
                { texts: { role: "option" }, is: ["Banana", "Mango"] },
                { texts: { role: "option", selected: true }, is: ["Banana"] },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { texts: { role: "option" }, is: ["Banana", "Mango"] },
                { texts: { role: "option", selected: true }, is: ["Mango"] },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { texts: { role: "option" }, is: ["Banana", "Mango"] },
                { texts: { role: "option", selected: true }, is: ["Mango"] },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            fill: { role: "combobox", name: "Fruit" },
            value: "trop",
            then: [
                { texts: { role: "option" }, is: ["Mango"] },
                { texts: { role: "option", selected: true }, is: ["Mango"] },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "Enter",
            then: [
                { texts: { role: "option" }, is: ["Mango"] },
                { texts: { role: "option", selected: true }, is: ["Mango"] },
                { text: { role: "status" }, is: "Mango" },
            ],
        },
    ],
});
