import { Caller } from "@destack/access";
import { t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    Comment,
    comment,
    type CommentSelection,
    NODE_CHARACTER,
    reaction,
    revision,
    type Field,
    type MethodOutput,
    type ObjectRow,
    type ObjectType,
    TextSpan,
    type TextLine,
    TextState,
    TextType,
    TextValue,
    tracked,
} from "@destack/object";
import { TaskGroup } from "@destack/environment";
import type { ObjectClient, Submission } from "@destack/object/client";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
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
    LookupObject,
    QueryStatus,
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
    useCommentDraft,
    type ActivityCommentRow,
    ActivityEntry,
    ActivityMentionMenuContext,
    ActivitySession,
    type ActivitySessionRow,
    ActivityThread,
    type ActivityThreadQuote,
    type ActivityThreadRow,
    type ActivityThreads,
    ActivityThreadsContext,
    ActivityTimeline,
} from "../activity/index.ts";
import { Loader } from "../loader/index.ts";
import { ObjectMentionMenu } from "../object-mention/index.ts";
import { SectionEmpty } from "../section/index.ts";

/** The styles of an object's activity. */
const styles = style.create({
    // stick the comment field to the panel's bottom edge
    end: {
        position: "sticky",
        insetBlockEnd: 0,
        // cover the entries that scroll behind and below it
        zIndex: 1,
        paddingBlockStart: space[2],
        backgroundColor: surfaces.ground,
        boxShadow: `0 ${space[4]} 0 ${surfaces.ground}`,
    },
    // scroll the panel's padding into view too
    margin: {
        scrollMarginBlockEnd: space[4],
    },
});

/** The properties of one object's activity. */
export interface ObjectActivityProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The selected objects in it, whose threads alone show, absent for the whole object. */
    readonly selected?: readonly ObjectReference[] | undefined;
    /** What else happened to the object, such as an app's own posts. */
    readonly others?: ObjectActivityOthers | undefined;
}

/** What an app adds to an object's activity beside its comments and changes. */
export interface ObjectActivityOthers {
    /** The entries. */
    readonly entries: Accessor<readonly ObjectActivityOther[]>;
    /** Whether the entries are whole. */
    readonly status: Accessor<QueryStatus>;
    /** Render the entry of a key, once for as long as it shows. */
    readonly render: (key: string) => JSX.Element;
}

/** An entry an app adds to an object's activity, such as a posted update. */
export interface ObjectActivityOther {
    /** Its key among the app's entries. */
    readonly key: string;
    /** When it happened, in milliseconds since the epoch. */
    readonly time: number;
}

/** Which entries of an object's activity show: all, or what people wrote. */
export type ObjectActivityFilter = "all" | "comments";

/** A thread, a session of changes or an app's entry in one object's activity. */
export type ObjectActivityEntry =
    | (ActivityEntry & { readonly kind: "thread"; readonly row: ActivityThreadRow })
    | (ActivityEntry & { readonly kind: "session"; readonly row: ActivitySessionRow })
    | (ActivityEntry & { readonly kind: "other"; readonly row: ObjectActivityOther });

/** One object's activity: its entries, its threads and the verb to comment. */
export interface ObjectActivityState {
    /** The entries the filter shows, oldest first. */
    readonly entries: Accessor<readonly ObjectActivityEntry[]>;
    /** Whether the entries are whole. */
    readonly status: Accessor<QueryStatus>;
    /** Which entries show. */
    readonly filter: Accessor<ObjectActivityFilter>;
    /** Show other entries. */
    readonly setFilter: (filter: ObjectActivityFilter) => void;
    /** Whether there are entries to filter, of a type with both comments and changes. */
    readonly isFilterable: Accessor<boolean>;
    /** The fields of the type's properties, as queries name them. */
    readonly properties: Accessor<Readonly<Record<string, Field>>>;
    /** The key of the entry the person just added, which the list scrolls to. */
    readonly newEntry: Accessor<string | undefined>;
    /** Whether a thread quotes the object's text. */
    readonly isQuoting: Accessor<boolean>;
    /** Whether the person may comment on the object now. */
    readonly isCommentable: Accessor<boolean>;
    /** Render an app's entry of a key. */
    readonly renderOther: (key: string) => JSX.Element;
    /** The threads, answered through the comment type's methods. */
    readonly threads: ObjectActivityThreads;
    /** Comment on the object. */
    readonly send: (body: readonly TextSpan[]) => Promise<void>;
}

