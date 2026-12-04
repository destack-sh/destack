import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { ObjectProperties } from "./object-properties.tsx";

/** A note, which moves from an idea to a draft to done. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the note says. */
            title: field.string(schema.string()).labeled(t.context("label")`Title`),
            /** How far the note is. */
            stage: field
                .state({
                    initial: "idea",
                    final: ["done"],
                    states: {
                        idea: {
                            title: t.context("option")`Idea`,
                            icon: "circle-dashed",
                            color: "gray",
                        },
                        draft: {
                            title: t.context("option")`Draft`,
                            icon: "circle-half",
                            color: "yellow",
                        },
                        done: {
                            title: t.context("option")`Done`,
                            icon: "check-circle",
                            color: "green",
                        },
                    },
                    transitions: {
                        write: { from: ["idea"], to: "draft", permission: "write" },
                        finish: { from: ["idea", "draft"], to: "done", permission: "write" },
                    },
                })
                .labeled(t.context("label")`Stage`),
            /** When the note is due. */
            dueOn: field
                .date()
                .optional()
                .labeled(t.context("label")`Due`),
        },
        access: { permissions: { update: none(), write: none() } },
    },
    (method) => ({
        edit: method.update("update", { fields: ["title", "stage", "dueOn"] }),
    }),
);

/** A note's fields by their labels, each on the select that sets it. */
export const objectPropertiesNote = defineScenario({
    of: ObjectProperties,
    name: "note",
    description: t`A note's fields by their labels, each on the select that sets it.`,
    render: () => (
        <ObjectProperties
            title={t.context("title")`Properties`}
            object={note}
            fields={[
                { name: "stage", placeholder: t.context("label")`Set stage` },
                { name: "dueOn", placeholder: t.context("label")`Set due date` },
            ]}
        />
    ),
});
