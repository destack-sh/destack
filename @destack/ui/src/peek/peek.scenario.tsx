import * as style from "@destack/style";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { createSignal, For, Show } from "@destack/view";
import { DataList, DataListItem, DataListLabel, DataListValue } from "../data-list/index.ts";
import { Peek, PeekBody, PeekContent, PeekHeader, PeekPanel, PeekTitle } from "./peek.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The issues of a small tracker, each with its state and owner. */
const ISSUES = [
    { id: "a", title: "Fix the login redirect", state: "In progress", owner: "Ada" },
    { id: "b", title: "Draft the pricing page", state: "Todo", owner: "Grace" },
    { id: "c", title: "Move the billing tables", state: "Done", owner: "Linus" },
] as const;

/** The styles of the examples: a framed tracker with its rows. */
const styles = style.create({
    frame: {
        display: "flex",
        height: "20rem",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[4],
        overflow: "hidden",
    },
    list: {
        margin: 0,
        padding: space[2],
        listStyle: "none",
    },
    row: {
        display: "block",
        width: "100%",
        paddingBlock: space[2],
        paddingInline: space[3],
        borderStyle: "none",
        borderRadius: radius[2],
        backgroundColor: {
            default: "transparent",
            ":is(:hover, [aria-current=true])": color.muted,
        },
        color: "inherit",
        font: "inherit",
        textAlign: "start",
    },
});

/** A tracker's issues, one of them open in a peek beside the list. */
export const peekTracker = defineScenario({
    of: Peek,
    name: "tracker",
    description: t`A tracker's issues, the one a person picks shown beside them.`,
    layout: "padded",
    render: (properties) => {
        // peek at the issue a person picks, the first at first
        const [picked, setPicked] = createSignal<string | undefined>("a", { ownedWrite: true });
        const issue = () => ISSUES.find(({ id }) => id === picked());

        return (
            <div {...style.attrs(styles.frame)}>
                <Peek
                    {...properties}
                    open={issue() !== undefined}
                    onOpenChange={(isOpen) => !isOpen && setPicked(undefined)}
                >
                    {/* Issues */}
                    <PeekContent>
                        <ul {...style.attrs(styles.list)}>
                            <For each={ISSUES}>
                                {(each) => (
                                    <li>
                                        <button
                                            type="button"
                                            aria-current={each.id === picked() ? "true" : undefined}
                                            onClick={() => setPicked(each.id)}
                                            {...style.attrs(styles.row)}
                                        >
                                            {each.title}
                                        </button>
                                    </li>
                                )}
                            </For>
                        </ul>
                    </PeekContent>

                    {/* The picked issue */}
                    <PeekPanel>
                        <Show when={issue()}>
                            {(shown) => (
                                <>
                                    <PeekHeader>
                                        <PeekTitle>{shown().title}</PeekTitle>
                                    </PeekHeader>
                                    <PeekBody>
                                        <DataList>
                                            <DataListItem>
                                                <DataListLabel>State</DataListLabel>
                                                <DataListValue>{shown().state}</DataListValue>
                                            </DataListItem>
                                            <DataListItem>
                                                <DataListLabel>Owner</DataListLabel>
                                                <DataListValue>{shown().owner}</DataListValue>
                                            </DataListItem>
                                        </DataList>
                                    </PeekBody>
                                </>
                            )}
                        </Show>
                    </PeekPanel>
                </Peek>
            </div>
        );
    },
});

/** The panel of the open issue. */
const panel = { role: "complementary" } as const;

/** Follow the picked issue in the panel. */
export const peekFollowPick = defineScenario({
    of: Peek,
    interaction: viewInteraction,
    name: "followPick",
    description: t`Show the next issue a person picks in the same panel.`,
    from: peekTracker,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Draft the pricing page" },
            then: [
                { count: panel, is: 1 },
                { count: { role: "heading", name: "Draft the pricing page" }, is: 1 },
                { count: { text: "Grace" }, is: 1 },
            ],
        },
    ],
});

/** Close the panel with its button, the list taking the room back. */
export const peekCloseWithButton = defineScenario({
    of: Peek,
    interaction: viewInteraction,
    name: "closeWithButton",
    description: t`Close the panel with its button, the list filling the frame again.`,
    from: peekTracker,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Close" },
            then: [
                { count: panel, is: 0 },
                { count: { role: "separator" }, is: 0 },
            ],
        },
    ],
});

/** Close the panel with Escape from inside it. */
export const peekCloseWithEscape = defineScenario({
    of: Peek,
    interaction: viewInteraction,
    name: "closeWithEscape",
    description: t`Close the panel with Escape from inside it.`,
    from: peekTracker,
    parameters: {},
    when: [
        { focus: { role: "button", name: "Close" } },
        { press: "Escape", then: [{ count: panel, is: 0 }] },
    ],
});

/** Resize the panel with the keys on its splitter. */
export const peekResize = defineScenario({
    of: Peek,
    interaction: viewInteraction,
    name: "resize",
    description: t`Widen the panel to its limit with Home on its splitter.`,
    from: peekTracker,
    parameters: {},
    when: [
        { focus: { role: "separator", name: "Resize the peek" } },
        {
            press: "Home",
        },
    ],
});
