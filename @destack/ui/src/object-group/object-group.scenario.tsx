import { argument, plural, t } from "@destack/locale";
import { defineObject, field, ObjectGroup, type ObjectView } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { For } from "@destack/view";
import { ObjectGroupIcon } from "./object-group.tsx";

/** A note, which moves from an idea to a draft to done. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    container: "scope",
    fields: {
        /** How far the note is. */
        stage: field.state({
            initial: "idea",
            final: ["done"],
            states: {
                idea: { title: t.context("option")`Idea`, icon: "circle-dashed", color: "gray" },
                draft: { title: t.context("option")`Draft`, icon: "circle-half", color: "yellow" },
                done: { title: t.context("option")`Done`, icon: "check-circle", color: "green" },
            },
            transitions: {
                finish: { from: ["idea", "draft"], to: "done", permission: "write" },
            },
        }),
    },
});

/** The notes by stage. */
const VIEW: ObjectView = {
    name: "stages",
    title: t.context("title")`Notes by stage`,
    groupBy: ["stage"],
    hasEmptyGroups: true,
    layout: { kind: "list" },
};

/** The icon of each stage a list of notes groups by. */
export const objectGroupStages = defineScenario({
    of: ObjectGroupIcon,
    name: "stages",
    description: t`The icon of each stage a list of notes groups by, in the stage's color.`,
    layout: "padded",
    render: () => (
        <For each={["idea", "draft", "done"]}>
            {(stage) => (
                <ObjectGroupIcon
                    object={note}
                    view={VIEW}
                    group={
                        new ObjectGroup({
                            by: "stage",
                            value: stage,
                            rows: [],
                            object: undefined,
                            outer: undefined,
                        })
                    }
                />
            )}
        </For>
    ),
});
