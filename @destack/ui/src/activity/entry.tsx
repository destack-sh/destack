import { t } from "@destack/locale";
import {
    comment,
    type CommentPlace,
    type CommentSelection,
    defineAction,
    type Field,
    type FindResult,
    LocalTextBuffer,
    type ObjectType,
    PointSelection,
    type revision,
    type TextRope,
    TextSpan,
    TextState,
} from "@destack/object";
import { TaskGroup } from "@destack/environment";
import { JsonValue, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    type DraftState,
    For,
    type JSX,
    onCleanup,
    Show,
    useAction,
    useContext,
    useDraft,
    useEnvironment,
    useObject,
    useSelection,
    useView,
    useLocale,
} from "@destack/view";
import { createAutofocus } from "@destack/view/primitives/focus";
import {
    Composer,
    ComposerAddon,
    ComposerFrame,
    ComposerSubmit,
    ComposerText,
} from "../composer/index.ts";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { color, radius, size, space, stroke } from "@destack/theme/tokens.stylex";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import {
    ObjectChip,
    ObjectChipAvatar,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";
import { Icon } from "../icon/index.ts";
import { DisclosureCaret, indicator } from "../disclosure/index.ts";
import { Excerpt } from "../excerpt/index.ts";
import { ObjectItemMedia } from "../object-item/index.ts";
import { ObjectReactionButton, ObjectReactions, type ReactionRow } from "../reaction/index.ts";
import { TextEditorGlyphMenu } from "../text-editor/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { followElement } from "../scroll-area/index.ts";
import { Text } from "../text/index.ts";
import {
    ActivityActions,
    ActivityActor,
    ActivityBadge,
    ActivityBody,
    ActivityChange,
    ActivityCard,
    ActivityFieldList,
    ActivityItem,
    ActivityLine,
    ActivityMore,
    ActivityQuote,
    ActivityText,
    ActivityTime,
    ActivityVerb,
    ActivityWords,
} from "./activity.tsx";

/** The rich text a comment's body holds, as the comment type declares it. */
const COMMENT_TEXT = present(comment.fields["body"]?.textSchema, "the comment body's text");

/** The hue of comment threads in text highlights and card rings. */
export const THREAD_HUE: Hue = "yellow";

/** The styles of threads. */
const styles = style.create({
    // center the line on its avatar, folded or not
    resolved: {
        minHeight: size[2],
    },
    // cut the words of a resolved thread to the line's room
    excerpt: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
        maxWidth: "100%",
    },
    words: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    // set the replies and the reply field in beside a line
    replies: {
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        marginBlockStart: space[1],
        paddingInlineStart: space[3],
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
    },
    reply: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        gap: space[1],
    },
    // set the reply field beside the person's avatar
    answer: {
        display: "flex",
        alignItems: "start",
        gap: space[2],
    },
    // center on the first line of the field
    writer: {
        display: "flex",
        alignItems: "center",
        height: size[1],
    },
    // give the reply field the room beside the avatar
    field: {
        flexGrow: 1,
        minWidth: 0,
    },
    // set a quoted object on a line of its own
    object: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        maxWidth: "100%",
        color: "inherit",
        textAlign: "start",
    },
    // ring the thread the person points at in the hue of its text, its avatar inside
    focused: (mark: string) => ({
        "::after": {
            content: "''",
            position: "absolute",
            insetBlock: 0,
            insetInline: `calc(-1 * ${space[2]})`,
            borderRadius: radius[3],
            borderWidth: stroke.ring,
            borderStyle: "solid",
            borderColor: mark,
            pointerEvents: "none",
        },
    }),
});

