import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import { ListBox, ListBoxEmpty, ListBoxItem } from "../list-box/index.ts";
import { Autocomplete, AutocompleteInput } from "./autocomplete.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A search over a list box of fruits, reporting the fruit chosen with Enter or a click. */
export const autocompleteFruit = defineScenario({
    of: Autocomplete,
    name: "fruit",
    description: t`A search over a list box of fruits, reporting the fruit chosen with Enter or a click.`,
    render: () => {
        const [fruit, setFruit] = createSignal("");

        return (
            <>
                <Autocomplete>
                    <AutocompleteInput aria-label="Fruit" placeholder="Find a fruit" />
                    <ListBox aria-label="Fruits" onAction={(option) => setFruit(option.value())}>
                        <ListBoxEmpty>No fruit found</ListBoxEmpty>
                        <ListBoxItem>Apple</ListBoxItem>
                        <ListBoxItem>Banana</ListBoxItem>
                        <ListBoxItem keywords={["tropical"]}>Mango</ListBoxItem>
                    </ListBox>
                </Autocomplete>
                <output>{fruit()}</output>
            </>
        );
    },
});

/** A search that finds no fruit, showing the list box's empty note. */
export const autocompleteNoFruit = defineScenario({
    of: Autocomplete,
    name: "noFruit",
    description: t`A search that finds no fruit, showing the list box's empty note.`,
    render: (properties) => (
        <Autocomplete {...properties}>
            <AutocompleteInput aria-label="Fruit" />
            <ListBox aria-label="Fruits">
                <ListBoxEmpty>No fruit found</ListBoxEmpty>
                <ListBoxItem>Apple</ListBoxItem>
            </ListBox>
        </Autocomplete>
    ),
    when: [
        {
            set: {
                defaultValue: "kiwi",
            },
        },
    ],
});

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