/** Follow one object's comments and sessions of changes, and comment on it. */
export function useObjectActivity(properties: ObjectActivityProperties): ObjectActivityState {
    // follow the object's comments and change sessions, oldest first
    const client = useClient({ comment, reaction, revision });
    const id = createMemo(() => properties.row.id);
    const parent = () => ({
        packageId: properties.object.package.id,
        type: properties.object.name,
        id: id(),
    });
    const ofObject = () => ({ parent: parent() });
    const comments = useQuery(() =>
        client.comment.findMany({
            where: ofObject(),
            orderBy: { createdAt: "asc" },
            with: { reactions: { orderBy: { createdAt: "asc" } } },
        }),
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

    // list the threads on the selected objects, if any are given
    const shown = () => {
        const { selected } = properties;

        return selected === undefined
            ? threadRows()
            : threadRows().filter(({ first }) => isOn(first.selection, selected));
    };

    // list the sessions of the whole object, skipping a creation by an app
    const isWhole = () => properties.selected === undefined;
    const changes = () =>
        isWhole()
            ? sessions().filter(
                  ({ kind, caller }) =>
                      kind !== "create" || !Caller.isSoftware({ subject: caller }),
              )
            : [];
    const others = () => (isWhole() ? (properties.others?.entries() ?? []) : []);

    // place each thread at its first comment, and each session at its start
    const all = createMemo(() =>
        ActivityEntry.order<ObjectActivityEntry>([
            ...shown().map((row) => ({
                kind: "thread" as const,
                key: threadKey(row.first.id),
                time: row.first.createdAt,
                row,
            })),
            ...changes().map((row) => ({
                kind: "session" as const,
                key: `session ${row.id}`,
                time: row.startedAt,
                row,
            })),
            ...others().map((row) => ({
                kind: "other" as const,
                key: `other ${row.key}`,
                time: row.time,
                row,
            })),
        ]),
    );

    // filter the entries of a type with both comments and changes, once there are some
    const [chosen, setFilter] = createSignal<ObjectActivityFilter>("all");
    const isFilterable = () => {
        const { object } = properties;

        return isWhole() && object.attaches(comment) && object.has(tracked) && all().length > 0;
    };
    const filter = () => (isFilterable() ? chosen() : "all");
    const entries = createMemo(() =>
        filter() === "all" ? all() : all().filter((entry) => entry.kind !== "session"),
    );

    // join whether each query is whole
    const status = () =>
        QueryStatus.join([
            comments.status(),
            ...(isWhole() ? [sessions.status(), properties.others?.status() ?? "complete"] : []),
        ]);

    // name the changes of the type's properties, as its catalog reads them
    const catalog = createMemo(() => new LayoutCatalog(properties.object));

    // quote points and objects, and leave text to a reader that opens it
    const host = () => ({ type: properties.object, row: properties.row });
    const threads = useObjectThreads(host, (selection) => {
        // quote the objects beside those whose threads show
        if (selection.kind === "objects") {
            const { selected = [] } = properties;
            const objects = selection.objects.filter(
                (each) => !selected.some((own) => ObjectReference.isSame(own, each)),
            );

            return objects.length === 0 ? undefined : { kind: "passage", words: "", objects };
        }

        // quote a point as it is
        return selection.kind === "point" ? selection : undefined;
    });

    // comment on the object, or on the selected objects in it
    const [newEntry, setNewEntry] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const send = async (body: readonly TextSpan[]): Promise<void> => {
        // send the comment
        const { selected } = properties;
        const submission = threads.start(
            body,
            selected === undefined ? undefined : { kind: "objects", objects: selected },
        );

        // show its entry at once, then wait for its home
        const row = await submission.predicted;
        setNewEntry(threadKey(row.id));
        await submission;
    };

    return {
        entries,
        status,
        filter,
        setFilter,
        isFilterable,
        properties: () => catalog().properties(),
        renderOther: (key) => properties.others?.render(key),
        isQuoting: createMemo(() => comments().some(({ selection }) => Comment.isText(selection))),
        isCommentable: () => threads.isAnswerable(),
        threads,
        newEntry,
        send,
    };
}

/** Write the key of a thread's entry from its first comment. */
function threadKey(id: string): string {
    return `thread ${id}`;
}

/** Follow whether the person may comment on an object: its type and phase let them. */
export function useCommentable(host: Accessor<LookupObject | undefined>): Accessor<boolean> {
    // read whether the person may comment
    const { clock } = useEnvironment();
    const commenting = useAction(() => {
        const object = host();

        return object?.type.attaches(comment) === true
            ? {
                  action: comment.action("create"),
                  given: { parent: LookupObject.reference(object) },
                  isFollowed: false,
              }
            : undefined;
    });

    // refuse while the object's phase refuses changes
    return () => {
        const object = host();

        return (
            object !== undefined &&
            object.type.attaches(comment) &&
            commenting.isPermitted() === true &&
            !object.type.lifecycle.isLocked(object.row, clock.now())
        );
    };
}

/** Start and answer the threads on an object, quoting nothing by default. */
export function useObjectThreads(
    host: Accessor<LookupObject>,
    quote: (selection: CommentSelection) => ActivityThreadQuote | undefined = () => undefined,
): ObjectActivityThreads {
    // act for the person, on the thread they point at
    const client = useClient({ comment });
    const actions = useActions();
    const { focused } = useSelection();

    return new ObjectActivityThreads(client, actions, host, useCommentable(host), focused, quote);
}

/** Report whether a thread comments on some of the selected objects. */
function isOn(selection: CommentSelection | null, selected: readonly ObjectReference[]): boolean {
    return (
        selection?.kind === "objects" &&
        selection.objects.some((object) =>
            selected.some((each) => ObjectReference.isSame(each, object)),
        )
    );
}

/** Render one object's comments and changes, then a field to comment while it takes changes. */
export function ObjectActivity(properties: ObjectActivityProperties): JSX.Element {
    const activity = useObjectActivity(properties);

    return (
        <ObjectActivityTimeline
            object={properties.object}
            row={properties.row}
            selected={properties.selected}
            activity={activity}
        />
    );
}

/** Render the entries of a followed activity, or that none came yet, and its comment field. */
export function ObjectActivityTimeline(
    properties: Omit<ObjectActivityProperties, "others"> & {
        /** The object's activity. */
        readonly activity: ObjectActivityState;
    },
): JSX.Element {
    // name comments where no changes show
    const locale = useLocale();
    const isEmpty = () => properties.activity.entries().length === 0;
    const isWithoutChanges = () =>
        properties.selected !== undefined || properties.activity.filter() === "comments";

    return (
        <AsyncBoundary fallback={<Loader />}>
            {/* Comments and changes */}
            <Show when={!isEmpty()}>
                <Activity aria-label={locale().render(t.context("title")`Activity`)}>
                    <ObjectActivityProvider
                        object={properties.object}
                        row={properties.row}
                        activity={properties.activity}
                    >
                        <ActivityTimeline>
                            <For each={properties.activity.entries()} keyed={(entry) => entry.key}>
                                {(entry) => (
                                    <ObjectActivityEntry
                                        object={properties.object}
                                        activity={properties.activity}
                                        entry={entry()}
                                    />
                                )}
                            </For>
                        </ActivityTimeline>
                    </ObjectActivityProvider>
                </Activity>
            </Show>

            {/* None yet */}
            <Show when={isEmpty()}>
                <SectionEmpty status={properties.activity.status()}>
                    {isWithoutChanges()
                        ? locale().render(t`No comments yet`)
                        : locale().render(t`No activity yet`)}
                </SectionEmpty>
            </Show>

            {/* Comment field */}
            <Show when={properties.activity.isCommentable()}>
                <div {...style.attrs(styles.end)}>
                    <ObjectActivityComposer
                        object={properties.object}
                        row={properties.row}
                        activity={properties.activity}
                    />
                </div>
                <ObjectActivityEnd activity={properties.activity} />
            </Show>
        </AsyncBoundary>
    );
}

/** Render the field to comment on an object, with the person's draft. */
function ObjectActivityComposer(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The object's activity. */
    readonly activity: ObjectActivityState;
}): JSX.Element {
    const draft = useCommentDraft(() =>
        properties.object.reference(properties.row.scope, properties.row.id),
    );

    return (
        <ActivityComposer draft={draft} onComment={properties.activity.send}>
            <ObjectMentionMenu
                object={properties.object}
                scope={properties.row.scope}
                id={properties.row.id}
            />
        </ActivityComposer>
    );
}

