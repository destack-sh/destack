import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { createSignal, For, Show } from "@destack/view";
import { DataList, DataListItem, DataListLabel, DataListValue } from "../data-list/index.ts";
import { Peek, PeekBody, PeekContent, PeekHeader, PeekPanel, PeekTitle } from "./peek.tsx";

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
