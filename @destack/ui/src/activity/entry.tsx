import { t } from "@destack/locale";
import {
    type Field,
    type FindResult,
    LocalTextBuffer,
    type ObjectType,
    type revision,
    type TextSelection,
    type TextSpan,
    TextState,
} from "@destack/object";
import { JsonValue, present } from "@destack/schema";
import { comment } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import {
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useContext,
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
import { color, space, stroke } from "@destack/theme/tokens.stylex";
import { swatches } from "@destack/theme/swatch";
import {
    ObjectChip,
    ObjectChipAvatar,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { Button } from "../button/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectReactionButton, ObjectReactions } from "../reaction/index.ts";
import { TextEditorGlyphMenu } from "../text-editor/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { Text } from "../text/index.ts";
import {
    ActivityActions,
    ActivityActor,
    ActivityBadge,
    ActivityBody,
    ActivityChange,
    ActivityChangeIcon,
    ActivityCard,
    ActivityChanges,
    ActivityItem,
    ActivityLine,
    ActivityQuote,
    ActivityText,
    ActivityTime,
    ActivityVerb,
} from "./activity.tsx";

/** The rich text a comment's body holds, as the comment type declares it. */
const COMMENT_TEXT = present(comment.fields["body"]?.textSchema, "the comment body's text");

/** The hue of comment threads in text highlights and card rings. */
export const THREAD_HUE: Hue = "yellow";

/** The styles of threads. */
const styles = style.create({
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
        flexDirection: "row",
        alignItems: "center",
        gap: space[2],
    },
    // give the reply field the room beside the avatar
    field: {
        flexGrow: 1,
        minWidth: 0,
    },
    // ring the thread the person points at in the hue of its text
    focused: (mark: string) => ({
        borderColor: mark,
        boxShadow: `0 0 0 ${stroke.border} ${mark}`,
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
    /** The text it comments on, null for a comment on the whole object. */
    readonly selection: TextSelection | null;
    /** The thread's first comment, null for a first comment itself. */
    readonly thread: ObjectReference | null;
    /** When its thread was resolved, null while open. */
    readonly resolvedAt: number | null;
    /** Who resolved its thread, null while open. */
    readonly resolvedBy: ObjectReference | null;
}

/** The threads of an activity and the verbs that answer and close them. */
export interface ActivityThreads {
    /** Read a selection's current words, absent while unknown. */
    readonly quote: (selection: TextSelection) => string | undefined;
    /** Report whether the threads take replies and resolutions now. */
    readonly isAnswerable: () => boolean;
    /** Report whether the person points at a thread, such as with the caret in its text. */
    readonly isFocused: (first: ActivityCommentRow) => boolean;
    /** Reply in a thread, failing on a refusal. */
    readonly reply: (first: ActivityCommentRow, body: readonly TextSpan[]) => Promise<void>;
    /** Resolve an open thread. */
    readonly resolve: (first: ActivityCommentRow) => void;
    /** Reopen a resolved thread. */
    readonly reopen: (first: ActivityCommentRow) => void;
}

/** The threads of the activity around, null where nothing answers them. */
export const ActivityThreadsContext = createContext<ActivityThreads | null>(null);

/** The comment form's draft, null outside one. */
const ActivityDraftContext = createContext<LocalTextBuffer | null>(null);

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

/** An entry of a timeline: its key among the entries and when it happened. */
export interface ActivityEntry {
    /** The entry's key among the timeline's entries. */
    readonly key: string;
    /** When it happened, in milliseconds since the epoch. */
    readonly time: number;
}

/** The verbs of timeline entries. */
export const ActivityEntry = {
    /** Sort entries of any kinds by time, oldest first. */
    order<Entry extends ActivityEntry>(entries: readonly Entry[]): Entry[] {
        return entries.toSorted((left, right) => left.time - right.time);
    },
};

/** Render entries of an object's activity as one timeline. */
export function ActivityTimeline(properties: {
    /** The entries, oldest first. */
    readonly children: JSX.Element;
}): JSX.Element {
    return <>{properties.children}</>;
}

/** Render a thread: one line once resolved, else its card of comments. */
export function ActivityThread(properties: {
    /** The first comment. */
    readonly first: ActivityCommentRow;
    /** The replies, oldest first. */
    readonly replies: readonly ActivityCommentRow[];
}): JSX.Element {
    // read who resolved the thread and when, absent while open
    const locale = useLocale();
    const threads = useContext(ActivityThreadsContext);
    const resolution = () => {
        const { resolvedAt, resolvedBy } = properties.first;

        return resolvedAt === null || resolvedBy === null ? undefined : { resolvedAt, resolvedBy };
    };

    return (
        <Show
            when={resolution()}
            fallback={<ActivityThreadCard first={properties.first} replies={properties.replies} />}
        >
            {(resolved) => (
                <ActivityItem>
                    <ActivityBadge>
                        <Icon icon="circle-check" />
                    </ActivityBadge>
                    <ActivityBody>
                        <ActivityLine>
                            <ActivityActor>
                                <ObjectChip reference={resolved().resolvedBy}>
                                    <ObjectChipTrigger variant="plain">
                                        <ObjectChipTitle />
                                    </ObjectChipTrigger>
                                    <ObjectChipPreview />
                                </ObjectChip>
                            </ActivityActor>
                            <ActivityVerb>{locale().render(t`resolved a thread`)}</ActivityVerb>
                            <ActivityTime>
                                <RelativeTime value={resolved().resolvedAt} length="narrow" />
                            </ActivityTime>

                            {/* Reopen, while the object takes comments */}
                            <Show when={threads?.isAnswerable() === true ? threads : undefined}>
                                {(verbs) => (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        isIconOnly
                                        aria-label={locale().render(t.context("action")`Reopen`)}
                                        onClick={() => verbs().reopen(properties.first)}
                                    >
                                        <Icon icon="rotate-ccw" />
                                    </Button>
                                )}
                            </Show>
                        </ActivityLine>
                    </ActivityBody>
                </ActivityItem>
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
}): JSX.Element {
    // quote the text it comments on, where the activity reads it
    const locale = useLocale();
    const view = useView();
    const threads = useContext(ActivityThreadsContext);
    const quote = () => {
        const selection = properties.first.selection;

        return threads === null || selection === null ? undefined : threads.quote(selection);
    };

    // open the reply field on demand
    const [isReplying, setReplying] = createSignal(false);

    // go to the reply field once asked, away from the button pressed
    const [answer, setAnswer] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    createAutofocus(() => answer()?.querySelector<HTMLElement>("[role=textbox]"));

    // show the thread the person points at
    const isFocused = () => threads?.isFocused(properties.first) === true;
    const [card, setCard] = createSignal<HTMLDivElement>();
    createEffect(
        () => (isFocused() ? card() : undefined),
        (element) => {
            element?.scrollIntoView({ block: "nearest" });
        },
    );

    return (
        <ActivityItem>
            <ActivityBadge>
                <ObjectAvatar reference={properties.first.author} size="sm" />
            </ActivityBadge>
            <ActivityBody>
                <ActivityCard
                    variant="plain"
                    ref={setCard}
                    data-focused={isFocused() ? "" : undefined}
                    xstyle={isFocused() ? styles.focused(swatches[THREAD_HUE].mark) : undefined}
                >
                    {/* First comment, with a resolve button */}
                    <ActivityLine>
                        <ActivityActor>
                            <ObjectChip reference={properties.first.author}>
                                <ObjectChipTrigger variant="plain">
                                    <ObjectChipTitle />
                                </ObjectChipTrigger>
                                <ObjectChipPreview />
                            </ObjectChip>
                        </ActivityActor>
                        <ActivityTime>
                            <RelativeTime value={properties.first.createdAt} length="narrow" />
                        </ActivityTime>
                        <Show when={threads?.isAnswerable() === true ? threads : undefined}>
                            {(verbs) => (
                                <ActivityActions>
                                    {/* React, then reply */}
                                    <ObjectReactionButton
                                        reference={referenceOf(properties.first)}
                                        isFirst
                                    />
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        isIconOnly
                                        aria-label={locale().render(t.context("action")`Reply`)}
                                        onClick={() => setReplying(true)}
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
                    </ActivityLine>
                    <Show when={quote()}>
                        {(words) => <ActivityQuote>{words()}</ActivityQuote>}
                    </Show>
                    <ActivityCommentBody body={properties.first.body} />
                    <ObjectReactions reference={referenceOf(properties.first)} />

                    {/* Replies and the reply field */}
                    <Show when={properties.replies.length > 0 || isReplying()}>
                        <div {...style.attrs(styles.replies)}>
                            <For each={properties.replies} keyed={(reply) => reply.id}>
                                {(reply) => (
                                    <div {...style.attrs(styles.reply)}>
                                        <ActivityLine>
                                            <ActivityActor>
                                                <ObjectChip reference={reply().author}>
                                                    <ObjectChipTrigger variant="plain">
                                                        <ObjectChipAvatar />
                                                        <ObjectChipTitle />
                                                    </ObjectChipTrigger>
                                                    <ObjectChipPreview />
                                                </ObjectChip>
                                            </ActivityActor>
                                            <ActivityTime>
                                                <RelativeTime
                                                    value={reply().createdAt}
                                                    length="narrow"
                                                />
                                            </ActivityTime>
                                        </ActivityLine>
                                        <Show when={threads?.isAnswerable() === true}>
                                            <ActivityActions>
                                                <ObjectReactionButton
                                                    reference={referenceOf(reply())}
                                                    isFirst
                                                />
                                            </ActivityActions>
                                        </Show>
                                        <ActivityCommentBody body={reply().body} />
                                        <ObjectReactions reference={referenceOf(reply())} />
                                    </div>
                                )}
                            </For>

                            {/* Reply field, once asked */}
                            <Show
                                when={
                                    threads?.isAnswerable() === true && isReplying()
                                        ? threads
                                        : undefined
                                }
                            >
                                {(verbs) => (
                                    <ActivityCommentForm
                                        onComment={async (body) => {
                                            await verbs().reply(properties.first, body);
                                            setReplying(false);
                                        }}
                                    >
                                        <div
                                            ref={(created: HTMLElement) => void setAnswer(created)}
                                            {...style.attrs(styles.reply, styles.answer)}
                                            onKeyDown={(event) => {
                                                // close it on Escape
                                                if (event.key === "Escape") {
                                                    setReplying(false);
                                                }
                                            }}
                                        >
                                            <ObjectAvatar reference={view().user} size="xs" />
                                            <ComposerFrame
                                                size="sm"
                                                variant="plain"
                                                xstyle={styles.field}
                                            >
                                                <ActivityCommentInput
                                                    aria-label={locale().render(
                                                        t.context("label")`Reply`,
                                                    )}
                                                    placeholder={locale().render(
                                                        t.context("label")`Reply`,
                                                    )}
                                                />
                                                <ComposerAddon>
                                                    <ComposerSubmit size="sm" />
                                                </ComposerAddon>
                                            </ComposerFrame>
                                        </div>
                                    </ActivityCommentForm>
                                )}
                            </Show>
                        </div>
                    </Show>
                </ActivityCard>
            </ActivityBody>
        </ActivityItem>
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

/** Render a session of changes as one condensed line: its caller, each change, then its time. */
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
            {/* First change's icon */}
            <ActivityBadge>
                <ActivityChangeIcon
                    object={properties.object}
                    line={lines()[0]}
                    properties={properties.properties}
                />
            </ActivityBadge>

            {/* Caller, a lone change or that it edited the object, and time */}
            <ActivityBody>
                <ActivityLine>
                    <ActivityActor>
                        <ObjectChip reference={properties.session.caller}>
                            <ObjectChipTrigger variant="plain">
                                <ObjectChipTitle />
                            </ObjectChipTrigger>
                            <ObjectChipPreview />
                        </ObjectChip>
                    </ActivityActor>
                    <ActivityChange
                        object={properties.object}
                        line={lines().length === 1 ? lines()[0] : properties.object.event("update")}
                        properties={properties.properties}
                    />
                    <ActivityTime>
                        <RelativeTime value={properties.session.endedAt} length="narrow" />
                    </ActivityTime>
                </ActivityLine>

                {/* Several changes, one sentence each */}
                <Show when={lines().length > 1}>
                    <ActivityChanges>
                        <For
                            each={lines()}
                            keyed={(line) => ("field" in line ? line.field : line.kind)}
                        >
                            {(line) => (
                                <ActivityLine>
                                    <ActivityChange
                                        object={properties.object}
                                        line={line()}
                                        properties={properties.properties}
                                    />
                                </ActivityLine>
                            )}
                        </For>
                    </ActivityChanges>
                </Show>
            </ActivityBody>
        </ActivityItem>
    );
}

/** Render a form that takes a comment's words, around its frame. */
export function ActivityCommentForm(properties: {
    /** Send the comment's words, failing on a refusal. */
    readonly onComment: (body: readonly TextSpan[]) => Promise<void>;
    /** The words it starts with. */
    readonly body?: readonly TextSpan[];
    /** The frame with its field and buttons. */
    readonly children: JSX.Element;
}): JSX.Element {
    // start the draft from the given words
    const draft = new LocalTextBuffer(COMMENT_TEXT);
    const given = untrack(() => properties.body ?? []);
    if (given.length > 0) {
        new TextState(draft).insert(given);
    }

    // send the draft
    const send = async () => {
        // skip a blank draft
        const written = draft.read().read();
        if (written.text().trim() === "") {
            return;
        }

        // clear the draft while it sends
        const body = written.spans(COMMENT_TEXT);
        await draft.replace("");

        // give the words back on a refusal
        try {
            await properties.onComment(body);
        } catch {
            if (draft.read().read().text().trim() === "") {
                new TextState(draft).insert(body);
            }
        }
    };

    return (
        <ActivityDraftContext value={draft}>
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
    /** Whether it takes the focus once shown. */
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
            text={draft}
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

/** Render a field to comment, with its send button. */
export function ActivityComposer(properties: {
    /** Send the comment's words, failing on a refusal. */
    readonly onComment: (body: readonly TextSpan[]) => Promise<void>;
    /** The menus of its text. */
    readonly children?: JSX.Element;
}): JSX.Element {
    return (
        <ActivityCommentForm onComment={properties.onComment}>
            <ComposerFrame size="sm">
                <ActivityCommentInput>{properties.children}</ActivityCommentInput>
                <ComposerAddon>
                    <ComposerSubmit size="sm" />
                </ComposerAddon>
            </ComposerFrame>
        </ActivityCommentForm>
    );
}
