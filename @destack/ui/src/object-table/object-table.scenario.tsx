import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { For } from "@destack/view";
import { ObjectFieldLabel } from "../object-properties/index.ts";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "../table/index.ts";
import {
    ObjectTable,
    ObjectTableRow,
    ObjectTableTitle,
    ObjectTableValue,
} from "./object-table.tsx";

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

/** A launch's notes, one an idea, one a draft and one done. */
const NOTES = [
    { id: "pricing", scope: Scope.universe.id, title: "Pricing page", stage: "idea" },
    { id: "post", scope: Scope.universe.id, title: "Launch post", stage: "draft" },
    { id: "brief", scope: Scope.universe.id, title: "Press brief", stage: "done" },
];

/** The fields each row sets in place. */
const FIELDS = ["stage", "dueOn"];

/** A launch's notes as a table, each stage and due date set in place. */
export const objectTableNotes = defineScenario({
    of: ObjectTable,
    name: "notes",
    description: t`A launch's notes as a table, each stage and due date set in place.`,
    render: () => (
        <ObjectTable object={note}>
            <TableHeader>
                <TableRow>
                    <TableHead>
                        <ObjectFieldLabel object={note} name="title" />
                    </TableHead>
                    <For each={FIELDS}>
                        {(name) => (
                            <TableHead>
                                <ObjectFieldLabel object={note} name={name} />
                            </TableHead>
                        )}
                    </For>
                </TableRow>
            </TableHeader>
            <TableBody>
                <For each={NOTES} keyed={(row) => row.id}>
                    {(row) => (
                        <ObjectTableRow object={note} row={row()}>
                            <TableCell>
                                <ObjectTableTitle object={note} row={row()} onOpen={() => {}} />
                            </TableCell>
                            <For each={FIELDS}>
                                {(name) => (
                                    <TableCell>
                                        <ObjectTableValue object={note} row={row()} name={name} />
                                    </TableCell>
                                )}
                            </For>
                        </ObjectTableRow>
                    )}
                </For>
            </TableBody>
        </ObjectTable>
    ),
});
