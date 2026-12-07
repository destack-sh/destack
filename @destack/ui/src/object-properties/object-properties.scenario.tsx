import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { For, useLocale } from "@destack/view";
import { DataList, DataListItem, DataListLabel, DataListValue } from "../data-list/index.ts";
import {
    ObjectFieldLabel,
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectProperty,
} from "./object-properties.tsx";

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
            /** Who wrote the note, which no update sets. */
            author: field
                .string()
                .optional()
                .labeled(t.context("label")`Author`),
        },
        access: { permissions: { update: none(), write: none() } },
    },
    (method) => ({
        edit: method.update("update", { fields: ["title", "stage", "dueOn"] }),
    }),
);

/** A draft note due before the year's end. */
const row = {
    id: "note-1",
    scope: Scope.universe.id,
    title: "Release notes",
    stage: "draft",
    dueOn: "2026-12-20",
    author: "Ada",
};

/** A note's fields, each on the select that sets it, and the one nobody sets as it is. */
export const objectPropertiesNote = defineScenario({
    of: ObjectProperties,
    name: "note",
    description: t`A note's fields, each on the select that sets it, and the one nobody sets as it is.`,
    render: () => {
        const locale = useLocale();

        return (
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale.render(t.context("title")`Properties`)}
                </ObjectPropertiesTitle>
                <ObjectPropertiesValues>
                    <ObjectProperty object={note} row={row} name="stage" />
                    <ObjectProperty object={note} row={row} name="dueOn" />
                    <ObjectProperty object={note} row={row} name="author" />
                </ObjectPropertiesValues>
            </ObjectProperties>
        );
    },
});

/** A note's fields beside their labels. */
export const objectPropertiesLabeled = defineScenario({
    of: ObjectProperties,
    name: "labeled",
    description: t`A note's fields beside their labels.`,
    render: () => {
        const locale = useLocale();

        return (
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale.render(t.context("title")`Properties`)}
                </ObjectPropertiesTitle>
                <DataList orientation="horizontal">
                    <For each={["stage", "dueOn"]}>
                        {(name) => (
                            <DataListItem>
                                <DataListLabel>
                                    <ObjectFieldLabel object={note} name={name} />
                                </DataListLabel>
                                <DataListValue>
                                    <ObjectProperty object={note} row={row} name={name} />
                                </DataListValue>
                            </DataListItem>
                        )}
                    </For>
                </DataList>
            </ObjectProperties>
        );
    },
});