/** The fields of a comment the activity draws. */
export interface ActivityCommentRow {
    /** The comment's id. */
    readonly id: string;
    /** The scope it lives in. */
    readonly scope: string;
    /** The person who wrote it. */
    readonly author: ObjectReference;
    /** When it was written, in milliseconds since the epoch. */
    readonly createdAt: number;
    /** Its words. */
    readonly body: readonly TextSpan[];
    /** The text, objects or point it comments on, null for a comment on the whole object. */
    readonly selection: CommentSelection | null;
    /** Where its thread's card stands on the object, null while folded. */
    readonly place: CommentPlace | null;
    /** The thread's first comment, null for a first comment itself. */
    readonly thread: ObjectReference | null;
    /** When its thread was resolved, null while open. */
    readonly resolvedAt: number | null;
    /** Who resolved its thread, null while open. */
    readonly resolvedBy: ObjectReference | null;
    /** The reactions to it, oldest first. */
    readonly reactions: readonly ReactionRow[];
}

/** Bring the point a thread comments on into view. */
export const showPoint = defineAction({
    name: "comment.point",
    title: t.context("action")`Show spot`,
    icon: "map-pin",
    input: { point: PointSelection },
});

/** What a thread comments on, as it stands now: a passage with its objects, or a point. */
export type ActivityThreadQuote =
    | {
          /** The quote's kind. */
          readonly kind: "passage";
          /** The selected words, empty for objects alone. */
          readonly words: string;
          /** The selected objects. */
          readonly objects: readonly ObjectReference[];
      }
    | PointSelection;

/** The threads of an activity and the verbs that answer and close them. */
export interface ActivityThreads {
    /** Read what a selection has now, absent while unknown. */
    readonly quote: (selection: CommentSelection) => ActivityThreadQuote | undefined;
    /** Report whether the threads take replies and resolutions now. */
    readonly isAnswerable: () => boolean;
    /** Report whether the person points at a comment, such as with the caret in its text. */
    readonly isFocused: (comment: ActivityCommentRow) => boolean;
    /** Reply in a thread, failing on a refusal. */
    readonly reply: (first: ActivityCommentRow, body: readonly TextSpan[]) => Promise<void>;
    /** Resolve an open thread. */
    readonly resolve: (first: ActivityCommentRow) => void;
    /** Reopen a resolved thread. */
    readonly reopen: (first: ActivityCommentRow) => void;
}

/** The threads of the activity around, null where nothing answers them. */
export const ActivityThreadsContext = createContext<ActivityThreads | null>(null);

/** The line a text starts with where nothing says another. */
const PARAGRAPH = { type: "paragraph", value: null, depth: 0 };

/** The words of a comment that a person writes. */
const CommentBody = schema.array(TextSpan).readonly();

/** Follow the person's unsent comment on an object, on all their devices. */
export function useCommentDraft(
    object: Accessor<ObjectReference>,
): DraftState<readonly TextSpan[]> {
    return useDraft(() => ({ object: object(), field: "comment" }), CommentBody);
}

/** The words of a comment form. */
interface ActivityDraft {
    /** The text the person writes. */
    readonly text: LocalTextBuffer;
    /** Whether there is nothing to send. */
    readonly isBlank: Accessor<boolean>;
}

/** The comment form's draft, null outside one. */
const ActivityDraftContext = createContext<ActivityDraft | null>(null);

/** Render the @ menu of the comment fields around. */
export const ActivityMentionMenuContext = createContext<() => JSX.Element>(() => undefined);

/** A session of changes to an object, as its query finds it. */
export type ActivitySessionRow = FindResult<typeof revision, typeof revision>;

/** A thread of comments: its first comment and the replies after it, oldest first. */
export interface ActivityThreadRow {
    /** The first comment. */
    readonly first: ActivityCommentRow;
    /** The replies. */
    readonly replies: readonly ActivityCommentRow[];
}

/** An entry of a timeline: its kind, its key among the entries and when it happened. */
export interface ActivityEntry {
    /** What it is, such as a thread of comments. */
    readonly kind: string;
    /** The entry's key among the timeline's entries. */
    readonly key: string;
    /** When it happened, in milliseconds since the epoch. */
    readonly time: number;
}