/** Render the end of an activity, which scrolls into view with each comment the person sends. */
function ObjectActivityEnd(properties: {
    /** The object's activity. */
    readonly activity: ObjectActivityState;
}): JSX.Element {
    // follow the comment once its entry shows
    const shown = createMemo(() => {
        const key = properties.activity.newEntry();

        return properties.activity.entries().find((entry) => entry.key === key)?.key;
    });

    // scroll to it, just above the comment field
    const [end, setEnd] = createSignal<HTMLElement>();
    createEffect(shown, (key) => {
        if (key !== undefined) {
            untrack(end)?.scrollIntoView({ block: "nearest" });
        }
    });

    return <div ref={setEnd} {...style.attrs(styles.margin)} />;
}

/** Render an entry of one object's activity. */
function ObjectActivityEntry(properties: {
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
    const other = createMemo(() =>
        properties.entry.kind === "other" ? properties.entry.row.key : undefined,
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

            {/* Entry of an app */}
            <Show when={other()} keyed>
                {(key) => properties.activity.renderOther(key)}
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
    return (
        <ObjectThreadProvider
            object={properties.object}
            row={properties.row}
            threads={properties.activity.threads}
        >
            <Show when={properties.activity.isQuoting()} fallback={properties.children}>
                <ObjectActivityQuotes
                    object={properties.object}
                    row={properties.row}
                    threads={properties.activity.threads}
                >
                    {properties.children}
                </ObjectActivityQuotes>
            </Show>
        </ObjectThreadProvider>
    );
}

/** Provide the threads on an object with its mentions. */
export function ObjectThreadProvider(
    properties: Pick<ObjectActivityProperties, "object" | "row"> & {
        /** The threads. */
        readonly threads: ActivityThreads;
        /** What shows them. */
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
            <ActivityThreadsContext value={properties.threads}>
                {properties.children}
            </ActivityThreadsContext>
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
        const [state, setState] = createSignal<TextState | undefined>(undefined, {
            ownedWrite: true,
            equals: false,
        });
        createEffect(buffer, (opened) => {
            // signal the text again after each change
            const read = new TextState(opened);
            const stopping = new AbortController();
            TaskGroup.detached(stopping.signal).run(async (signal) => {
                const ropes = opened.watch(signal)[Symbol.asyncIterator]();
                while ((await ropes.next()).done !== true) {
                    setState(read);
                }
            });

            return () => stopping.abort();
        });

        return { field, state };
    });

    // quote a selection once its text opens
    const read = (selection: CommentSelection): ActivityThreadQuote | undefined => {
        // quote objects and points as the threads do
        if (!Comment.isText(selection)) {
            return properties.threads.quote(selection);
        }

        // find the field's latest text
        const state = texts.find((each) => each.field === selection.field)?.state();
        if (state === undefined) {
            return undefined;
        }

        // read the words between the edges, or those of each block or cell, without inline nodes
        const { kind } = selection;
        const range = {
            anchor: state.offset(selection.anchor),
            head: state.offset(selection.head),
            kind,
        };
        const lines = state.covered(range);
        const edges = [range.anchor, range.head];
        const passages =
            kind === "text"
                ? [TextSpan.plain(state.slice(Math.min(...edges), Math.max(...edges)))]
                : lines.map(wordsOf);
        const words = passages.map((each) => each.replaceAll(NODE_CHARACTER, "").trim());

        // read the embedded objects, such as uploaded images
        const objects = lines
            .filter(({ type }) => type === TextType.embed.name)
            .map(({ value }) => TextValue.embed.parse(value).object);
        const quoted = words.filter((each) => each !== "").join(" ");

        return quoted === "" && objects.length === 0
            ? undefined
            : { kind: "passage", words: quoted, objects };
    };

    // quote through the same threads
    const threads = untrack(() => properties.threads.quoting(read));

    return <ActivityThreadsContext value={threads}>{properties.children}</ActivityThreadsContext>;
}

/** Read the words of a block or a cell: its text, a web picture's description or an address. */
function wordsOf({ type, value, spans }: TextLine): string {
    // describe a picture from the web by its text, else by its address
    if (type === TextType.image.name) {
        const { source, alternative } = TextValue.image.parse(value);

        return alternative === "" ? source : alternative;
    }
    // read a bookmark's address
    else if (type === TextType.bookmark.name) {
        return TextValue.bookmark.parse(value).href;
    }

    return TextSpan.plain(spans);
}

/** An object's threads, answered through the comment type's methods. */
export class ObjectActivityThreads implements ActivityThreads {
    /** The client of comments. */
    readonly #client: ObjectClient<{ readonly comment: typeof comment }>;
    /** The actions that resolve a thread and report a refusal. */
    readonly #actions: ActionRegistry;
    /** The object. */
    readonly #host: Accessor<LookupObject>;
    /** Whether the person may comment on it now. */
    readonly #isCommentable: Accessor<boolean>;
    /** The object the person points at in the entry, such as a thread under the caret. */
    readonly #focused: Accessor<ObjectReference | null>;
    /** Read what a selection has now. */
    readonly #quote: (selection: CommentSelection) => ActivityThreadQuote | undefined;

    /** Answer threads through a client and report refusals to actions. */
    constructor(
        client: ObjectClient<{ readonly comment: typeof comment }>,
        actions: ActionRegistry,
        host: Accessor<LookupObject>,
        isCommentable: Accessor<boolean>,
        focused: Accessor<ObjectReference | null>,
        quote: (selection: CommentSelection) => ActivityThreadQuote | undefined,
    ) {
        // set the client and actions the verbs answer through
        this.#client = client;
        this.#actions = actions;
        this.#host = host;
        this.#isCommentable = isCommentable;
        this.#focused = focused;
        this.#quote = quote;
    }

    /** Answer the same threads, quoting through another reader. */
    quoting(
        quote: (selection: CommentSelection) => ActivityThreadQuote | undefined,
    ): ObjectActivityThreads {
        return new ObjectActivityThreads(
            this.#client,
            this.#actions,
            this.#host,
            this.#isCommentable,
            this.#focused,
            quote,
        );
    }

    /** Report whether the person points at a comment, such as with the caret in its text. */
    isFocused(row: ActivityCommentRow): boolean {
        return this.#focused()?.id === row.id;
    }

    /** Read what a selection has now, absent while unknown. */
    quote(selection: CommentSelection): ActivityThreadQuote | undefined {
        return this.#quote(selection);
    }

    /** Report whether the threads take replies and resolutions now. */
    isAnswerable(): boolean {
        return this.#isCommentable();
    }

    /** Start a thread on a selection, on the whole object without one, reporting a refusal. */
    start(
        body: readonly TextSpan[],
        selection?: CommentSelection,
    ): Submission<MethodOutput<typeof comment, "create">> {
        // send the first comment
        const { scope, packageId, type, id } = LookupObject.reference(untrack(this.#host));
        const submission = this.#client.comment.create({
            ...comment.in(scope),
            parent: { packageId, type, id },
            body: [...body],
            ...(selection === undefined ? {} : { selection }),
        });

        // report its refusal
        void submission.then(undefined, (error: unknown) => this.#report("create", error));

        return submission;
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
        this.#actions.start(comment.action("resolve"), null, {
            id: comment.reference(first.scope, first.id),
        });
    }

    /** Reopen a resolved thread. */
    reopen(first: ActivityCommentRow): void {
        this.#actions.start(comment.action("reopen"), null, {
            id: comment.reference(first.scope, first.id),
        });
    }

    /** Report a refused call through the person's failed actions. */
    #report(method: "create" | "reply", error: unknown): void {
        const change: ActionChange = {
            key: `comment-${method}`,
            message: (which) => comment.message(method, which, comment.amount(1)),
        };
        this.#actions.fail(change, error);
    }
}
