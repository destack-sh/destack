import * as style from "@destack/style";
import { color, space, stroke } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { defineScenario } from "@destack/scenario";
import { createSignal, useEnvironment } from "@destack/view";
import { Button } from "../button/index.ts";
import { LoadMore } from "../load-more/index.ts";
import { Spinner } from "../spinner/index.ts";
import { Stack } from "../stack/index.ts";
import { VirtualListLoader } from "../virtual-list/index.ts";
import { Feed, FeedItems } from "./feed.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The entries a page has. */
const PAGE = 30;

/** An entry of the examples' feeds. */
interface Entry {
    /** The entry's number, later ones higher. */
    readonly id: number;
    /** The entry's text. */
    readonly text: string;
}

/** The styles of the examples' feeds. */
const styles = style.create({
    feed: {
        blockSize: "20rem",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
    },
    entry: {
        paddingInline: space[3],
        paddingBlock: space[3],
        borderBlockEndWidth: stroke.border,
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
    muted: {
        color: color.mutedForeground,
    },
});

/** Write an entry of a space's activity. */
function edit(id: number): string {
    return `Ada edited note ${String(id)}`;
}

/** Write a message of a conversation. */
function message(id: number): string {
    return `Message ${String(id)}`;
}

/** Write a page of entries from a number on. */
function entries(from: number, write: (id: number) => string): readonly Entry[] {
    return Array.from({ length: PAGE }, (_, index) => ({
        id: from + index,
        text: write(from + index),
    }));
}

/** A space's activity that loads later entries as its end scrolls near. */
export const feedActivity = defineScenario({
    of: Feed,
    layout: "padded",
    name: "activity",
    render: (properties) => {
        // add a page a moment after each request
        const { clock } = useEnvironment();
        const [each, setEach] = createSignal(entries(1, edit));
        const [isFetching, setFetching] = createSignal(false);
        const fetchNext = () => {
            setFetching(true);
            clock.setTimeout(() => {
                setEach((current) => [...current, ...entries(current.length + 1, edit)]);
                setFetching(false);
            }, 600);
        };
        const query = { hasNext: () => true, isFetching, fetchNext };

        return (
            <Feed query={query} aria-label={properties["aria-label"]} xstyle={styles.feed}>
                {/* Entries */}
                <FeedItems
                    each={each()}
                    label={(entry) => entry.text}
                    itemKey={(entry) => entry.id}
                    estimateSize={() => 49}
                >
                    {(entry) => <div {...style.attrs(text.sm, styles.entry)}>{entry.text}</div>}
                </FeedItems>

                {/* Later entries */}
                <VirtualListLoader>
                    <LoadMore query={query}>
                        <Spinner />
                    </LoadMore>
                </VirtualListLoader>
            </Feed>
        );
    },
    when: [
        {
            set: {
                "aria-label": "Activity",
            },
        },
    ],
});

/** A conversation that starts at its newest message and loads older ones above. */
export const feedConversation = defineScenario({
    of: Feed,
    layout: "padded",
    name: "conversation",
    render: () => {
        // start with the newest page, numbered so that older messages come lower
        const { clock } = useEnvironment();
        const [each, setEach] = createSignal(entries(1000, message));
        const [isFetching, setFetching] = createSignal(false);
        const fetchNext = () => {
            setFetching(true);
            clock.setTimeout(() => {
                setEach((current) => [
                    ...entries((current[0]?.id ?? PAGE) - PAGE, message),
                    ...current,
                ]);
                setFetching(false);
            }, 600);
        };
        const query = { hasNext: () => true, isFetching, fetchNext };
        const send = () =>
            setEach((current) => {
                const id = (current.at(-1)?.id ?? 0) + 1;

                return [...current, { id, text: message(id) }];
            });

        return (
            <Stack space="2">
                <Feed
                    anchorTo="end"
                    followOnAppend
                    query={query}
                    aria-label="Conversation"
                    xstyle={styles.feed}
                >
                    {/* Older messages */}
                    <VirtualListLoader>
                        <LoadMore query={query}>
                            <Spinner />
                        </LoadMore>
                    </VirtualListLoader>

                    {/* Messages */}
                    <FeedItems
                        each={each()}
                        label={(entry) => entry.text}
                        itemKey={(entry) => entry.id}
                        estimateSize={() => 49}
                    >
                        {(entry) => <div {...style.attrs(text.sm, styles.entry)}>{entry.text}</div>}
                    </FeedItems>
                </Feed>
                <Button onClick={send}>Send a message</Button>
            </Stack>
        );
    },
});

/** The conversation. */
const feed = { css: "[data-slot=feed]" };

/** Read a conversation from its end, load older messages above and follow a new one. */
export const feedReadConversation = defineScenario({
    of: Feed,
    interaction: viewInteraction,
    name: "readConversation",
    from: feedConversation,
    parameters: {},
    when: [
        { wait: 50 },
        { pointerMove: feed },
        {
            wheel: { deltaY: -3000 },
        },
        {
            wait: 700,
        },
        {
            click: { role: "button", name: "Send a message" },
        },
        { pointerMove: feed },
        {
            wheel: { deltaY: 9000 },
        },
        {
            click: { role: "button", name: "Send a message" },
        },
    ],
});
