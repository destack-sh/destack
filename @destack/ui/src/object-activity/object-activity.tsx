import { t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    NODE_CHARACTER,
    revision,
    type Field,
    type ObjectRow,
    type ObjectType,
    type TextRope,
    type TextSelection,
    type TextSpan,
} from "@destack/object";
import { comment } from "@destack/object";
import { TaskGroup } from "@destack/environment";
import type { ObjectClient } from "@destack/object/client";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { surfaces } from "@destack/theme/surface.stylex";
import { space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    type ActionChange,
    type ActionRegistry,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    LayoutCatalog,
    Show,
    untrack,
    useActions,
    useAction,
    useClient,
    useEnvironment,
    useLocale,
    useQuery,
    useSelection,
    useTextField,
} from "@destack/view";
import {
    Activity,
    ActivityComposer,
    type ActivityCommentRow,
    ActivityEntry,
    ActivityMentionMenuContext,
    ActivitySession,
    type ActivitySessionRow,
    ActivityThread,
    type ActivityThreadRow,
    type ActivityThreads,
    ActivityThreadsContext,
    ActivityTimeline,
} from "../activity/index.ts";
import { Loader } from "../loader/index.ts";
import { anchor } from "../shell/bands.stylex.ts";
import { ObjectMentionMenu } from "../object-mention/index.ts";
import { ObjectReactionProvider } from "../reaction/index.ts";

/** The styles of an object's activity. */
const styles = style.create({
    // stick the comment field to the panel's bottom edge
    composer: {
        // stack toasts above the field while its panel is open
        anchorName: { default: anchor.field, ":is([inert] *)": "none" },
        position: "sticky",
        insetBlockEnd: 0,
        // cover the entries that scroll below it
        zIndex: 1,
        marginBlockStart: "auto",
        paddingBlockStart: space[2],
        backgroundColor: surfaces.ground,
    },
});

/** The change a new comment makes, as a refusal reports it. */
export const COMMENT_CHANGE: ActionChange = {
    key: "comment-create",
    message: (which) => comment.message("create", which, comment.amount(1)),
};

/** The properties of one object's activity. */
export interface ObjectActivityProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** A thread or a session of changes in one object's activity. */
export type ObjectActivityEntry =
    | (ActivityEntry & { readonly kind: "thread"; readonly row: ActivityThreadRow })
    | (ActivityEntry & { readonly kind: "session"; readonly row: ActivitySessionRow });

/** One object's activity: its entries, its threads and the verb to comment. */
export interface ObjectActivityState {
    /** The object's threads and sessions of changes, oldest first. */
    readonly entries: Accessor<readonly ObjectActivityEntry[]>;
    /** The fields of the type's properties, as queries name them. */
    readonly properties: Accessor<Readonly<Record<string, Field>>>;
    /** The ids of the object's comments and replies. */
    readonly comments: Accessor<readonly string[]>;
    /** Whether a thread quotes the object's text. */
    readonly isQuoting: Accessor<boolean>;
    /** Whether the object takes comments now. */
    readonly isCommentable: Accessor<boolean>;
    /** The threads, answered through the comment type's methods. */
    readonly threads: ObjectActivityThreads;
    /** Comment on the object. */
    readonly send: (body: readonly TextSpan[]) => Promise<void>;
}

/** Follow one object's comments and sessions of changes, and comment on it. */
export function useObjectActivity(properties: ObjectActivityProperties): ObjectActivityState {
    // follow the object's comments and change sessions, oldest first
    const { clock } = useEnvironment();
    const client = useClient({ comment, revision });
    const id = createMemo(() => properties.row.id);
    const parent = () => ({
        packageId: properties.object.package.id,
        type: properties.object.name,
        id: id(),
    });
    const ofObject = () => ({ parent: parent() });
    const comments = useQuery(() =>
        client.comment.findMany({ where: ofObject(), orderBy: { createdAt: "asc" } }),
    );
    const sessions = useQuery(() =>
        client.revision.findMany({ where: ofObject(), orderBy: { startedAt: "asc" } }),
    );

    // gather each thread's replies under its first comment
    const threadRows = createMemo(() =>
        comments()
            .filter((row) => row.thread === null)
            .map((first) => ({
                first,
                replies: comments().filter((row) => row.thread?.id === first.id),
            })),
    );

    // place each thread at its first comment, and each session at its start
    const entries = createMemo(() =>
        ActivityEntry.order<ObjectActivityEntry>([
            ...threadRows().map((row) => ({
                kind: "thread" as const,
                key: `thread ${row.first.id}`,
                time: row.first.createdAt,
                row,
            })),
            ...sessions().map((row) => ({
                kind: "session" as const,
                key: `session ${row.id}`,
                time: row.startedAt,
                row,
            })),
        ]),
    );

    // name the changes of the type's properties, as its catalog reads them
    const catalog = createMemo(() => new LayoutCatalog(properties.object));

    // take comments where the type does and from who may, while the object takes changes
    const actions = useActions();
    const commenting = useAction(() => ({
        action: comment.action("create"),
        given: { parent: properties.object.reference(properties.row.scope, id()) },
        isFollowed: false,
    }));
    const isCommentable = () =>
        properties.object.attaches(comment) &&
        commenting.isPermitted() === true &&
        !properties.object.lifecycle.isLocked(properties.row, clock.now());
    const selection = useSelection();
    const threads = new ObjectActivityThreads(
        client,
        actions,
        isCommentable,
        selection.focused,
        () => undefined,
    );

    // comment, reporting a refusal through the person's failed actions
    const send = async (body: readonly TextSpan[]): Promise<void> => {
        try {
            await client.comment.create({ parent: parent(), body });
        } catch (error) {
            actions.fail(COMMENT_CHANGE, error);
            throw error;
        }
    };

    return {
        entries,
        comments: createMemo(() => comments().map((row) => row.id)),
        properties: () => catalog().properties(),
        isQuoting: createMemo(() => comments().some((row) => row.selection !== null)),
        isCommentable,
        threads,
        send,
    };
}

