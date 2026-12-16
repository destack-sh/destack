import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { note, WIKI_LINK_CALLS, wiki } from "../../tests/fixture/wiki.ts";
import { ObjectBacklinks } from "./object-backlinks.tsx";

/** The backlinks of a note another note blocks. */
export const objectBacklinksNote = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "note",
    description: t`The backlinks of a note another note blocks.`,
    parameters: {},
    render: () => <IncidentBacklinks />,
    when: WIKI_LINK_CALLS,
    then: [
        { count: { role: "heading", name: "Backlinks" }, is: 1 },
        { texts: { css: "[data-slot=link-list] [role=listitem]" }, is: ["Blocked by Deploys"] },
    ],
});

/** Render the backlinks of the Incidents note. */
function IncidentBacklinks(): JSX.Element {
    // read the note by its title
    const client = useClient({ note });
    const incidents = useQuery(() => client.note.findFirst({ where: { title: "Incidents" } }));

    return (
        <Show when={incidents()}>
            {(row) => <ObjectBacklinks reference={note.reference(row().scope, row().id)} />}
        </Show>
    );
}