/** The verbs of timeline entries. */
export const ActivityEntry = {
    /** Sort entries by time, oldest first, a thread after what changed at its time. */
    order<Entry extends ActivityEntry>(entries: readonly Entry[]): Entry[] {
        return entries.toSorted(
            (left, right) =>
                left.time - right.time ||
                Number(left.kind === "thread") - Number(right.kind === "thread"),
        );
    },
};

/** Render an object a thread comments on, selected where it stands once pressed. */
function ActivityQuoteObject(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    // mark an object without a row or in the trash as deleted
    const locale = useLocale();
    const { clock } = useEnvironment();
    const selection = useSelection();
    const found = useObject(() => properties.reference);
    const isDeleted = () => {
        const object = found();

        return (
            object === undefined ||
            object.type.lifecycle.phase(object.row, clock.now()) === "trashed"
        );
    };

    return (
        <AsyncBoundary fallback={null}>
            <Show
                when={!isDeleted()}
                fallback={
                    <span data-slot="activity-quote-object" {...style.attrs(styles.object)}>
                        <Icon icon="trash-2" />
                        {locale().render(t.context("label")`Deleted`)}
                    </span>
                }
            >
                <ObjectChip reference={properties.reference}>
                    <button
                        type="button"
                        data-slot="activity-quote-object"
                        onClick={() => selection.select([properties.reference])}
                        {...style.attrs(styles.object, state.focus)}
                    >
                        <ObjectItemMedia reference={properties.reference} />
                        <ObjectChipTitle />
                    </button>
                </ObjectChip>
            </Show>
        </AsyncBoundary>
    );
}

/** Render what a thread comments on: the words and objects of a passage, or a point. */
function ActivityQuoteContent(properties: {
    /** What the thread comments on. */
    readonly quote: ActivityThreadQuote;
}): JSX.Element {
    // read the quote by its kind
    const passage = () => (properties.quote.kind === "passage" ? properties.quote : undefined);
    const point = () => (properties.quote.kind === "point" ? properties.quote : undefined);

    return (
        <>
            {/* Words, then objects */}
            {passage()?.words}
            <For each={passage()?.objects ?? []} keyed={(object) => ObjectReference.key(object)}>
                {(object) => <ActivityQuoteObject reference={object()} />}
            </For>

            {/* Point */}
            <Show when={point()}>{(selected) => <ActivityQuotePoint point={selected()} />}</Show>
        </>
    );
}

/** Render the point a thread comments on, brought into view once pressed. */
function ActivityQuotePoint(properties: {
    /** The point. */
    readonly point: PointSelection;
}): JSX.Element {
    // bring it into view where a canvas shows it
    const locale = useLocale();
    const showing = useAction(() => ({
        action: showPoint,
        given: { point: properties.point },
        isFollowed: false,
    }));

    return (
        <button
            type="button"
            data-slot="activity-quote-point"
            disabled={!showing.isEnabled()}
            onClick={() => showing.start()}
            {...style.attrs(styles.object, state.focus)}
        >
            <Icon icon="map-pin" />
            {locale().render(t.context("label")`On the canvas`)}
        </button>
    );
}

/** Render entries of an object's activity as one timeline. */
export function ActivityTimeline(properties: {
    /** The entries, oldest first. */
    readonly children: JSX.Element;
}): JSX.Element {
    return <>{properties.children}</>;
}