/** Render one object's comments and changes, then a field to comment while it takes changes. */
export function ObjectActivity(properties: ObjectActivityProperties): JSX.Element {
    // follow the object's activity
    const locale = useLocale();
    const activity = useObjectActivity(properties);

    return (
        <>
            {/* Comments and changes */}
            <AsyncBoundary fallback={<Loader />}>
                <Activity aria-label={locale().render(t.context("title")`Activity`)}>
                    <ObjectActivityProvider
                        object={properties.object}
                        row={properties.row}
                        activity={activity}
                    >
                        <ActivityTimeline>
                            <For each={activity.entries()} keyed={(entry) => entry.key}>
                                {(entry) => (
                                    <ObjectActivityEntry
                                        object={properties.object}
                                        activity={activity}
                                        entry={entry()}
                                    />
                                )}
                            </For>
                        </ActivityTimeline>
                    </ObjectActivityProvider>
                </Activity>

                {/* Comment field */}
                <Show when={activity.isCommentable()}>
                    <ObjectActivityComposer
                        object={properties.object}
                        row={properties.row}
                        activity={activity}
                    />
                </Show>
            </AsyncBoundary>
        </>
    );
}

/** Render the field to comment on an object, at the bottom edge of its panel. */
export function ObjectActivityComposer(
    properties: ObjectActivityProperties & {
        /** The object's activity. */
        readonly activity: ObjectActivityState;
    },
): JSX.Element {
    return (
        <div {...style.attrs(styles.composer)}>
            <ActivityComposer onComment={properties.activity.send}>
                <ObjectMentionMenu
                    object={properties.object}
                    scope={properties.row.scope}
                    id={properties.row.id}
                />
            </ActivityComposer>
        </div>
    );
}

/** Render a thread or a session of changes of one object's activity. */
export function ObjectActivityEntry(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's activity. */
    readonly activity: ObjectActivityState;
    /** The entry. */
    readonly entry: ObjectActivityEntry;
}): JSX.Element {
    // follow each kind's row, so an unchanged row draws once
    const thread = createMemo(() =>
        properties.entry.kind === "thread" ? properties.entry.row : undefined,
    );
    const session = createMemo(() =>
        properties.entry.kind === "session" ? properties.entry.row : undefined,
    );

    return (
        <>
            {/* Thread of comments */}
            <Show when={thread()}>
                {(row) => <ActivityThread first={row().first} replies={row().replies} />}
            </Show>

            {/* Session of changes */}
            <Show when={session()}>
                {(row) => (
                    <ActivitySession
                        object={properties.object}
                        session={row()}
                        properties={properties.activity.properties()}
                    />
                )}
            </Show>
        </>
    );
}

/** Provide the threads of one object's activity, quoting its text once a thread selects some. */
export function ObjectActivityProvider(
    properties: ObjectActivityProperties & {
        /** The object's activity. */
        readonly activity: ObjectActivityState;
        /** The timeline. */
        readonly children: JSX.Element;
    },
): JSX.Element {
    // offer mentions in every reply
    const mentions = () => (
        <ObjectMentionMenu
            object={properties.object}
            scope={properties.row.scope}
            id={properties.row.id}
        />
    );

    return (
        <ActivityMentionMenuContext value={mentions}>
            <ObjectReactionProvider object={comment} ids={properties.activity.comments()}>
                <Show
                    when={properties.activity.isQuoting()}
                    fallback={
                        <ActivityThreadsContext value={properties.activity.threads}>
                            {properties.children}
                        </ActivityThreadsContext>
                    }
                >
                    <ObjectActivityQuotes
                        object={properties.object}
                        row={properties.row}
                        threads={properties.activity.threads}
                    >
                        {properties.children}
                    </ObjectActivityQuotes>
                </Show>
            </ObjectReactionProvider>
        </ActivityMentionMenuContext>
    );
}

