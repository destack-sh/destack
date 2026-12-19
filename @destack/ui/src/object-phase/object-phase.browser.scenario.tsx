import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { wiki } from "../../tests/fixture/wiki.ts";

/** The wiki's trash, which no type of it allows, as an empty phase. */
export const objectPhaseEmpty = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "empty",
    parameters: {},
    when: [{ set: { path: "/phases", query: { phase: "trashed" } } }],
    then: [
        { count: { role: "heading", name: "Trash" }, is: 1 },
        { count: { text: "Trash is empty" }, is: 1 },
    ],
});

/** Open the templates with none made yet, which offers making the first. */
export const objectPhaseTemplatesEmpty = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "templatesEmpty",
    parameters: {},
    when: [{ set: { path: "/phases", query: { phase: "template" } } }],
    then: [
        { count: { role: "button", name: "New template" }, is: 1 },
        { count: { text: "No templates" }, is: 1 },
    ],
});

/** Make the first note template, which the templates then list under Notes. */
export const objectPhaseTemplates = defineScenario({
    of: wiki,
    from: objectPhaseTemplatesEmpty,
    interaction: viewInteraction,
    name: "templates",
    parameters: {},
    when: [
        { click: { role: "button", name: "New template" } },
        { fill: { role: "textbox", name: "Title", within: { role: "dialog" } }, value: "Standup" },
        { press: "Enter" },
    ],
    then: [
        { count: { role: "heading", name: "Notes" }, is: 1 },
        { count: { text: "Standup" }, is: 1 },
    ],
});
