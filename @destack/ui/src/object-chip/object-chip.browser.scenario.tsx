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

/** The chips of the long page: enough to show the cost of each chip's preview. */
const MANY_CHIPS = 200;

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
        { count: { text: "Incidents" }, is: 1 },
        { count: { text: "Deploys" }, is: 1 },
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
    when: [{ pointerMove: { text: "Incidents" } }, { wait: 900 }],
    then: [
        {
            count: { text: "Anything that breaks the product for people, until it is fixed." },
            is: 1,
        },
    ],
});

/** A long page of chips, each with its preview, anchoring none of them while all stay closed. */
export const objectChipMany = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "many",
    description: t`Two hundred note chips on one page, none anchored while closed.`,
    parameters: {},
    render: () => <ManyMentions />,
    when: WIKI_CALLS,
    then: [
        { count: { css: "[data-slot=object-chip-title]" }, is: MANY_CHIPS },
        { count: { css: "[data-anchor-name]" }, is: 0 },
    ],
});

/** Render the space's two notes in turns as many chips. */
function ManyMentions(): JSX.Element {
    // read the notes by title
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" } }));
    const chips = () => Array.from({ length: MANY_CHIPS / 2 }, () => notes()).flat();

    return (
        <p>
            <For each={chips()}>
                {(each) => (
                    <ObjectChip reference={note.reference(each.scope, each.id)}>
                        <ObjectChipTrigger>
                            <ObjectChipTitle />
                        </ObjectChipTrigger>
                        <ObjectChipPreview />
                    </ObjectChip>
                )}
            </For>
        </p>
    );
}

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
