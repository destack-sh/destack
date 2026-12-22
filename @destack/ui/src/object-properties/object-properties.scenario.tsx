import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { SwatchName } from "@destack/style";
import { Scope } from "@destack/sync";
import { For, useLocale } from "@destack/view";
import { Inspector } from "../inspector/index.ts";
import {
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
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the note says. */
            title: field.string(schema.string()).labeled(t.context("label")`title`),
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
                            icon: "contrast",
                            color: "yellow",
                        },
                        done: {
                            title: t.context("option")`Done`,
                            icon: "circle-check",
                            color: "green",
                        },
                    },
                    transitions: {
                        write: { from: ["idea"], to: "draft", permission: "write" },
                        finish: { from: ["idea", "draft"], to: "done", permission: "write" },
                    },
                })
                .labeled(t.context("label")`stage`),
            /** When the note is due. */
            dueOn: field
                .date()
                .optional()
                .labeled(t.context("label")`due`),
            /** Who wrote the note, which no update sets. */
            author: field
                .string()
                .optional()
                .labeled(t.context("label")`author`),
        },
        access: { permissions: { write: none() } },
    },
    (method) => ({
        edit: method.update({ fields: ["title", "stage", "dueOn"] }),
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

/** A note's fields beside their labels: the editable ones as selects, the author as text. */
export const objectPropertiesNote = defineScenario({
    of: ObjectProperties,
    name: "note",
    render: () => {
        const locale = useLocale();

        return (
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale().render(t.context("title")`Properties`)}
                </ObjectPropertiesTitle>
                <ObjectPropertiesValues>
                    <ObjectProperty object={note} rows={[row]} name="stage" />
                    <ObjectProperty object={note} rows={[row]} name="dueOn" />
                    <ObjectProperty object={note} rows={[row]} name="author" />
                </ObjectPropertiesValues>
            </ObjectProperties>
        );
    },
});

/** An event with every kind of property a person sets in an inspector. */
const event = defineObject(
    {
        name: "event",
        plural: "events",
        title: t`${plural(argument("count"), { one: "event", other: "events" })}`,
        scope: Scope.universe.id,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            startsOn: field.date().labeled(t.context("label")`starts`, "calendar"),
            kind: field
                .enum({
                    meeting: { title: t.context("option")`Meeting`, icon: "users" },
                    focus: { title: t.context("option")`Focus time`, icon: "target" },
                })
                .labeled(t.context("label")`kind`),
            place: field
                .string()
                .optional()
                .labeled(t.context("label")`place`, "map-pin"),
            seats: field.number().labeled(t.context("label")`seats`, "users"),
            isPrivate: field.boolean().labeled(t.context("label")`private`),
            color: field.enum(SwatchName.choices).labeled(t.context("label")`color`),
            author: field.string().labeled(t.context("label")`author`),
        },
        access: { permissions: { write: none() } },
    },
    (method) => ({
        update: method.update({
            fields: ["startsOn", "kind", "place", "seats", "isPrivate", "color"],
        }),
    }),
);

/** A planning meeting without a place. */
const meeting = {
    id: "event-1",
    scope: Scope.universe.id,
    title: "Plan the release",
    startsOn: "2026-12-22",
    kind: "meeting",
    seats: 12,
    isPrivate: false,
    color: "blue",
    author: "Ada",
};

/** The properties of an event in an inspector, each beside its label. */
export const objectPropertiesEvent = defineScenario({
    of: ObjectProperties,
    name: "event",
    render: () => {
        const locale = useLocale();

        return (
            <Inspector style={{ width: "320px" }}>
                <ObjectProperties>
                    <ObjectPropertiesTitle>
                        {locale().render(t.context("title")`Properties`)}
                    </ObjectPropertiesTitle>
                    <ObjectPropertiesValues>
                        <For
                            each={[
                                "startsOn",
                                "kind",
                                "place",
                                "seats",
                                "isPrivate",
                                "color",
                                "author",
                            ]}
                        >
                            {(name) => (
                                <ObjectProperty object={event} rows={[meeting]} name={name} />
                            )}
                        </For>
                    </ObjectPropertiesValues>
                </ObjectProperties>
            </Inspector>
        );
    },
});