/** Render a thread: its card of comments, folded into one line once resolved. */
export function ActivityThread(properties: {
    /** The first comment. */
    readonly first: ActivityCommentRow;
    /** The replies, oldest first. */
    readonly replies: readonly ActivityCommentRow[];
    /** Reply in a field elsewhere, in the thread's own one while absent. */
    readonly onReply?: () => void;
}): JSX.Element {
    // read who resolved the thread and when, absent while open
    const locale = useLocale();
    const threads = useContext(ActivityThreadsContext);
    const resolution = () => {
        const { resolvedAt, resolvedBy } = properties.first;

        return resolvedAt === null || resolvedBy === null ? undefined : { resolvedAt, resolvedBy };
    };
    const [isOpen, setOpen] = createSignal(false);

    return (
        <Show when={resolution()} fallback={<ActivityThreadCard {...properties} />}>
            {(resolved) => (
                <ActivityItem>
                    <ActivityBadge>
                        <ObjectAvatar reference={resolved().resolvedBy} size="xs" />
                    </ActivityBadge>
                    <ActivityBody>
                        <ActivityLine>
                            <ActivityWords xstyle={styles.resolved}>
                                <ActivityActor>
                                    <ObjectChip reference={resolved().resolvedBy}>
                                        <ObjectChipTrigger variant="plain">
                                            <ObjectChipTitle />
                                        </ObjectChipTrigger>
                                        <ObjectChipPreview />
                                    </ObjectChip>
                                </ActivityActor>
                                <ActivityVerb>
                                    {locale().render(t.context("label")`resolved`)}
                                </ActivityVerb>

                                {/* Start of the first comment, which unfolds the thread */}
                                <ActivityMore
                                    aria-expanded={isOpen() ? "true" : "false"}
                                    onClick={() => void setOpen((current) => !current)}
                                    xstyle={styles.excerpt}
                                >
                                    <span {...style.attrs(styles.words)}>
                                        <Excerpt
                                            spans={TextSpan.start(properties.first.body) ?? []}
                                        />
                                    </span>
                                    <span
                                        aria-hidden="true"
                                        {...style.attrs(indicator.base, isOpen() && indicator.open)}
                                    >
                                        <DisclosureCaret />
                                    </span>
                                </ActivityMore>

                                {/* Reopen, while the object takes comments */}
                                <Show when={threads?.isAnswerable() === true ? threads : undefined}>
                                    {(verbs) => (
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            isIconOnly
                                            aria-label={locale().render(
                                                t.context("action")`Reopen`,
                                            )}
                                            onClick={() => verbs().reopen(properties.first)}
                                        >
                                            <Icon icon="rotate-ccw" />
                                        </Button>
                                    )}
                                </Show>
                            </ActivityWords>
                            <ActivityTime>
                                <RelativeTime value={resolved().resolvedAt} />
                            </ActivityTime>
                        </ActivityLine>

                        {/* Whole thread, to read */}
                        <Show when={isOpen()}>
                            <ActivityCommentQuote row={properties.first} />
                            <div {...style.attrs(styles.replies)}>
                                <For
                                    each={[properties.first, ...properties.replies]}
                                    keyed={(row) => row.id}
                                >
                                    {(row) => <ActivityReply row={row()} isAnswerable={false} />}
                                </For>
                            </div>
                        </Show>
                    </ActivityBody>
                </ActivityItem>
            )}
        </Show>
    );
}

/** Quote what a comment is on, where the activity reads it. */
function ActivityCommentQuote(properties: {
    /** The comment. */
    readonly row: ActivityCommentRow;
}): JSX.Element {
    const threads = useContext(ActivityThreadsContext);
    const quote = () => {
        const { selection } = properties.row;

        return threads === null || selection === null ? undefined : threads.quote(selection);
    };

    return (
        <Show when={quote()}>
            {(quoted) => (
                <ActivityQuote>
                    <ActivityQuoteContent quote={quoted()} />
                </ActivityQuote>
            )}
        </Show>
    );
}

