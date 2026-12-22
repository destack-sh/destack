import { defineScenario } from "@destack/scenario";
import { For, type JSX, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Button } from "../button/index.ts";
import { Stack } from "../stack/index.ts";
import { note, WIKI_CALLS, wiki } from "../test/wiki.ts";
import { ObjectItem } from "./object-item.tsx";

/** Notes as one line each, with a button to answer them. */
export const objectItemNotes = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "items",
    parameters: {},
    render: () => <Notes />,
    when: WIKI_CALLS,
    then: [
        { count: { text: "Incidents" }, is: 1 },
        { count: { css: "[data-slot=item]" }, is: 2 },
    ],
});

/** Render the notes. */
function Notes(): JSX.Element {
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "asc" } }));

    return (
        <Stack space="3">
            <For each={notes()}>
                {(row) => (
                    <ObjectItem reference={note.reference(row.scope, row.id)}>
                        <Button size="sm" variant="outline">
                            Mark as done
                        </Button>
                    </ObjectItem>
                )}
            </For>
        </Stack>
    );
}
