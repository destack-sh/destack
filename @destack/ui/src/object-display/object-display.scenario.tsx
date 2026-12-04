import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type ObjectView } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { createSignal } from "@destack/view";
import { ObjectDisplay } from "./object-display.tsx";

/** A note, with how much it matters and when it is due. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the note says. */
            title: field.string(schema.string()).labeled(t.context("label")`Title`),
            /** How much the note matters. */
            priority: field
                .integer({
                    1: { title: t.context("option")`High`, icon: "cell-signal-high" },
                    2: { title: t.context("option")`Low`, icon: "cell-signal-low" },
                })
                .labeled(t.context("label")`Priority`),
            /** When the note is due. */
            dueOn: field
                .date()
                .optional()
                .labeled(t.context("label")`Due`),
        },
        access: { permissions: { update: none() } },
    },
    (method) => ({
        edit: method.update("update", { fields: ["title", "priority", "dueOn"] }),
    }),
);

/** The notes by priority, as a list, showing when each is due. */
const VIEW: ObjectView = {
    name: "priorities",
    title: t.context("title")`Notes by priority`,
    groupBy: "priority",
    layout: { kind: "list" },
    fields: ["dueOn"],
};

/** A view of notes the person arranged, its options open. */
export const objectDisplayNotes = defineScenario({
    of: ObjectDisplay,
    name: "notes",
    description: t`A view of notes the person arranged, its options open.`,
    render: () => {
        // keep the view as the person arranges it
        const [view, setView] = createSignal(VIEW);
        const [isOpen, setOpen] = createSignal(true);

        return (
            <ObjectDisplay
                object={note}
                view={view()}
                onViewChange={setView}
                isArranged={view() !== VIEW}
                onReset={() => setView(VIEW)}
                onShare={() => setView(VIEW)}
                layouts={["list", "board"]}
                fields={["priority", "dueOn"]}
                isOpen={isOpen()}
                onOpenChange={setOpen}
            />
        );
    },
});
