import { defineScenario } from "@destack/scenario";
import { For, type JSX, Show, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { term } from "@destack/object";
import { note, WIKI_CALLS, wiki } from "../../tests/fixture/wiki.ts";
import { Toaster } from "../toast/index.ts";
import { ObjectTermDefinition, ObjectTermProperties } from "./object-term.tsx";

/** A note's term: its definition under the title, its status, aliases and matches beside. */
export const objectTermIncident = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "incident",
    parameters: {},
    render: () => <Terms />,
    when: WIKI_CALLS,
    then: [
        {
            count: { text: "Anything that breaks the product for people, until it is fixed." },
            is: 1,
        },
        { count: { text: "outage" }, is: 1 },
    ],
});

/** Render each note's term, as a note's page shows it. */
function Terms(): JSX.Element {
    // read the notes with their terms
    const client = useClient({ note, term });
    const notes = useQuery(() => client.note.findMany({ with: { term: true } }));

    return (
        // show toasts as a page's frame does
        <Toaster>
            <For each={notes()}>
                {(each) => (
                    <Show when={each.term} keyed>
                        {(defined) => (
                            <article>
                                <h2>{each.title}</h2>
                                <ObjectTermDefinition term={defined} />
                                <ObjectTermProperties term={defined} />
                            </article>
                        )}
                    </Show>
                )}
            </For>
        </Toaster>
    );
}