/** Provide the threads with their quotes from the object's text fields. */
function ObjectActivityQuotes(
    properties: ObjectActivityProperties & {
        /** The threads to quote. */
        readonly threads: ObjectActivityThreads;
        /** The activity that quotes them. */
        readonly children: JSX.Element;
    },
): JSX.Element {
    // follow each text field of the type, read again after each change
    const { object, row } = untrack(() => ({ object: properties.object, row: properties.row }));
    const texts = object.text.map((field) => {
        // open the field
        const buffer = useTextField(object, row.id, field, { scope: () => properties.row.scope });

        // follow the latest text of each opened buffer
        const [rope, setRope] = createSignal<TextRope | undefined>(undefined, {
            ownedWrite: true,
            equals: false,
        });
        createEffect(buffer, (opened) => {
            const stopping = new AbortController();
            TaskGroup.detached(stopping.signal).run(async (signal) => {
                for await (const each of opened.watch(signal)) {
                    setRope(each);
                }
            });

            return () => stopping.abort();
        });

        return { field, rope };
    });

    // quote a selection's words once its text opens
    const read = (selection: TextSelection): string | undefined => {
        // find the field's latest text
        const rope = texts.find((each) => each.field === selection.field)?.rope();
        if (rope === undefined) {
            return undefined;
        }

        // take the visible text between the edges, inline nodes left out
        const edges = [rope.offset(selection.anchor), rope.offset(selection.head)];
        const words = rope
            .read()
            .text()
            .slice(Math.min(...edges), Math.max(...edges))
            .replaceAll(NODE_CHARACTER, "")
            .trim();

        return words === "" ? undefined : words;
    };

    // quote through the same threads
    const threads = untrack(() => properties.threads.quoting(read));

    return <ActivityThreadsContext value={threads}>{properties.children}</ActivityThreadsContext>;
}

/** An object's threads, answered through the comment type's methods. */
export class ObjectActivityThreads implements ActivityThreads {
    /** The client of comments. */
    readonly #client: ObjectClient<{ readonly comment: typeof comment }>;
    /** The actions that report a refusal. */
    readonly #actions: ActionRegistry;
    /** Whether the object takes comments now. */
    readonly #isCommentable: Accessor<boolean>;
    /** The object the person points at in the entry, such as a thread under the caret. */
    readonly #focused: Accessor<ObjectReference | null>;
    /** Read a selection's words. */
    readonly #quote: (selection: TextSelection) => string | undefined;

    /** Answer threads through a client and report refusals to actions. */
    constructor(
        client: ObjectClient<{ readonly comment: typeof comment }>,
        actions: ActionRegistry,
        isCommentable: Accessor<boolean>,
        focused: Accessor<ObjectReference | null>,
        quote: (selection: TextSelection) => string | undefined,
    ) {
        // set the client and actions the verbs answer through
        this.#client = client;
        this.#actions = actions;
        this.#isCommentable = isCommentable;
        this.#focused = focused;
        this.#quote = quote;
    }

    /** Answer the same threads, quoting through another reader. */
    quoting(quote: (selection: TextSelection) => string | undefined): ObjectActivityThreads {
        return new ObjectActivityThreads(
            this.#client,
            this.#actions,
            this.#isCommentable,
            this.#focused,
            quote,
        );
    }

    /** Report whether the person points at a comment, such as with the caret in its text. */
    isFocused(row: ActivityCommentRow): boolean {
        return this.#focused()?.id === row.id;
    }

    /** Read a selection's current words, absent while unknown. */
    quote(selection: TextSelection): string | undefined {
        return this.#quote(selection);
    }

    /** Report whether the threads take replies and resolutions now. */
    isAnswerable(): boolean {
        return this.#isCommentable();
    }

    /** Reply in a thread, failing on a refusal. */
    async reply(first: ActivityCommentRow, body: readonly TextSpan[]): Promise<void> {
        try {
            await this.#client.comment.reply({
                ...comment.in(first.scope),
                id: first.id,
                body: [...body],
            });
        } catch (error) {
            this.#report("reply", error);
            throw error;
        }
    }

    /** Resolve an open thread. */
    resolve(first: ActivityCommentRow): void {
        const call = this.#client.comment.resolve({ ...comment.in(first.scope), id: first.id });
        void call.then(undefined, (error: unknown) => this.#report("resolve", error));
    }

    /** Reopen a resolved thread. */
    reopen(first: ActivityCommentRow): void {
        const call = this.#client.comment.reopen({ ...comment.in(first.scope), id: first.id });
        void call.then(undefined, (error: unknown) => this.#report("reopen", error));
    }

    /** Report a refused call through the person's failed actions. */
    #report(method: "reply" | "resolve" | "reopen", error: unknown): void {
        const change: ActionChange = {
            key: `comment-${method}`,
            message: (which) => comment.message(method, which, comment.amount(1)),
        };
        this.#actions.fail(change, error);
    }
}
