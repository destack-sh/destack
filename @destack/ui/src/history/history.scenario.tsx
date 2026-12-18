import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, tracked } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { History, HistoryContent, HistoryList, HistorySidebar, HistoryTitle } from "./history.tsx";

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

/** A note's history, closed until its action opens it. */
export const historyNote = defineScenario({
    of: History,
    interaction: viewInteraction,
    name: "note",
    render: () => (
        <History
            object={note}
            reference={{
                packageId: note.package.id,
                type: note.name,
                scope: Scope.universe.id,
                id: "note-01996ab0-0000-7000-8000-000000000001",
            }}
        >
            <HistoryContent>
                <HistorySidebar>
                    <HistoryTitle />
                    <HistoryList />
                </HistorySidebar>
            </HistoryContent>
        </History>
    ),
    then: [{ count: { role: "dialog" }, is: 0 }],
});
