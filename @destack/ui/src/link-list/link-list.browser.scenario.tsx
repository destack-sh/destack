import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { wiki } from "../test/wiki.ts";

/** Find the links of a person. */
const linksOf = (name: string) => ({
    css: "[data-slot=item-content]",
    within: { role: "region", name },
});

/** Ben with a manager, a partner and a note, each read from the other end too. */
export const linkListRelations = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "relations",
    parameters: {},
    when: [
        { set: { path: "/people" } },
        {
            call: "person.create",
            as: "owner",
            input: { name: "Anna", jobTitle: "Designer", city: "Zurich" },
            bind: "anna",
        },
        { call: "person.create", as: "owner", input: { name: "Ben" }, bind: "ben" },
        {
            call: "person.create",
            as: "owner",
            input: { name: "Carol", jobTitle: "Design lead", city: "Zurich" },
            bind: "carol",
        },
        { call: "note.create", as: "owner", input: { title: "Interview" }, bind: "interview" },
        {
            call: "link.create",
            as: "owner",
            input: { parent: "$ben.reference", kind: "manager", target: "$anna.reference" },
        },
        {
            call: "link.create",
            as: "owner",
            input: { parent: "$ben.reference", kind: "partner", target: "$carol.reference" },
        },
        {
            call: "link.create",
            as: "owner",
            input: { parent: "$ben.reference", target: "$interview.reference" },
        },
    ],
    then: [
        { texts: linksOf("Anna"), is: ["Manages Ben"] },
        {
            texts: linksOf("Ben"),
            is: ["Manager Anna", "Partner Carol", "Related to Interview"],
        },
        { texts: linksOf("Carol"), is: ["Partner Ben"] },
    ],
});

/** Give Anna a manager in the form, which offers people and leaves the note out. */
export const linkListAddRelation = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "addRelation",
    from: linkListRelations,
    parameters: {},
    when: [
        {
            click: {
                role: "button",
                name: "Add link",
                within: { role: "region", name: "Anna" },
            },
        },
        { click: { role: "button", name: "Related to" } },
        { click: { role: "menuitemradio", name: "Manager" } },
        {
            click: { role: "button", name: "Target" },
            then: [{ texts: { role: "menuitemradio" }, is: ["Carol", "Ben"] }],
        },
        { click: { role: "menuitemradio", name: "Carol" } },
        {
            click: { role: "button", name: "Add link", within: { role: "dialog" } },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: linksOf("Anna"), is: ["Manager Carol", "Manages Ben"] },
        { texts: linksOf("Carol"), is: ["Partner Ben", "Manages Anna"] },
    ],
});

/** Merge Carol into Anna from her menu, keeping Carol's name, then undo it. */
export const linkListMerge = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "merge",
    from: linkListRelations,
    parameters: {},
    when: [
        {
            click: {
                role: "button",
                name: "More actions",
                within: { role: "region", name: "Anna" },
            },
        },
        {
            click: { role: "menuitem", name: "Merge" },
            then: [{ texts: { role: "menuitemradio" }, is: ["Carol", "Ben"] }],
        },
        {
            click: { role: "menuitemradio", name: "Carol" },
            then: [
                {
                    texts: { css: "label", within: { role: "dialog" } },
                    is: ["Anna", "Carol", "Designer", "Design lead"],
                },
            ],
        },
        { click: { role: "radio", name: "Design lead" } },
        { click: { role: "radio", name: "Carol" } },
        {
            click: { role: "button", name: "Merge", within: { role: "dialog" } },
            then: [
                { count: { role: "region", name: "Anna" }, is: 0 },
                { texts: linksOf("Carol"), is: ["Manages Ben", "Partner Ben"] },
            ],
        },
        { press: "ControlOrMeta+z" },
    ],
    then: [
        { texts: linksOf("Anna"), is: ["Manages Ben"] },
        { texts: linksOf("Carol"), is: ["Partner Ben"] },
    ],
});
