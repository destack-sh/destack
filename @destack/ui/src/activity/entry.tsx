import { t } from "@destack/locale";
import {
    type Field,
    type FindResult,
    type ObjectType,
    type revision,
    type TextSpan,
} from "@destack/object";
import { present } from "@destack/schema";
import { comment } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { createMemo, For, type JSX, Match, Show, Switch, useLocale } from "@destack/view";
import {
    Composer,
    ComposerFooter,
    ComposerFrame,
    ComposerInput,
    ComposerSubmit,
} from "../composer/index.ts";
import { ObjectAvatar, ObjectTitle } from "../avatar/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { Text } from "../text/index.ts";
import {
    ActivityActor,
    ActivityBadge,
    ActivityBody,
    ActivityChange,
    ActivityChangeIcon,
    type ActivityChangeProperties,
    ActivityChanges,
    ActivityField,
    ActivityItem,
    ActivityLine,
    ActivityValue,
    ActivityText,
    ActivityTime,
} from "./activity.tsx";

/** The rich text a comment's body holds, as the comment type declares it. */
const COMMENT_TEXT = present(comment.fields["body"]?.textSchema, "the comment body's text");

/** The name of a comment composer's text in its form. */
const COMMENT_FIELD = "comment";

/** The fields of a comment the activity draws. */
export interface ActivityCommentRow {
    /** The comment's id. */
    readonly id: string;
    /** The person who wrote it. */
    readonly author: ObjectReference;
    /** When it was written, in milliseconds since the epoch. */
    readonly createdAt: number;
    /** Its words. */
    readonly body: readonly TextSpan[];
}

/** A session of changes to an object, as its query finds it. */
export type ActivitySessionRow = FindResult<typeof revision, typeof revision>;

/** A comment or a session of changes, at the time it happened. */
type ActivityEntry =
    | { readonly kind: "comment"; readonly time: number; readonly row: ActivityCommentRow }
    | { readonly kind: "session"; readonly time: number; readonly row: ActivitySessionRow };

/** The verbs of activity entries. */
const ActivityEntry = {
    /** Merge comments and sessions into one timeline, oldest first. */
    merge(
        comments: readonly ActivityCommentRow[],
        sessions: readonly ActivitySessionRow[],
    ): ActivityEntry[] {
        // place each comment at its writing, and each session at its start
        const entries: ActivityEntry[] = [
            ...comments.map((row) => ({ kind: "comment" as const, time: row.createdAt, row })),
            ...sessions.map((row) => ({ kind: "session" as const, time: row.startedAt, row })),
        ];

        return entries.toSorted((left, right) => left.time - right.time);
    },

    /** Read an entry's comment, none for a session. */
    comment(entry: ActivityEntry): ActivityCommentRow | undefined {
        return entry.kind === "comment" ? entry.row : undefined;
    },

    /** Read an entry's session, none for a comment. */
    session(entry: ActivityEntry): ActivitySessionRow | undefined {
        return entry.kind === "session" ? entry.row : undefined;
    },
};

/** Render comments and sessions of changes to an object as one timeline, oldest first. */
export function ActivityTimeline(properties: {
    /** The object the activity is about. */
    readonly object: ObjectType;
    /** The comments on it. */
    readonly comments: readonly ActivityCommentRow[];
    /** The sessions of changes to it. */
    readonly sessions: readonly ActivitySessionRow[];
    /** The fields of its type's properties, as queries name them. */
    readonly properties: Readonly<Record<string, Field>>;
}): JSX.Element {
    return (
        <For
            each={ActivityEntry.merge(properties.comments, properties.sessions)}
            keyed={(entry) => `${entry.kind} ${entry.row.id}`}
        >
            {(entry) => (
                <Switch>
                    {/* Comment */}
                    <Match when={ActivityEntry.comment(entry())}>
                        {(row) => <ActivityComment comment={row()} />}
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

/** Render a comment: its author's avatar and title, its time and its words. */
export function ActivityComment(properties: { readonly comment: ActivityCommentRow }): JSX.Element {
    return (
        <ActivityItem>
            <ActivityBadge>
                <ObjectAvatar reference={properties.comment.author} size="sm" />
            </ActivityBadge>
            <ActivityBody>
                <ActivityLine>
                    <ActivityActor>
                        <ObjectTitle reference={properties.comment.author} />
                    </ActivityActor>
                    <ActivityTime>
                        <RelativeTime value={properties.comment.createdAt} length="narrow" />
                    </ActivityTime>
                </ActivityLine>
                <ActivityCommentBody body={properties.comment.body} />
            </ActivityBody>
        </ActivityItem>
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
                        <ObjectTitle reference={properties.session.caller} />
                    </ActivityActor>
                    <Show
                        when={lines().length === 1}
                        fallback={
                            <ActivityChange
                                object={properties.object}
                                line={properties.object.event("update")}
                                properties={properties.properties}
                            />
                        }
                    >
                        <SessionChange
                            object={properties.object}
                            line={lines()[0]}
                            properties={properties.properties}
                        />
                    </Show>
                    <ActivityTime>
                        <RelativeTime value={properties.session.endedAt} length="narrow" />
                    </ActivityTime>
                </ActivityLine>

                {/* Several changes, each field's label beside its value */}
                <Show when={lines().length > 1}>
                    <ActivityChanges>
                        <For
                            each={lines()}
                            keyed={(line) => ("field" in line ? line.field : line.kind)}
                        >
                            {(line) => (
                                <SessionChange
                                    object={properties.object}
                                    line={line()}
                                    properties={properties.properties}
                                />
                            )}
                        </For>
                    </ActivityChanges>
                </Show>
            </ActivityBody>
        </ActivityItem>
    );
}

/** Render one change of a session: a field's label and value, else the change in words. */
function SessionChange(properties: ActivityChangeProperties): JSX.Element {
    return (
        <Show when={"field" in properties.line} fallback={<ActivityChange {...properties} />}>
            <ActivityField {...properties} />
            <ActivityValue {...properties} />
        </Show>
    );
}

/** Render a field to comment, sending its trimmed words and clearing them. */
export function ActivityComposer(properties: {
    readonly onComment: (text: string) => void;
}): JSX.Element {
    // send the words the form holds
    const locale = useLocale();
    const send = (event: SubmitEvent) => {
        // find the form's text area
        const form = event.currentTarget;
        const field =
            form instanceof HTMLFormElement ? form.elements.namedItem(COMMENT_FIELD) : null;
        if (!(field instanceof HTMLTextAreaElement)) {
            throw new TypeError("a comment composer needs its text area");
        }

        // send the words, unless blank, and clear them
        const text = field.value.trim();
        if (text !== "") {
            properties.onComment(text);
            field.value = "";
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
