import { argument, plural, t } from "@destack/locale";
import type { JsonCondition } from "@destack/db";
import { defineObject, field, ObjectFacet, type ObjectView } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { createSignal } from "@destack/view";
import { FilterFacet } from "./facet.tsx";
import { Filter } from "./filter.tsx";

/** A note, which moves from an idea to a draft to done. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    fields: {
        /** How far the note is. */
        stage: field
            .enum({
                idea: { title: t.context("option")`Idea`, icon: "circle-dashed" },
                draft: { title: t.context("option")`Draft`, icon: "circle-half" },
                done: { title: t.context("option")`Done`, icon: "check-circle" },
            })
            .optional()
            .labeled(t.context("label")`Stage`)
            .labeledNone(t.context("option")`No stage`),
    },
});

/** Every note. */
const VIEW: ObjectView = {
    name: "all",
    title: t.context("title")`All notes`,
    layout: { kind: "list" },
};

/** Seven notes counted by stage, as a grouped count measures them, in no order. */
const FACET = new ObjectFacet(note, VIEW, "stage", [
    { group: { stage: "done" }, values: { count: 3 } },
    { group: { stage: "idea" }, values: { count: 2 } },
    { group: { stage: null }, values: { count: 1 } },
    { group: { stage: "draft" }, values: { count: 1 } },
]);

/** The notes counted by stage, picking the done ones in the filter, then every note again. */
export const filterFacetStages = defineScenario({
    of: FilterFacet,
    interaction: viewInteraction,
    name: "stages",
    description: t`The notes counted by stage, picking the done ones in the filter, then every note again.`,
    layout: "padded",
    render: () => {
        // follow the condition the facet writes
        const [where, setWhere] = createSignal<JsonCondition>({}, { ownedWrite: true });

        return (
            <Filter filters={note.filters()} value={where()} onValueChange={setWhere}>
                <FilterFacet facet={FACET} />
                <output>{JSON.stringify(where())}</output>
            </Filter>
        );
    },
    when: [
        {
            click: { role: "button", name: "Done 3" },
            then: [{ count: { text: '{"stage":"done"}' }, is: 1 }],
        },
        {
            click: { role: "button", name: "No stage 1" },
            then: [{ count: { text: '{"stage":{"isNull":true}}' }, is: 1 }],
        },
        {
            click: { role: "button", name: "All 7" },
            then: [{ count: { text: "{}" }, is: 1 }],
        },
    ],
});