/** Render a thread's card with its replies and a reply field. */
export function ActivityThreadCard(properties: {
    /** The first comment. */
    readonly first: ActivityCommentRow;
    /** The replies, oldest first. */
    readonly replies: readonly ActivityCommentRow[];
    /** Go to the reply field below the thread, opened in the card by default. */
    readonly onReply?: () => void;
}): JSX.Element {
    // open the reply field on demand
    const locale = useLocale();
    const threads = useContext(ActivityThreadsContext);
    const [isReplying, setReplying] = createSignal(false);

    // show the thread under the pointer
    const isFocused = () =>
        [properties.first, ...properties.replies].some((row) => threads?.isFocused(row) === true);
    const [card, setCard] = createSignal<HTMLDivElement>();
    createEffect(
        () => (isFocused() ? card() : undefined),
        (element) => (element === undefined ? undefined : followElement(element)),
    );

    return (
        <ActivityItem xstyle={isFocused() ? styles.focused(swatches[THREAD_HUE].mark) : undefined}>
            <ActivityBadge>
                <ObjectAvatar reference={properties.first.author} size="xs" />
            </ActivityBadge>
            <ActivityBody>
                <ActivityCard
                    variant="plain"
                    ref={setCard}
                    data-focused={isFocused() ? "" : undefined}
                >
                    {/* First comment */}
                    <ActivityLine>
                        <ActivityWords>
                            <ActivityActor>
                                <ObjectChip reference={properties.first.author}>
                                    <ObjectChipTrigger variant="plain">
                                        <ObjectChipTitle />
                                    </ObjectChipTrigger>
                                    <ObjectChipPreview />
                                </ObjectChip>
                            </ActivityActor>
                        </ActivityWords>
                        <ActivityTime>
                            <RelativeTime value={properties.first.createdAt} />
                        </ActivityTime>
                    </ActivityLine>
                    <ActivityCommentQuote row={properties.first} />
                    <ActivityCommentBody body={properties.first.body} />
                    <ObjectReactions
                        reference={referenceOf(properties.first)}
                        reactions={properties.first.reactions}
                    />

                    {/* Buttons */}
                    <Show when={threads?.isAnswerable() === true ? threads : undefined}>
                        {(verbs) => (
                            <ActivityActions>
                                {/* React, then reply */}
                                <ObjectReactionButton
                                    reference={referenceOf(properties.first)}
                                    reactions={properties.first.reactions}
                                    isFirst
                                />
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    isIconOnly
                                    aria-label={locale().render(t.context("action")`Reply`)}
                                    onClick={() => {
                                        if (properties.onReply === undefined) {
                                            setReplying(true);
                                        } else {
                                            properties.onReply();
                                        }
                                    }}
                                >
                                    <Icon icon="reply" />
                                </Button>

                                {/* Resolve */}
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    isIconOnly
                                    aria-label={locale().render(t.context("action")`Resolve`)}
                                    onClick={() => verbs().resolve(properties.first)}
                                >
                                    <Icon icon="check" />
                                </Button>
                            </ActivityActions>
                        )}
                    </Show>

                    {/* Replies and the reply field */}
                    <ActivityCommentList
                        comments={properties.replies}
                        isCommentable={threads?.isAnswerable() === true}
                        isCommenting={isReplying()}
                        label={locale().render(t.context("label")`Reply`)}
                        object={referenceOf(properties.first)}
                        onComment={async (body) =>
                            await present(threads, "a thread's verbs").reply(properties.first, body)
                        }
                        onClose={() => void setReplying(false)}
                    />
                </ActivityCard>
            </ActivityBody>
        </ActivityItem>
    );
}

