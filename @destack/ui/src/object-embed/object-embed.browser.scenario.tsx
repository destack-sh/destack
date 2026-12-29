import { defineScenario } from "@destack/scenario";
import { For, type JSX, PreviewCaptureContext, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { check, memo, sticker } from "../test/memo.ts";
import { term } from "../test/term.ts";
import { note, WIKI_CALLS, wiki } from "../test/wiki.ts";
import { ObjectEmbed } from "./object-embed.tsx";

/** A wiki whose notes have memos, stickers and checks. */
const notebook = defineView({
    name: "notebook",
    title: wiki.title,
    objects: [memo, sticker, check, ...wiki.objects],
    component: async () => ({ default: () => null }),
});

/** Embed a note and what is under it, on the page and in the note's stored preview. */
export const objectEmbedCapture = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "capture",
    parameters: {},
    render: () => <Embeds />,
    when: [
        ...WIKI_CALLS,
        {
            call: "memo.create",
            as: "owner",
            input: { parent: "$incidents.reference", title: "Ask legal" },
        },
        {
            call: "sticker.create",
            as: "owner",
            input: { parent: "$incidents.reference", title: "Draft", color: "blue" },
        },
        {
            call: "check.create",
            as: "owner",
            input: { parent: "$incidents.reference", title: "Links", isFailed: true },
        },
    ],
    then: [
        {
            texts: { css: "[data-slot=page] [data-slot=object-chip-title]" },
            is: ["Incidents", "Deploys", "Incident", "Ask legal", "Draft", "Links"],
        },
        {
            texts: { css: "[data-slot=capture] [data-slot=object-chip-title]" },
            is: ["Incident"],
        },
        { count: { css: "[data-slot=capture] [data-slot=object-embed-icon]" }, is: 5 },
    ],
});

/** Render the objects on the page, then as the preview of the first note captures them. */
function Embeds(): JSX.Element {
    // read the notes by title, Incidents first
    const client = useClient({ note, term, memo, sticker, check });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" } }));
    const terms = useQuery(() => client.term.findMany({}));
    const memos = useQuery(() => client.memo.findMany({}));
    const stickers = useQuery(() => client.sticker.findMany({}));
    const checks = useQuery(() => client.check.findMany({}));
    const embedded = () => [
        ...notes().map((each) => note.reference(each.scope, each.id)),
        ...terms().map((each) => term.reference(each.scope, each.id)),
        ...memos().map((each) => memo.reference(each.scope, each.id)),
        ...stickers().map((each) => sticker.reference(each.scope, each.id)),
        ...checks().map((each) => check.reference(each.scope, each.id)),
    ];

    return (
        <>
            {/* The page */}
            <div data-slot="page">
                <For each={embedded()} keyed={(each) => each.id}>
                    {(each) => <ObjectEmbed reference={each()} />}
                </For>
            </div>

            {/* The preview */}
            <For each={notes().slice(0, 1)}>
                {(each) => (
                    <PreviewCaptureContext value={note.reference(each.scope, each.id)}>
                        <div data-slot="capture">
                            <For each={embedded()} keyed={({ id }) => id}>
                                {(reference) => <ObjectEmbed reference={reference()} />}
                            </For>
                        </div>
                    </PreviewCaptureContext>
                )}
            </For>
        </>
    );
}
