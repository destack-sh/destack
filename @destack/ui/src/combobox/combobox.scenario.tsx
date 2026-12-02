import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { comboboxMoveNote, comboboxTagNote } from "./combobox.example.tsx";
import { Combobox } from "./combobox.tsx";

/** Type into a combobox and choose an option with Enter. */
export const comboboxTypeAndChooseOption = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "typeAndChooseOption",
    description: t`Open a combobox's list as the person types, choose an option and close it.`,
    from: comboboxMoveNote,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Notebook" },
            value: "wo",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[role=listbox]" },
                    is: "combobox-input",
                },
                { texts: { role: "option", selected: true }, is: ["Work"] },
                { value: { role: "combobox", name: "Notebook" }, is: "wo" },
            ],
        },
        {
            press: "Enter",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: false },
                { attribute: "data-popover-open", of: { css: "[role=listbox]" }, is: null },
                { texts: { role: "option", selected: true }, is: [] },
                { value: { role: "combobox", name: "Notebook" }, is: "Work" },
            ],
        },
    ],
});

/** Close a combobox's list with Escape and clear it with a second Escape. */
export const comboboxCloseAndClearOnEscape = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "closeAndClearOnEscape",
    description: t`Open a combobox's list with the down arrow key and close it with Escape, then clear the input.`,
    from: comboboxMoveNote,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Notebook" },
            value: "tr",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: true },
                { value: { role: "combobox", name: "Notebook" }, is: "tr" },
            ],
        },
        {
            press: "Escape",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: false },
                { value: { role: "combobox", name: "Notebook" }, is: "tr" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: true },
                { value: { role: "combobox", name: "Notebook" }, is: "tr" },
            ],
        },
        {
            press: "Escape",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: false },
                { value: { role: "combobox", name: "Notebook" }, is: "tr" },
            ],
        },
        {
            press: "Escape",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: false },
                { value: { role: "combobox", name: "Notebook" }, is: "" },
            ],
        },
    ],
});

/** Choose several tags with the list open, and drop the last with Backspace. */
export const comboboxChooseSeveralAndDropLast = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "chooseSeveralAndDropLast",
    description: t`Add tags to a multiple combobox with Enter, its list open, and drop the last chip with Backspace from the empty input.`,
    from: comboboxTagNote,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Tags" },
            value: "fo",
            then: [
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel"] },
                { state: "expanded", of: { role: "combobox", name: "Tags" }, is: true },
            ],
        },
        {
            press: "Enter",
            then: [
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel", "food"] },
                { state: "expanded", of: { role: "combobox", name: "Tags" }, is: true },
            ],
        },
        {
            press: "Backspace",
            then: [
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel"] },
                { state: "expanded", of: { role: "combobox", name: "Tags" }, is: true },
            ],
        },
    ],
});

/** Create a tag from text no option has. */
export const comboboxCreateFromText = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "createFromText",
    description: t`Offer to create an option from text no option has, and choose it with Enter.`,
    from: comboboxTagNote,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Tags" },
            value: "summer",
            then: [
                { texts: { role: "option" }, is: ['Create "\u2068summer\u2069"'] },
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel"] },
            ],
        },
        {
            press: "Enter",
            then: [
                { texts: { role: "option" }, is: ["travel", "food", "family"] },
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel", "summer"] },
            ],
        },
    ],
});
