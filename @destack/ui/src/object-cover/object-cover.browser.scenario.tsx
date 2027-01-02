import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { space } from "@destack/theme/tokens.stylex";
import { For, type JSX, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import {
    ObjectCardCover,
    ObjectCardHeader,
    ObjectCardLink,
    ObjectCardRecency,
    ObjectCardTitle,
} from "../object-card/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { session } from "../test/session.ts";
import { term } from "../test/term.ts";
import { note, WIKI_CALLS, wiki } from "../test/wiki.ts";

/** A text that fills a cover. */
const PRESS_KIT =
    "Logos, screenshots and the short text for journalists. Use the dark logo on photos. Every picture comes with a caption and the name of its author.";

/** The styles of the cards' grid. */
const styles = style.create({
    grid: {
        display: "grid",
        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
        alignItems: "start",
        gap: space[4],
        padding: space[6],
    },
});

/** Draw a note by its type, a term by its state and text, and a session by its day. */
export const objectCoverKinds = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "kinds",
    parameters: {},
    globals: { start: "2026-10-07T17:20:00+02:00" },
    render: () => <Covers />,
    when: [
        ...WIKI_CALLS,
        {
            call: "term.define",
            as: "owner",
            input: {
                parent: "$deploys.reference",
                title: "Press kit",
                definition: [{ text: PRESS_KIT }],
            },
        },
        {
            call: "session.create",
            as: "owner",
            input: {
                title: "Send the invitations",
                when: {
                    kind: "timed",
                    startsAt: Date.UTC(2026, 9, 7, 15),
                    endsAt: Date.UTC(2026, 9, 7, 16),
                    zone: "Europe/Zurich",
                },
            },
        },
        { wait: 100 },
    ],
    then: [
        { count: { css: "[data-slot=object-cover]" }, is: 10 },
        // a type's icon on two notes, a state's and a parent's on two terms, the calendar's on a session
        { count: { css: "[data-slot=object-cover] [data-slot=icon]" }, is: 14 },
        {
            texts: { css: "[data-slot=object-cover]" },
            is: [
                "",
                "",
                "AcceptedAnything that breaks the product for people, until it is fixed.Incidents",
                `Proposed${PRESS_KIT}Deploys`,
                "Wed, 7 Oct1718Send the invitations",
                "",
                "",
                "AcceptedAnything that breaks the product for people, until it is fixed.Incidents",
                `Proposed${PRESS_KIT}Deploys`,
                "Wed, 7 Oct1718Send the invitations",
            ],
        },
    ],
});

/** Render a card of each note, term and session, on the page and in a card. */
function Covers(): JSX.Element {
    // read the objects of each type
    const client = useClient({ note, term, session });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" } }));
    const terms = useQuery(() => client.term.findMany({ orderBy: { title: "asc" } }));
    const sessions = useQuery(() => client.session.findMany({}));
    const references = (): readonly ObjectReference[] => [
        ...notes().map((each) => note.reference(each.scope, each.id)),
        ...terms().map((each) => term.reference(each.scope, each.id)),
        ...sessions().map((each) => session.reference(each.scope, each.id)),
    ];

    return (
        <ObjectNavigationContext
            value={{
                link: () => undefined,
                open: () => undefined,
                enter: () => undefined,
                show: () => undefined,
            }}
        >
            <For each={["card", "plain"] as const}>
                {(variant) => (
                    <div {...style.attrs(styles.grid)}>
                        <For each={references()} keyed={(each) => each.id}>
                            {(each) => (
                                <ObjectCardLink reference={each()} variant={variant}>
                                    <ObjectCardCover />
                                    <ObjectCardHeader>
                                        <ObjectCardTitle>
                                            <ObjectCardRecency />
                                        </ObjectCardTitle>
                                    </ObjectCardHeader>
                                </ObjectCardLink>
                            )}
                        </For>
                    </div>
                )}
            </For>
        </ObjectNavigationContext>
    );
}