/** Render comments beside a line, oldest first, and a field to add one while it is open. */
export function ActivityCommentList(properties: {
    /** The comments, oldest first. */
    readonly comments: readonly ActivityCommentRow[];
    /** Whether the person may comment on what they are on now. */
    readonly isCommentable: boolean;
    /** Whether the field is open. */
    readonly isCommenting: boolean;
    /** The label of the field. */
    readonly label: string;
    /** The object the field comments on, a comment for a reply. */
    readonly object: ObjectReference;
    /** Send the field's words, failing on a refusal. */
    readonly onComment: (body: readonly TextSpan[]) => Promise<void>;
    /** Close the field once sent or on Escape. */
    readonly onClose: () => void;
}): JSX.Element {
    // go to the field once it opens, away from the button pressed
    const [field, setField] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    createAutofocus(() => field()?.querySelector<HTMLElement>("[role=textbox]"));
    const isOpen = () => properties.isCommentable && properties.isCommenting;

    return (
        <Show when={properties.comments.length > 0 || isOpen()}>
            <div data-slot="activity-comment-list" {...style.attrs(styles.replies)}>
                {/* Comments */}
                <For each={properties.comments} keyed={(row) => row.id}>
                    {(row) => <ActivityReply row={row()} isAnswerable={properties.isCommentable} />}
                </For>

                {/* Field */}
                <Show when={isOpen()}>
                    <div
                        ref={(created: HTMLElement) => void setField(created)}
                        {...style.attrs(styles.reply)}
                        onKeyDown={(event) => {
                            // close it on Escape
                            if (event.key === "Escape") {
                                properties.onClose();
                            }
                        }}
                    >
                        <ActivityDraftField
                            label={properties.label}
                            object={properties.object}
                            onComment={async (body) => {
                                await properties.onComment(body);
                                properties.onClose();
                            }}
                        />
                    </div>
                </Show>
            </div>
        </Show>
    );
}

/** Render one comment of a list: who wrote it, its words and its reactions. */
function ActivityReply(properties: {
    /** The comment. */
    readonly row: ActivityCommentRow;
    /** Whether the person may react to it. */
    readonly isAnswerable: boolean;
}): JSX.Element {
    return (
        <div {...style.attrs(styles.reply)}>
            <ActivityLine>
                <ActivityWords>
                    <ActivityActor>
                        <ObjectChip reference={properties.row.author}>
                            <ObjectChipTrigger variant="plain">
                                <ObjectChipAvatar />
                                <ObjectChipTitle />
                            </ObjectChipTrigger>
                            <ObjectChipPreview />
                        </ObjectChip>
                    </ActivityActor>
                </ActivityWords>
                <ActivityTime>
                    <RelativeTime value={properties.row.createdAt} />
                </ActivityTime>
            </ActivityLine>
            <ActivityCommentBody body={properties.row.body} />
            <ObjectReactions
                reference={referenceOf(properties.row)}
                reactions={properties.row.reactions}
            />
            <Show when={properties.isAnswerable}>
                <ActivityActions>
                    <ObjectReactionButton
                        reference={referenceOf(properties.row)}
                        reactions={properties.row.reactions}
                        isFirst
                    />
                </ActivityActions>
            </Show>
        </div>
    );
}

/** Refer to a comment. */
function referenceOf(row: ActivityCommentRow): ObjectReference {
    return comment.reference(row.scope, row.id);
}

/** Render a comment's words as rich text, each line by its block and each word in its marks. */
export function ActivityCommentBody(properties: {
    /** The comment's words. */
    readonly body: readonly TextSpan[];
}): JSX.Element {
    return (
        <ActivityText>
            <Text blocks={COMMENT_TEXT.nest(properties.body)} size="sm" />
        </ActivityText>
    );
}

