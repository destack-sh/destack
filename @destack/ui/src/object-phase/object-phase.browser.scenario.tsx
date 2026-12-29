import { t } from "@destack/locale";
import { layout, revision, template } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { definePhaseRoute, defineRoutes, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameRoot } from "../frame/frame.tsx";
import { person } from "../test/person.ts";
import { note } from "../test/wiki.ts";

/** A notebook, whose routes list notes and people, with their phases. */
const notebook = defineView({
    name: "notebook",
    title: t.context("title")`Notebook`,
    objects: [note, person, template, layout, revision],
    component: async () => ({ default: () => <FrameRoot view={notebook} /> }),
    routes: [
        ...Object.values(defineRoutes(note, { list: async () => ({ default: () => null }) })),
        ...Object.values(defineRoutes(person, { list: async () => ({ default: () => null }) })),
        definePhaseRoute(() => import("./index.ts")),
    ],
});

/** Open the empty trash. */
export const objectPhaseEmpty = defineScenario({
    of: notebook,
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
    of: notebook,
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
    of: notebook,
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
