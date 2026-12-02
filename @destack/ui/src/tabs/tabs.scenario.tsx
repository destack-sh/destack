import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { tabsTriggerDisabled, tabsManual } from "./tabs.example.tsx";
import { Tabs } from "./tabs.tsx";

/** Select tabs with the arrow keys. */
export const tabsSelectWithArrowKeys = defineScenario({
    of: Tabs,
    interaction: viewInteraction,
    name: "selectWithArrowKeys",
    description: t`Select tabs as the arrow keys move the focus, skipping disabled tabs and wrapping.`,
    from: tabsTriggerDisabled,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "Edit" },
            then: [
                { focused: {}, is: "Edit" },
                { name: { role: "tab", selected: true }, is: "Edit" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Preview" },
                { name: { role: "tab", selected: true }, is: "Preview" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Edit" },
                { name: { role: "tab", selected: true }, is: "Edit" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Preview" },
                { name: { role: "tab", selected: true }, is: "Preview" },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "Preview" },
                { name: { role: "tab", selected: true }, is: "Preview" },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "Edit" },
                { name: { role: "tab", selected: true }, is: "Edit" },
            ],
        },
    ],
});

/** Move between manual tabs without selecting them. */
export const tabsMoveWithoutSelecting = defineScenario({
    of: Tabs,
    interaction: viewInteraction,
    name: "moveWithoutSelecting",
    description: t`Move the focus without selecting in manual activation, selecting on click.`,
    from: tabsManual,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "Edit" },
            then: [
                { focused: {}, is: "Edit" },
                { name: { role: "tab", selected: true }, is: "Edit" },
                { text: { role: "tabpanel" }, is: "Editor" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Preview" },
                { name: { role: "tab", selected: true }, is: "Edit" },
                { text: { role: "tabpanel" }, is: "Editor" },
            ],
        },
        {
            click: { role: "tab", name: "Preview" },
            then: [
                { focused: {}, is: "Preview" },
                { name: { role: "tab", selected: true }, is: "Preview" },
                { text: { role: "tabpanel" }, is: "Rendered" },
            ],
        },
    ],
});
