import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, layout, nested, revision, template } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { definePhaseRoute, defineRoutes, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameRoot } from "../frame/frame.tsx";
import { person } from "../test/person.ts";
import { note } from "../test/wiki.ts";

/** A person's shifts, whose open ones keep the person in the trash. */
const shift = defineObject(
    {
        name: "shift",
        plural: "shifts",
        title: t`${plural(argument("count"), { one: "shift", other: "shifts" })}`,
        scope: [principal.space],
        fields: { isOpen: field.boolean().default(true) },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [
            nested({
                in: person,
                add: "write",
                delete: "cascade",
                block: { where: { isOpen: true }, reason: t`A shift is still open.` },
            }),
        ],
    },
    (method) => ({ create: method.create() }),
);

/** A notebook, whose routes list notes and people, with their phases. */
const notebook = defineView({
    name: "notebook",
    title: t.context("title")`Notebook`,
    objects: [note, person, shift, template, layout, revision],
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

/** Empty a trash where one person still has a shift, who stays with the reason. */
export const objectPhaseEmptied = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "emptied",
    from: objectPhaseEmpty,
    parameters: {},
    when: [
        { call: "person.create", as: "owner", input: { name: "Ada" }, bind: "ada" },
        { call: "person.create", as: "owner", input: { name: "Grace" }, bind: "grace" },
        { call: "person.create", as: "owner", input: { name: "Lena" }, bind: "lena" },
        { call: "shift.create", as: "owner", input: { parent: "$ada.reference" } },
        { call: "person.delete", as: "owner", input: { id: "$ada.id" } },
        { call: "person.delete", as: "owner", input: { id: "$grace.id" } },
        { call: "person.delete", as: "owner", input: { id: "$lena.id" } },
        {
            click: { role: "button", name: "Empty trash" },
            then: [
                { count: { role: "alertdialog", name: "Delete 2 people forever?" }, is: 1 },
                { count: { text: "You cannot undo this." }, is: 1 },
            ],
        },
        { click: { role: "button", name: "Delete forever", within: { role: "alertdialog" } } },
    ],
    then: [
        { count: { text: "A shift is still open." }, is: 1 },
        { count: { text: "Ada" }, is: 1 },
        { count: { text: "Grace" }, is: 0 },
        { count: { text: "2 people deleted forever" }, is: 1 },
        { count: { role: "button", name: "Empty trash" }, is: 0 },
    ],
});