/** Render a session of changes: its caller and time, then each field it changed. */
export function ActivitySession(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The session. */
    readonly session: ActivitySessionRow;
    /** The fields of the type's properties, as queries name them. */
    readonly properties: Readonly<Record<string, Field>>;
}): JSX.Element {
    // write the session's lines, reused while they are equal
    const lines = createMemo(
        () => properties.object.lines(properties.session, properties.properties),
        { equals: (one, other) => JsonValue.equals(one, other) },
    );

    return (
        <ActivityItem condensed>
            {/* Caller */}
            <ActivityBadge>
                <ObjectAvatar reference={properties.session.caller} size="xs" />
            </ActivityBadge>

            {/* Caller, what else than fields it changed, and time */}
            <ActivityBody>
                <ActivityLine>
                    <ActivityWords>
                        <ActivityActor>
                            <ObjectChip reference={properties.session.caller}>
                                <ObjectChipTrigger variant="plain">
                                    <ObjectChipTitle />
                                </ObjectChipTrigger>
                                <ObjectChipPreview />
                            </ObjectChip>
                        </ActivityActor>
                        <For each={lines().filter((line) => !("field" in line))} keyed={false}>
                            {(line) => <ActivityChange line={line()} />}
                        </For>
                    </ActivityWords>
                    <ActivityTime>
                        <RelativeTime value={properties.session.endedAt} />
                    </ActivityTime>
                </ActivityLine>

                {/* Changed fields */}
                <ActivityFieldList
                    object={properties.object}
                    lines={lines()}
                    properties={properties.properties}
                />
            </ActivityBody>
        </ActivityItem>
    );
}

