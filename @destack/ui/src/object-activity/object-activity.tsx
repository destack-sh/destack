import { t } from "@destack/locale";
import {
    NODE_CHARACTER,
    revision,
    type ObjectRow,
    type ObjectType,
    type TextRope,
    type TextSelection,
} from "@destack/object";
import { comment, update } from "@destack/object";
import { TaskGroup } from "@destack/environment";
import type { ObjectClient } from "@destack/object/client";
import type { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    type ActionChange,
    type ActionRegistry,
    createEffect,
    createMemo,
    createSignal,
    type JSX,
    LayoutCatalog,
    Show,
    useClient,
    useEnvironment,
    useLocale,
    useActions,
    useQuery,
    useSelection,
    useTextField,
    untrack,
} from "@destack/view";
import {
    Activity,
    ActivityComposer,
    type ActivityCommentRow,
    type ActivityThreads,
    ActivityThreadsContext,
    ActivityTimeline,
} from "../activity/index.ts";
import { ActionButton } from "../action/index.ts";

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

/** Render one object's comments and changes, then a field to comment while it takes changes. */
export function ObjectActivity(properties: ObjectActivityProperties): JSX.Element {
    // follow the object's comments and change sessions, oldest first
    const locale = useLocale();
    const { clock } = useEnvironment();
    const client = useClient({ comment, revision, update });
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

    // follow its updates, posted where the type attaches them
    const isUpdated = () => properties.object.attaches(update);
    const updates = useQuery(() =>
        client.update.findMany({ where: ofObject(), orderBy: { createdAt: "asc" } }),
    );

    // name and draw the changes of the type's properties, as its catalog reads them
    const catalog = createMemo(() => new LayoutCatalog(properties.object));

    // take comments where the type does, while the object takes changes
    const isLocked = () => properties.object.lifecycle.isLocked(properties.row, clock.now());
    const isCommentable = () => properties.object.attaches(comment) && !isLocked();
    const actions = useActions();
    const selection = useSelection();
    const threads = new ObjectActivityThreads(
        client,
        actions,
        isCommentable,
        selection.focused,
        () => undefined,
    );
    const send = (words: string): void => {
        // report a refusal through the person's failed actions
        void client.comment
            .create({ parent: parent(), body: [{ text: words }] })
            .then(undefined, (error: unknown) => actions.fail(COMMENT_CHANGE, error));
    };

    // post an update where the type attaches them and the object is open
    const isPostable = () => isUpdated() && !isLocked();
    const posting = (variant: "ghost" | "outline") => (
        <ActionButton
            action={update.action("create", properties.object)}
            icon="megaphone"
            variant={variant}
            size="sm"
        />
    );

    // draw the comments and change sessions in one timeline
    const isQuoting = createMemo(() => comments().some((row) => row.selection !== null));
    const timeline = () => (
        <ActivityTimeline
            object={properties.object}
            comments={comments()}
            updates={updates()}
            sessions={sessions()}
            properties={catalog().properties()}
        />
    );

    return (
        <>
            <Activity aria-label={locale().render(t.context("title")`Activity`)}>
                {/* Comments and changes, quoting the text threads select once one does */}
                <Show
                    when={isQuoting()}
                    fallback={
                        <ActivityThreadsContext value={threads}>
                            {timeline()}
                        </ActivityThreadsContext>
                    }
                >
                    <ObjectActivityQuotes
                        object={properties.object}
                        row={properties.row}
                        threads={threads}
                    >
                        {timeline()}
                    </ObjectActivityQuotes>
                </Show>
            </Activity>
            {/* Comment, posting an update beside it where the type attaches them */}
            <Show
                when={isCommentable()}
                fallback={<Show when={isPostable()}>{posting("outline")}</Show>}
            >
                <ActivityComposer onComment={send}>
                    <Show when={isPostable()}>{posting("ghost")}</Show>
                </ActivityComposer>
            </Show>
        </>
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
class ObjectActivityThreads implements ActivityThreads {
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

    /** Report whether the person points at a thread, such as with the caret in its text. */
    isFocused(first: ActivityCommentRow): boolean {
        return this.#focused()?.id === first.id;
    }

    /** Read a selection's current words, absent while unknown. */
    quote(selection: TextSelection): string | undefined {
        return this.#quote(selection);
    }

    /** Report whether the threads take replies and resolutions now. */
    isAnswerable(): boolean {
        return this.#isCommentable();
    }

    /** Reply in a thread. */
    reply(first: ActivityCommentRow, words: string): void {
        this.#report(
            "reply",
            this.#client.comment.reply({
                ...comment.in(first.scope),
                id: first.id,
                body: [{ text: words }],
            }),
        );
    }

    /** Resolve an open thread. */
    resolve(first: ActivityCommentRow): void {
        this.#report(
            "resolve",
            this.#client.comment.resolve({ ...comment.in(first.scope), id: first.id }),
        );
    }

    /** Reopen a resolved thread. */
    reopen(first: ActivityCommentRow): void {
        this.#report(
            "reopen",
            this.#client.comment.reopen({ ...comment.in(first.scope), id: first.id }),
        );
    }

    /** Report a refused call through the person's failed actions. */
    #report(method: "reply" | "resolve" | "reopen", call: PromiseLike<unknown>): void {
        const change: ActionChange = {
            key: `comment-${method}`,
            message: (which) => comment.message(method, which, comment.amount(1)),
        };
        void call.then(undefined, (error: unknown) => this.#actions.fail(change, error));
    }
}
