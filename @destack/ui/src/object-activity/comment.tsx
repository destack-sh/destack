import { t } from "@destack/locale";
import { comment, type CommentSelection, reaction, type TextSpan } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createDraft,
    createMemo,
    createSignal,
    For,
    type JSX,
    type LookupObject,
    Show,
    useClient,
    useLocale,
    useQuery,
} from "@destack/view";
import {
    Activity,
    ActivityCommentField,
    useCommentDraft,
    type ActivityCommentRow,
    ActivityThread,
} from "../activity/index.ts";
import type { OpenChange } from "../layer/index.ts";
import { ObjectMentionMenu } from "../object-mention/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import type { Anchor, Side } from "../position/index.ts";
import { inset } from "../position/inset.stylex.ts";
import { ObjectThreadProvider, useObjectThreads } from "./object-activity.tsx";

/** The tallest a thread grows before it scrolls, about eight short comments. */
const TALLEST = `calc(96 * ${space[1]})`;

/** The styles of comments beside what they are on. */
const styles = style.create({
    // fit one line of text
    field: {
        [inset.size]: space[2],
        borderRadius: radius[5],
    },
    // set the comments over the reply field, whose edge runs the whole width
    thread: {
        [inset.size]: 0,
        listStyleType: "none",
    },
    comments: {
        maxHeight: TALLEST,
        overflowY: "auto",
        paddingBlockStart: 0,
        paddingBlockEnd: 0,
        paddingInline: space[3],
    },
    answer: {
        paddingBlock: space[2],
        paddingInline: space[3],
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
});

/** A thread a person starts on a part of an object: what it comments on and its words. */
export interface ObjectCommentDraft {
    /** The text, objects or point the thread comments on. */
    readonly selection: CommentSelection;
    /** The words written so far, given back after a refusal. */
    readonly body: readonly TextSpan[];
}

/** Close a popover of comments, except by a press outside while its field has words. */
function dismissing(
    isBlank: () => boolean,
    onClose: () => void,
): (isOpen: boolean, change: OpenChange) => void {
    return (isOpen, change) => {
        // stay open with the words
        const isStray = change.reason === "outside-press" || change.reason === "focus-out";
        if (!isOpen && isStray && !isBlank()) {
            change.cancel();
        }
        // close it
        else if (!isOpen) {
            onClose();
        }
    };
}

/** Follow a value, staying at the last one while it is absent, as a popover fades with it. */
function useLatest<Value>(value: Accessor<Value | undefined>): Accessor<Value | undefined> {
    return createMemo((before: Value | undefined) => value() ?? before);
}

/** Render the field of a new thread beside what it comments on, while there is a draft. */
export function ObjectCommentPopover(properties: {
    /** The object the thread is on. */
    readonly object: LookupObject;
    /** What the field stands beside: the selection's mark or box. */
    readonly anchor: Anchor | undefined;
    /** The draft, absent while the person starts no thread. */
    readonly draft: ObjectCommentDraft | undefined;
    /** Drop the draft once sent or dismissed, or give it back after a refusal. */
    readonly onDraftChange: (draft: ObjectCommentDraft | undefined) => void;
    /** The side of the selection the field stands on, below it by default. */
    readonly side?: Side;
    /** Handle the thread being sent, before the draft goes. */
    readonly onSend?: () => void;
}): JSX.Element {
    // comment on the selection, giving the words back after a refusal
    const locale = useLocale();
    const threads = useObjectThreads(() => properties.object);
    const shown = useLatest(() => properties.draft);
    const [isBlank, setBlank] = createSignal(true, { ownedWrite: true });
    const send = async (body: readonly TextSpan[]) => {
        // send the words, then drop the draft
        const started = present(properties.draft, "a comment draft");
        const created = threads.start(body, started.selection);
        properties.onSend?.();
        properties.onDraftChange(undefined);

        // give them back after a refusal, unless the person writes the next one
        await created.then(undefined, () => {
            if (properties.draft === undefined) {
                properties.onDraftChange({ ...started, body });
            }
        });
    };

    return (
        <Popover
            open={properties.draft !== undefined}
            onOpenChange={dismissing(isBlank, () => properties.onDraftChange(undefined))}
        >
            <PopoverContent
                anchor={properties.anchor}
                side={properties.side ?? "bottom"}
                align="start"
                aria-label={locale().render(t.context("label")`Comment`)}
                xstyle={styles.field}
            >
                {/* A fresh field per draft */}
                <Show when={shown()} keyed>
                    {(started) => {
                        const draft = createDraft(started.body);

                        return (
                            <ActivityCommentField
                                label={locale().render(t.context("label")`Comment`)}
                                onComment={send}
                                draft={draft}
                                onBlankChange={setBlank}
                                autofocus
                            >
                                <ObjectMentionMenu
                                    object={properties.object.type}
                                    scope={properties.object.row.scope}
                                    id={properties.object.row.id}
                                />
                            </ActivityCommentField>
                        );
                    }}
                </Show>
            </PopoverContent>
        </Popover>
    );
}

/** Render one open thread beside what it comments on, with a field to reply. */
export function ObjectThreadPopover(properties: {
    /** The object the thread is on. */
    readonly object: LookupObject;
    /** The first comment, absent while no thread shows. */
    readonly thread: ActivityCommentRow | undefined;
    /** What it stands beside: the box of what it comments on. */
    readonly anchor: HTMLElement | undefined;
    /** Close the thread. */
    readonly onClose: () => void;
    /** Whether the reply is blank, as the person writes none. */
    readonly isBlank: boolean;
    /** Follow whether the reply is blank. */
    readonly onBlankChange: (isBlank: boolean) => void;
}): JSX.Element {
    const locale = useLocale();
    const shown = useLatest(() => properties.thread);

    return (
        <Popover
            open={properties.thread !== undefined}
            onOpenChange={dismissing(
                () => properties.isBlank,
                () => properties.onClose(),
            )}
        >
            <PopoverContent
                anchor={properties.anchor}
                side="right"
                align="start"
                aria-label={locale().render(t.context("label")`Thread`)}
                xstyle={styles.thread}
            >
                {/* A fresh reply per thread */}
                <For
                    each={[shown()].filter((thread) => thread !== undefined)}
                    keyed={({ id }) => id}
                >
                    {(thread) => (
                        <ObjectThread
                            object={properties.object}
                            thread={thread()}
                            isBlank={properties.isBlank}
                            onBlankChange={properties.onBlankChange}
                            autofocus
                        />
                    )}
                </For>
            </PopoverContent>
        </Popover>
    );
}

/** Render a thread's comments and its reply field. */
export function ObjectThread(properties: {
    /** The object the thread is on. */
    readonly object: LookupObject;
    /** The first comment. */
    readonly thread: ActivityCommentRow;
    /** Whether the reply is blank. */
    readonly isBlank: boolean;
    /** Follow whether the reply is blank. */
    readonly onBlankChange: (isBlank: boolean) => void;
    /** Whether the reply field takes the focus. */
    readonly autofocus?: boolean;
}): JSX.Element {
    // follow the thread's comments, quoting nothing beside what it is on
    const locale = useLocale();
    const client = useClient({ comment, reaction });
    const id = () => comment.identifier(properties.thread.id);
    const comments = useQuery(() =>
        client.comment.findMany({
            where: { OR: [{ id: id() }, { thread: { id: id() } }] },
            orderBy: { createdAt: "asc", id: "asc" },
            with: { reactions: { orderBy: { createdAt: "asc" } } },
        }),
    );
    const replies = () => comments().filter((row) => row.id !== id());

    // show that somebody resolved it only beside words, as it closes otherwise
    const first = () => {
        const current = comments().find((row) => row.id === id());

        return current === undefined || (current.resolvedAt !== null && properties.isBlank)
            ? properties.thread
            : current;
    };
    const threads = useObjectThreads(() => properties.object);
    const draft = useCommentDraft(() =>
        comment.reference(properties.thread.scope, properties.thread.id),
    );
    const [answer, setAnswer] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });

    return (
        <ObjectThreadProvider
            object={properties.object.type}
            row={properties.object.row}
            threads={threads}
        >
            {/* Comments, scrolling once they are many */}
            <Activity xstyle={styles.comments}>
                <ActivityThread
                    first={first()}
                    replies={replies()}
                    onReply={() => answer()?.querySelector<HTMLElement>("[role=textbox]")?.focus()}
                />
            </Activity>

            {/* Reply field */}
            <Show when={threads.isAnswerable()}>
                <div ref={setAnswer} {...style.attrs(styles.answer)}>
                    <ActivityCommentField
                        label={locale().render(t.context("label")`Reply`)}
                        draft={draft}
                        onComment={async (body) => await threads.reply(properties.thread, body)}
                        onBlankChange={properties.onBlankChange}
                        autofocus={properties.autofocus === true}
                    />
                </div>
            </Show>
        </ObjectThreadProvider>
    );
}
