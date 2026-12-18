import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, tracked } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { ObjectActivity } from "./object-activity.tsx";

/** A note whose every change stays in its history. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the note says. */
            title: field.string(schema.string()).labeled(t.context("label")`title`),
        },
        access: { permissions: { write: none() } },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({ edit: method.update() }),
);

/** A new note's activity, without comments or changes yet. */
export const objectActivityNote = defineScenario({
    of: ObjectActivity,
    name: "note",
    render: () => (
        <ObjectActivity
            object={note}
            row={{
                id: "note-01996ab0-0000-7000-8000-000000000001",
                scope: Scope.universe.id,
                title: "Plan the offsite",
            }}
        />
    ),
    then: [{ count: { role: "heading", name: "Activity" }, is: 1 }],
});
