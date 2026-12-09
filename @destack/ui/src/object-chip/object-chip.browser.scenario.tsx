import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { note, WIKI_CALLS, wiki } from "../../tests/fixture/wiki.ts";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "./object-chip.tsx";

/** Two notes mentioned in a sentence, one tinted by its color, one plain. */
export const objectChipNotes = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "notes",
    description: t`Two notes mentioned in a sentence, tinted and plain.`,
    parameters: {},
    render: () => <Mentions />,
    when: WIKI_CALLS,
    then: [
        { count: { role: "link", name: "Incidents" }, is: 1 },
        { count: { role: "link", name: "Deploys" }, is: 1 },
    ],
});

/** Show a note's preview while a person points at its chip. */
export const objectChipPreview = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "preview",
    description: t`A note's preview beside its chip, with its term's definition.`,
    from: objectChipNotes,
    parameters: {},
    when: [{ pointerMove: { role: "link", name: "Incidents" } }],
    then: [
        {
            count: { text: "Anything that breaks the product for people, until it is fixed." },
            is: 1,
        },
    ],
});

/** Render the space's notes in a sentence, tinted first, then plain. */
function Mentions(): JSX.Element {
    // read the notes by title
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" } }));

    return (
        <p>
            Read{" "}
            <For each={notes()}>
                {(each, index) => (
                    <ObjectChip reference={note.reference(each.scope, each.id)}>
                        <ObjectChipTrigger variant={index() === 0 ? "tint" : "plain"}>
                            <ObjectChipIcon />
                            <ObjectChipTitle />
                        </ObjectChipTrigger>
                        <ObjectChipPreview />
                    </ObjectChip>
                )}
            </For>{" "}
            before Friday.
        </p>
    );
}