/** Render a form that takes a comment's words, around its frame. */
export function ActivityCommentForm(properties: {
    /** Send the comment's words, failing on a refusal. */
    readonly onComment: (body: readonly TextSpan[]) => Promise<void>;
    /** The words not sent yet. */
    readonly draft: DraftState<readonly TextSpan[]>;
    /** Follow whether there is nothing to send. */
    readonly onBlankChange?: ((isBlank: boolean) => void) | undefined;
    /** The frame with its field and buttons. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read the words
    const text = new LocalTextBuffer(COMMENT_TEXT);
    const read = (rope: TextRope = text.read()): readonly TextSpan[] | undefined => {
        // skip a blank text
        const words = rope.read();
        if (words.text().trim() === "") {
            return undefined;
        }

        // drop a plain first paragraph, which an insertion writes and typing does not
        const [first, ...rest] = words.spans(COMMENT_TEXT);
        const isPlain =
            first !== undefined && "node" in first && JsonValue.equals(first.node, PARAGRAPH);

        return first === undefined || isPlain ? rest : [first, ...rest];
    };

    // show the draft, such as the words from another device
    let latest: readonly TextSpan[] | undefined;
    createEffect(
        () => properties.draft.value(),
        (body) => {
            // leave the words this form wrote
            if (JsonValue.equals(body, latest)) {
                return;
            }

            // replace the words
            latest = body;
            void text.replace("");
            if (body !== undefined && body.length > 0) {
                new TextState(text).insert(body);
            }
        },
    );

    // write each change into the draft, which a blank text deletes
    const [isBlank, setBlank] = createSignal(true, { ownedWrite: true });
    const stopping = new AbortController();
    onCleanup(() => stopping.abort());
    TaskGroup.detached(stopping.signal).run(async (signal) => {
        for await (const rope of text.watch(signal)) {
            // follow whether there is something to send
            const body = read(rope);
            setBlank(body === undefined);
            properties.onBlankChange?.(body === undefined);

            // write the words
            if (!JsonValue.equals(body, latest)) {
                latest = body;
                properties.draft.set(body);
            }
        }
    });
    onCleanup(() => {
        properties.onBlankChange?.(true);
    });

    // send the words
    const send = async () => {
        // skip a blank text
        const body = read();
        if (body === undefined) {
            return;
        }

        // clear the text while it sends
        await text.replace("");

        // give the words back on a refusal
        try {
            await properties.onComment(body);
        } catch {
            if (read() === undefined) {
                new TextState(text).insert(body);
            }
        }
    };

    return (
        <ActivityDraftContext value={{ text, isBlank }}>
            <Composer onSubmit={() => void send()}>{properties.children}</Composer>
        </ActivityDraftContext>
    );
}

/** Render the field of a comment form, with its menus. */
export function ActivityCommentInput(properties: {
    /** The label of the field. */
    readonly "aria-label"?: string;
    /** The placeholder of an empty field. */
    readonly placeholder?: string;
    /** Whether it has the focus once shown. */
    readonly autofocus?: boolean;
    /** The menus of its text. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the draft and the mentions
    const locale = useLocale();
    const draft = present(useContext(ActivityDraftContext), "a comment field's form");
    const mentions = useContext(ActivityMentionMenuContext);

    return (
        <ComposerText
            text={draft.text}
            aria-label={properties["aria-label"] ?? locale().render(t.context("label")`Comment`)}
            placeholder={
                properties.placeholder ?? locale().render(t.context("label")`Add a comment`)
            }
            autofocus={properties.autofocus === true}
        >
            {properties.children ?? mentions()}
            <TextEditorGlyphMenu />
        </ComposerText>
    );
}

/** Render the button that sends a comment, quiet until there are words to send. */
function ActivityCommentSubmit(): JSX.Element {
    const { isBlank } = present(useContext(ActivityDraftContext), "a comment button's form");

    return <ComposerSubmit size="sm" aria-disabled={isBlank() ? "true" : undefined} />;
}

/** Render a field to comment beside the person's face, on one line until the words need more. */
export function ActivityCommentField(properties: {
    /** The label of the field, which its placeholder repeats. */
    readonly label: string;
    /** Send the comment's words, failing on a refusal. */
    readonly onComment: (body: readonly TextSpan[]) => Promise<void>;
    /** The words not sent yet. */
    readonly draft: DraftState<readonly TextSpan[]>;
    /** Follow whether there is nothing to send. */
    readonly onBlankChange?: (isBlank: boolean) => void;
    /** Whether it has the focus once shown. */
    readonly autofocus?: boolean;
    /** The menus of its text. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const view = useView();

    return (
        <ActivityCommentForm
            onComment={properties.onComment}
            draft={properties.draft}
            onBlankChange={properties.onBlankChange}
        >
            <div data-slot="activity-comment-field" {...style.attrs(styles.answer)}>
                <span {...style.attrs(styles.writer)}>
                    <ObjectAvatar reference={view().user} size="xs" />
                </span>
                <ComposerFrame size="sm" variant="plain" xstyle={styles.field}>
                    <ActivityCommentInput
                        aria-label={properties.label}
                        placeholder={properties.label}
                        autofocus={properties.autofocus === true}
                        children={properties.children}
                    />
                    <ComposerAddon>
                        <ActivityCommentSubmit />
                    </ComposerAddon>
                </ComposerFrame>
            </div>
        </ActivityCommentForm>
    );
}

/** Render a field to comment that reads its draft once it opens. */
function ActivityDraftField(properties: {
    /** The label of the field. */
    readonly label: string;
    /** The object it comments on. */
    readonly object: ObjectReference;
    /** Send the comment's words, failing on a refusal. */
    readonly onComment: (body: readonly TextSpan[]) => Promise<void>;
}): JSX.Element {
    const draft = useCommentDraft(() => properties.object);

    return (
        <ActivityCommentField
            label={properties.label}
            draft={draft}
            onComment={properties.onComment}
        />
    );
}

/** Render a field to comment, with its send button. */
export function ActivityComposer(properties: {
    /** The words not sent yet. */
    readonly draft: DraftState<readonly TextSpan[]>;
    /** Send the comment's words, failing on a refusal. */
    readonly onComment: (body: readonly TextSpan[]) => Promise<void>;
    /** The menus of its text. */
    readonly children?: JSX.Element;
}): JSX.Element {
    return (
        <ActivityCommentForm draft={properties.draft} onComment={properties.onComment}>
            <ComposerFrame size="sm" variant="outline">
                <ActivityCommentInput>{properties.children}</ActivityCommentInput>
                <ComposerAddon>
                    <ActivityCommentSubmit />
                </ComposerAddon>
            </ComposerFrame>
        </ActivityCommentForm>
    );
}
