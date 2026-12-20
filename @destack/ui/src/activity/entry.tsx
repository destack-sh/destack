import { t } from "@destack/locale";
import {
    type Field,
    type FindResult,
    type ObjectType,
    type revision,
    type TextSelection,
    type TextSpan,
} from "@destack/object";
import { present } from "@destack/schema";
import { comment, update } from "@destack/object";
import { Hue } from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import {
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Match,
    Show,
    Switch,
    useContext,
    useLocale,
} from "@destack/view";
import {
    Composer,
    ComposerFooter,
    ComposerFrame,
    ComposerInput,
    ComposerSubmit,
} from "../composer/index.ts";
import * as style from "@destack/style";
import { stroke } from "@destack/theme/tokens.stylex";
import { swatches } from "@destack/theme/swatch";
import {
    ObjectChip,
    ObjectChipAvatar,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { Badge } from "../badge/index.ts";
import { Button } from "../button/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { Text } from "../text/index.ts";
import {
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

/** The name of a comment composer's text in its form. */
const COMMENT_FIELD = "comment";

/** The hue of comment threads in text highlights and card rings. */
export const THREAD_HUE: Hue = "yellow";

/** The styles of threads. */
const styles = style.create({
    // set a thread's button at the end of its line
    end: {
        marginInlineStart: "auto",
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
    /** Reply in a thread. */
    readonly reply: (first: ActivityCommentRow, words: string) => void;
    /** Resolve an open thread. */
    readonly resolve: (first: ActivityCommentRow) => void;
    /** Reopen a resolved thread. */
    readonly reopen: (first: ActivityCommentRow) => void;
}

/** The threads of the activity around, null where nothing answers them. */
export const ActivityThreadsContext = createContext<ActivityThreads | null>(null);

/** A session of changes to an object, as its query finds it. */
export type ActivitySessionRow = FindResult<typeof revision, typeof revision>;

/** An update on an object, as its query finds it. */
export type ActivityUpdateRow = Pick<
    FindResult<typeof update, typeof update>,
    "id" | "author" | "health" | "body" | "createdAt"
>;

/** A thread of comments: its first comment and the replies after it, oldest first. */
interface ActivityThreadRow {
    /** The first comment. */
    readonly first: ActivityCommentRow;
    /** The replies. */
    readonly replies: readonly ActivityCommentRow[];
}

/** A thread, an update or a session of changes, at the time it started. */
type ActivityEntry =
    | { readonly kind: "thread"; readonly time: number; readonly row: ActivityThreadRow }
    | { readonly kind: "update"; readonly time: number; readonly row: ActivityUpdateRow }
    | { readonly kind: "session"; readonly time: number; readonly row: ActivitySessionRow };

/** The verbs of activity entries. */
const ActivityEntry = {
    /** Merge comments, updates and sessions into one timeline, oldest first. */
    merge(
        comments: readonly ActivityCommentRow[],
        updates: readonly ActivityUpdateRow[],
        sessions: readonly ActivitySessionRow[],
    ): ActivityEntry[] {
        // gather each thread's replies under its first comment
        const threads = comments
            .filter((row) => row.thread === null)
            .map((first) => ({
                first,
                replies: comments.filter((row) => row.thread?.id === first.id),
            }));

        // place each thread at its first comment, each update when posted, each session at its start
        const entries: ActivityEntry[] = [
            ...threads.map((row) => ({ kind: "thread" as const, time: row.first.createdAt, row })),
            ...updates.map((row) => ({ kind: "update" as const, time: row.createdAt, row })),
            ...sessions.map((row) => ({ kind: "session" as const, time: row.startedAt, row })),
        ];

        return entries.toSorted((left, right) => left.time - right.time);
    },

    /** Read an entry's thread, none for another entry. */
    thread(entry: ActivityEntry): ActivityThreadRow | undefined {
        return entry.kind === "thread" ? entry.row : undefined;
    },

    /** Read an entry's update, none for another entry. */
    update(entry: ActivityEntry): ActivityUpdateRow | undefined {
        return entry.kind === "update" ? entry.row : undefined;
    },

    /** Read an entry's session, none for another entry. */
    session(entry: ActivityEntry): ActivitySessionRow | undefined {
        return entry.kind === "session" ? entry.row : undefined;
    },
};

/** Render comments, updates and sessions of changes to an object as one timeline, oldest first. */
export function ActivityTimeline(properties: {
    /** The object the activity is about. */
    readonly object: ObjectType;
    /** The comments on it. */
    readonly comments: readonly ActivityCommentRow[];
    /** The updates on it. */
    readonly updates: readonly ActivityUpdateRow[];
    /** The sessions of changes to it. */
    readonly sessions: readonly ActivitySessionRow[];
    /** The fields of its type's properties, as queries name them. */
    readonly properties: Readonly<Record<string, Field>>;
}): JSX.Element {
    return (
        <For
            each={ActivityEntry.merge(properties.comments, properties.updates, properties.sessions)}
            keyed={(entry) =>
                `${entry.kind} ${entry.kind === "thread" ? entry.row.first.id : entry.row.id}`
            }
        >
            {(entry) => (
                <Switch>
                    {/* Thread of comments */}
                    <Match when={ActivityEntry.thread(entry())}>
                        {(thread) => (
                            <ActivityThread first={thread().first} replies={thread().replies} />
                        )}
                    </Match>

                    {/* Update */}
                    <Match when={ActivityEntry.update(entry())}>
                        {(posted) => <ActivityUpdate update={posted()} />}
                    </Match>

                    {/* Session of changes */}
                    <Match when={ActivityEntry.session(entry())}>
                        {(session) => (
                            <ActivitySession
                                object={properties.object}
                                session={session()}
                                properties={properties.properties}
                            />
                        )}
                    </Match>
                </Switch>
            )}
        </For>
    );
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
                                        <ObjectChipAvatar />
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
                                        xstyle={styles.end}
                                        onClick={() => verbs().reopen(properties.first)}
                                    >
                                        {locale().render(t.context("action")`Reopen`)}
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
    const threads = useContext(ActivityThreadsContext);
    const quote = () => {
        const selection = properties.first.selection;

        return threads === null || selection === null ? undefined : threads.quote(selection);
    };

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
                <Icon icon="message-square" />
            </ActivityBadge>
            <ActivityBody>
                <ActivityCard
                    ref={setCard}
                    data-focused={isFocused() ? "" : undefined}
                    xstyle={isFocused() ? styles.focused(swatches[THREAD_HUE].mark) : undefined}
                >
                    {/* First comment, with a resolve button */}
                    <ActivityLine>
                        <ActivityActor>
                            <ObjectChip reference={properties.first.author}>
                                <ObjectChipTrigger variant="plain">
                                    <ObjectChipAvatar />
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
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    isIconOnly
                                    aria-label={locale().render(t.context("action")`Resolve`)}
                                    xstyle={styles.end}
                                    onClick={() => verbs().resolve(properties.first)}
                                >
                                    <Icon icon="check" />
                                </Button>
                            )}
                        </Show>
                    </ActivityLine>
                    <Show when={quote()}>
                        {(words) => <ActivityQuote>{words()}</ActivityQuote>}
                    </Show>
                    <ActivityCommentBody body={properties.first.body} />

                    {/* Replies */}
                    <For each={properties.replies} keyed={(reply) => reply.id}>
                        {(reply) => (
                            <>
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
                                        <RelativeTime value={reply().createdAt} length="narrow" />
                                    </ActivityTime>
                                </ActivityLine>
                                <ActivityCommentBody body={reply().body} />
                            </>
                        )}
                    </For>

                    {/* Reply field */}
                    <Show when={threads?.isAnswerable() === true ? threads : undefined}>
                        {(verbs) => (
                            <Composer
                                onSubmit={(event) => {
                                    // send the words, unless blank
                                    const words = ActivityComposerForm.take(event);
                                    if (words !== "") {
                                        verbs().reply(properties.first, words);
                                    }
                                }}
                            >
                                <ComposerFrame size="sm">
                                    <ComposerInput
                                        name={COMMENT_FIELD}
                                        aria-label={locale().render(t.context("label")`Reply`)}
                                        placeholder={locale().render(t.context("label")`Reply…`)}
                                    />
                                </ComposerFrame>
                            </Composer>
                        )}
                    </Show>
                </ActivityCard>
            </ActivityBody>
        </ActivityItem>
    );
}

/** Render an update in the timeline: its megaphone, then its lines in a card. */
export function ActivityUpdate(properties: {
    /** The update. */
    readonly update: ActivityUpdateRow;
}): JSX.Element {
    return (
        <ActivityItem>
            <ActivityBadge>
                <Icon icon="megaphone" />
            </ActivityBadge>
            <ActivityBody>
                <ActivityUpdateCard update={properties.update} />
            </ActivityBody>
        </ActivityItem>
    );
}

/** Render an update's card: its author and time, its health, then its note. */
export function ActivityUpdateCard(properties: {
    /** The update. */
    readonly update: ActivityUpdateRow;
}): JSX.Element {
    // read the health as its field titles and colors it
    const locale = useLocale();
    const health = () => update.fields.health.choice(properties.update.health, locale());

    return (
        <ActivityCard>
            {/* Author and time */}
            <ActivityLine>
                <ActivityActor>
                    <ObjectChip reference={properties.update.author}>
                        <ObjectChipTrigger variant="plain">
                            <ObjectChipAvatar />
                            <ObjectChipTitle />
                        </ObjectChipTrigger>
                        <ObjectChipPreview />
                    </ObjectChip>
                </ActivityActor>
                <ActivityVerb>{locale().render(t`posted an update`)}</ActivityVerb>
                <ActivityTime>
                    <RelativeTime value={properties.update.createdAt} length="narrow" />
                </ActivityTime>
            </ActivityLine>

            {/* Health, then the note */}
            <ActivityLine>
                <Badge variant="soft" color={Hue.parse(health().color)}>
                    <ChoiceIcon choice={health()} />
                    {health().title}
                </Badge>
            </ActivityLine>
            <ActivityCommentBody body={properties.update.body} />
        </ActivityCard>
    );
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
    // write the session's lines once per change of it, which every part below reads
    const lines = createMemo(() =>
        properties.object.lines(properties.session, properties.properties),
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
                                <ObjectChipAvatar />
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

/** Render a field to comment, sending its trimmed words and clearing them. */
export function ActivityComposer(properties: {
    readonly onComment: (text: string) => void;
}): JSX.Element {
    // send the form's words, unless blank
    const locale = useLocale();
    const send = (event: SubmitEvent) => {
        const text = ActivityComposerForm.take(event);
        if (text !== "") {
            properties.onComment(text);
        }
    };

    return (
        <Composer onSubmit={send}>
            <ComposerFrame size="sm">
                <ComposerInput
                    name={COMMENT_FIELD}
                    aria-label={locale().render(t.context("label")`Comment`)}
                    placeholder={locale().render(t.context("label")`Leave a comment…`)}
                />
                <ComposerFooter>
                    <ComposerSubmit />
                </ComposerFooter>
            </ComposerFrame>
        </Composer>
    );
}

/** The verbs of a comment composer's form. */
const ActivityComposerForm = {
    /** Take a submitted form's trimmed words and clear its text area. */
    take(event: SubmitEvent): string {
        // find the form's text area
        const form = event.currentTarget;
        const field =
            form instanceof HTMLFormElement ? form.elements.namedItem(COMMENT_FIELD) : null;
        if (!(field instanceof HTMLTextAreaElement)) {
            throw new TypeError("a comment composer needs its text area");
        }

        // read the words, then clear them
        const words = field.value.trim();
        field.value = "";

        return words;
    },
};
