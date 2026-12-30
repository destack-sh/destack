import { t } from "@destack/locale";
import { comment, type CommentSelection, type ObjectType, type TextSpan } from "@destack/object";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import {
    createSignal,
    type JSX,
    type LookupObject,
    Show,
    useActions,
    useClient,
    useLocale,
    useQuery,
} from "@destack/view";
import {
    Activity,
    ActivityCommentField,
    type ActivityCommentRow,
    ActivityThreadCard,
} from "../activity/index.ts";
import { ObjectMentionMenu } from "../object-mention/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import type { AnchorBox, Side } from "../position/index.ts";
import { inset } from "../position/inset.stylex.ts";
import { COMMENT_CHANGE, ObjectThreadProvider, useObjectThreads } from "./object-activity.tsx";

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

/** A thread a person starts on a part of an object: what it comments on and where it shows. */
export interface ObjectCommentDraft {
    /** The text, contents or point the thread comments on. */
    readonly selection: CommentSelection;
    /** The box around the selection, with the field below it. */
    readonly box: AnchorBox | undefined;
    /** The words written so far, given back after a refusal. */
    readonly body: readonly TextSpan[];
}

/** Render the field of a new thread below what it comments on, while there is a draft. */
export function ObjectCommentPopover(properties: {
    /** The type of the object. */
    readonly object: ObjectType;
    /** The object's scope. */
    readonly scope: string;
    /** The object's identifier. */
    readonly id: string;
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
    const actions = useActions();
    const client = useClient({ comment }, { scope: () => properties.scope });
    const send = async (body: readonly TextSpan[]) => {
        // send the words, then drop the draft
        const started = present(properties.draft, "a comment draft");
        const reference: ObjectReference = properties.object.reference(
            properties.scope,
            properties.id,
        );
        const created = client.comment.create({
            parent: { packageId: reference.packageId, type: reference.type, id: reference.id },
            body: [...body],
            selection: started.selection,
        });
        properties.onSend?.();
        properties.onDraftChange(undefined);

        // report a refusal
        try {
            await created;
        } catch (error) {
            actions.fail(COMMENT_CHANGE, error);
            properties.onDraftChange({ ...started, body });
        }
    };

    return (
        <Popover
            open={properties.draft !== undefined}
            onOpenChange={(isOpen) => {
                // drop the draft once dismissed
                if (!isOpen) {
                    properties.onDraftChange(undefined);
                }
            }}
        >
            <PopoverContent
                anchor={properties.draft?.box}
                side={properties.side ?? "bottom"}
                align="start"
                aria-label={locale().render(t.context("label")`Comment`)}
                xstyle={styles.field}
            >
                {/* A fresh field per draft */}
                <Show when={properties.draft} keyed>
                    {(started) => (
                        <ActivityCommentField
                            label={locale().render(t.context("label")`Comment`)}
                            onComment={send}
                            body={started.body}
                            autofocus
                        >
                            <ObjectMentionMenu
                                object={properties.object}
                                scope={properties.scope}
                                id={properties.id}
                            />
                        </ActivityCommentField>
                    )}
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
    /** The mark it stands beside. */
    readonly anchor: HTMLElement | undefined;
    /** Close the thread. */
    readonly onClose: () => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Popover
            open={properties.thread !== undefined}
            onOpenChange={(isOpen) => {
                if (!isOpen) {
                    properties.onClose();
                }
            }}
        >
            <PopoverContent
                anchor={properties.anchor}
                side="right"
                align="start"
                aria-label={locale().render(t.context("label")`Thread`)}
                xstyle={styles.thread}
            >
                <Show when={properties.thread} keyed>
                    {(thread) => <ObjectThread object={properties.object} thread={thread} />}
                </Show>
            </PopoverContent>
        </Popover>
    );
}

/** Render a thread's comments and its reply field. */
function ObjectThread(properties: {
    /** The object the thread is on. */
    readonly object: LookupObject;
    /** The first comment. */
    readonly thread: ActivityCommentRow;
}): JSX.Element {
    // follow the thread's replies, quoting nothing beside what it is on
    const locale = useLocale();
    const client = useClient({ comment });
    const replies = useQuery(() =>
        client.comment.findMany({
            where: { thread: { id: comment.identifier(properties.thread.id) } },
            orderBy: { createdAt: "asc", id: "asc" },
        }),
    );
    const object = () => properties.object.type;
    const threads = useObjectThreads(
        {
            get object() {
                return object();
            },
            get row() {
                return properties.object.row;
            },
        },
        () => undefined,
    );
    const [answer, setAnswer] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });

    return (
        <ObjectThreadProvider
            object={object()}
            row={properties.object.row}
            comments={[properties.thread.id, ...replies().map((row) => row.id)]}
            threads={threads}
        >
            {/* Comments, scrolling once they are many */}
            <Activity xstyle={styles.comments}>
                <ActivityThreadCard
                    first={properties.thread}
                    replies={replies()}
                    onReply={() => answer()?.querySelector<HTMLElement>("[role=textbox]")?.focus()}
                />
            </Activity>

            {/* Reply field */}
            <Show when={threads.isAnswerable()}>
                <div ref={setAnswer} {...style.attrs(styles.answer)}>
                    <ActivityCommentField
                        label={locale().render(t.context("label")`Reply`)}
                        onComment={async (body) => await threads.reply(properties.thread, body)}
                        autofocus
                    />
                </div>
            </Show>
        </ObjectThreadProvider>
    );
}
