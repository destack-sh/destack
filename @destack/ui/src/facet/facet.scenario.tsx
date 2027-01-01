import { argument, plural, t } from "@destack/locale";
import type { JsonCondition } from "@destack/db";
import { defineObject, field, ObjectFacet, RelationGraph, type Layout } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { createSignal } from "@destack/view";
import { Facet } from "./facet.tsx";
import { ObjectFilter } from "../object-filter/index.ts";

/** A note, which moves from an idea to a draft to done. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
    fields: {
        /** How far the note is. */
        stage: field
            .enum({
                idea: { title: t.context("option")`Idea`, icon: "circle-dashed" },
                draft: { title: t.context("option")`Draft`, icon: "contrast" },
                done: { title: t.context("option")`Done`, icon: "circle-check" },
            })
            .optional()
            .labeled(t.context("label")`stage`)
            .labeledNone(t.context("option")`No stage`),
        /** Whether others read the note. */
        isPublished: field
            .boolean({
                false: { title: t.context("option")`Private`, icon: "lock" },
                true: { title: t.context("option")`Published`, icon: "globe" },
            })
            .labeled(t.context("label")`published`),
    },
});

/** Every note. */
const LAYOUT: Layout = {
    name: "all",
    title: t.context("title")`All notes`,
    display: { kind: "list" },
};

/** Seven notes counted by stage, as a grouped count measures them, in no order. */
const FACET = new ObjectFacet(note, LAYOUT, "stage", [
    { group: { stage: "done" }, values: { count: 3 } },
    { group: { stage: "idea" }, values: { count: 2 } },
    { group: { stage: null }, values: { count: 1 } },
    { group: { stage: "draft" }, values: { count: 1 } },
]);

/** Seven notes counted by whether others read them. */
const PUBLISHED = new ObjectFacet(note, LAYOUT, "isPublished", [
    { group: { isPublished: true }, values: { count: 5 } },
    { group: { isPublished: false }, values: { count: 2 } },
]);

/** Take some stages, one alone, all but one, none, then every note again. */
export const facetStages = defineScenario({
    of: Facet,
    interaction: viewInteraction,
    name: "stages",
    layout: "padded",
    render: () => {
        // follow the condition the facet writes
        const [where, setWhere] = createSignal<JsonCondition>({}, { ownedWrite: true });

        return (
            <ObjectFilter
                filters={note.filters({}, new RelationGraph([note]))}
                value={where()}
                onValueChange={setWhere}
            >
                <Facet facet={FACET} />
                <output>{JSON.stringify(where())}</output>
            </ObjectFilter>
        );
    },
    when: [
        {
            click: { role: "button", name: "Done 3" },
            then: [{ count: { text: '{"stage":"done"}' }, is: 1 }],
        },
        {
            click: { role: "button", name: "Idea 2" },
            then: [{ count: { text: '{"stage":{"in":["done","idea"]}}' }, is: 1 }],
        },
        { click: { role: "button", name: "Done 3" }, button: "secondary" },
        {
            click: { role: "menuitem", name: "Show only" },
            then: [{ count: { css: "[data-choice=included]" }, is: 1 }],
        },
        { click: { role: "button", name: "No stage 1" }, button: "secondary" },
        {
            click: { role: "menuitem", name: "Exclude" },
            then: [{ count: { css: "[data-choice=excluded]" }, is: 1 }],
        },
        {
            click: { role: "button", name: "No stage 1" },
            then: [{ count: { text: "{}" }, is: 1 }],
        },
        {
            click: { role: "button", name: "No stage 1" },
            then: [{ count: { text: '{"stage":{"isNull":true}}' }, is: 1 }],
        },
        {
            click: { role: "button", name: "Clear" },
            then: [{ count: { text: "{}" }, is: 1 }],
        },
    ],
});

/** The notes counted by whether others read them, taking the private ones. */
export const facetBoolean = defineScenario({
    of: Facet,
    interaction: viewInteraction,
    name: "boolean",
    layout: "padded",
    render: () => {
        // follow the condition the facet writes
        const [where, setWhere] = createSignal<JsonCondition>({}, { ownedWrite: true });

        return (
            <ObjectFilter
                filters={note.filters({}, new RelationGraph([note]))}
                value={where()}
                onValueChange={setWhere}
            >
                <Facet facet={PUBLISHED} />
                <output>{JSON.stringify(where())}</output>
            </ObjectFilter>
        );
    },
    when: [
        {
            click: { role: "button", name: "Private 2" },
            then: [{ count: { text: '{"isPublished":false}' }, is: 1 }],
        },
        { click: { role: "button", name: "Private 2" }, button: "secondary" },
        {
            click: { role: "menuitem", name: "Exclude" },
            then: [
                { count: { text: '{"isPublished":{"OR":[{"ne":false},{"isNull":true}]}}' }, is: 1 },
            ],
        },
    ],
});
