import { principal } from "@destack/access";
import { argument, type Message, t } from "@destack/locale";
import {
    type Field,
    type ObjectType,
    Revision,
    type RevisionAct,
    type RevisionLine,
    Reversion,
} from "@destack/object";
import { JsonValue, present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { ObjectReference } from "@destack/sync";
import { transition } from "@destack/theme/motion";
import { text, truncate } from "@destack/theme/text";
import { color, icon, size, space, swatch } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createMemo,
    handle,
    type JSX,
    LayoutCatalog,
    type LayoutQuery,
    LookupObject,
    Match,
    omit,
    Show,
    Switch,
    untrack,
    useActions,
    useContext,
    useLocale,
    useObjectAppearance,
    useObjects,
    useObjectType,
} from "@destack/view";
import {
    ActivityChange,
    ActivityFieldLabel,
    ActivityFieldValue,
    type ActivitySessionRow,
} from "../activity/index.ts";
import { ActionButton } from "../action/index.ts";
import { ObjectTitle, SubjectAvatar, SubjectTitle } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { ObjectLayoutContent, ObjectLayoutDisplay } from "../object-layout/index.ts";
import {
    ObjectListItem,
    ObjectListItemIcon,
    type ObjectListItemProperties,
    ObjectListItemTitle,
} from "../object-list/index.ts";
import { useToastMaybe } from "../toast/index.ts";
import { revertRevisions } from "./action.ts";

/** The width of what a change did, "Zurückgeholt" its 12 characters 7 pixels. */
const WORD = "5.5rem";

/** The width of a person's avatar and name, two words of 7 characters 7 pixels wide. */
const CALLER = "7.5rem";

/** The size of the undo of a deletion under a finger, as a control in a bar. */
const TOUCH = "40px";

/** The width of a time of the day, such as "12:30 PM", its 8 characters 7 pixels. */
const TIME = "3.5rem";

/** The width of a list whose rows show a person as an avatar alone. */
const NARROW = "@container object-list (width <= 32rem)";

/** The least width of a former title, one character 7 pixels wide and an ellipsis. */
const FORMER = "1.25rem";

/** The word for what a change did. */
const ACTS: { readonly [Act in RevisionAct]: Message } = {
    created: t.context("label")`Created`,
    edited: t.context("label")`Edited`,
    deleted: t.context("label")`Deleted`,
    archived: t.context("label")`Archived`,
    unarchived: t.context("label")`Unarchived`,
    restored: t.context("label")`Restored`,
    shared: t.context("label")`Shared`,
    unshared: t.context("label")`Unshared`,
    joined: t.context("label")`Joined`,
    left: t.context("label")`Left`,
};

/** What the color of a word says, for what a person looks for alone. */
const TONES: { readonly [Act in RevisionAct]?: "negative" | "positive" } = {
    deleted: "negative",
    restored: "positive",
};

/** The words of a change of a whole object, by kind. */
const CHANGES: { readonly [Kind in RevisionLine["kind"]]?: Message } = {
    create: t.context("label")`Created`,
    update: t.context("label")`Edited`,
    revert: t.context("label")`Restored an earlier version`,
    delete: t.context("label")`Moved to trash`,
    restore: t.context("label")`Restored from trash`,
    archive: t.context("label")`Archived`,
    unarchive: t.context("label")`Unarchived`,
    grant: t.context("label")`Shared with ${argument("subject")} as ${argument("role")}`,
    role: t.context(
        "label",
    )`${argument("subject")} from ${argument("before")} to ${argument("after")}`,
    revoke: t.context("label")`Stopped sharing with ${argument("subject")}`,
    joined: t.context("label")`Joined as ${argument("role")}`,
    left: t.context("label")`Left as ${argument("role")}`,
};

/** The width of a list whose rows write a change after the title of its object. */
const ROW = "@container object-list (width > 28rem)";

/** The styles of a change's row. */
const styles = style.create({
    layout: { display: "contents" },
    // line up what each change did
    word: { flexShrink: 0, width: WORD, whiteSpace: "nowrap", color: color.mutedForeground },
    negative: { color: swatch.destructiveText },
    positive: { color: swatch.greenText },
    // line up the persons, by their avatars alone where the list is narrow
    caller: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
        width: { default: CALLER, [NARROW]: icon.base },
        whiteSpace: "nowrap",
    },
    name: { display: { default: "block", [NARROW]: "none" } },
    // end a time at the row's edge
    time: {
        flexShrink: 0,
        minWidth: TIME,
        textAlign: "end",
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
    },
    // end a long title in an ellipsis
    words: {
        minWidth: 0,
        whiteSpace: "inherit",
    },
    // cut the former title before the new one
    titles: { display: "flex", minWidth: 0, whiteSpace: "pre" },
    former: { flexShrink: 999, minWidth: FORMER, color: color.mutedForeground },
    arrow: { flexShrink: 0, color: color.mutedForeground },
    // wrap the change, but on one line of a wide list
    change: {
        display: "flex",
        flexWrap: { default: "wrap", [ROW]: "nowrap" },
        alignItems: "center",
        columnGap: space[1],
        minWidth: 0,
        color: color.mutedForeground,
        whiteSpace: { default: "normal", [ROW]: "nowrap" },
    },
    // align the count with the last line of the change
    field: { flexWrap: "nowrap", alignItems: "flex-end" },
    // end each long value in an ellipsis
    value: { whiteSpace: "nowrap" },
    count: { flexShrink: 0 },
    // show the button on the row pointed at, and in the row's menu under a finger
    undo: {
        [size[1]]: { default: null, [media.pointerCoarse]: TOUCH },
        // reach into the gaps beside it, so the words line up
        marginInline: { default: null, [media.pointerCoarse]: `calc(-1 * ${space.rowGap})` },
        display: { default: "none", [media.hover]: "inline-flex" },
        flexShrink: 0,
        opacity: {
            default: 1,
            ":is([role=row]:not(:hover):not(:focus-within) *)": 0,
        },
    },
    // show the button of a deletion always
    lasting: { display: "inline-flex", opacity: 1 },
});

/** Read the object a revision changed. */
function changedBy(row: Pick<Revision, "scope" | "parent">): ObjectReference {
    return { ...row.parent, scope: row.scope };
}

/** The objects that the changes in a list are of. */
interface RevisionObjects {
    /** Find the object a revision changed, absent until it is read. */
    readonly of: (row: ActivitySessionRow) => LookupObject | undefined;
    /** Read the fields of a type's properties, by name. */
    readonly properties: (type: ObjectType) => Readonly<Record<string, Field>>;
}

/** The objects of the list around a row, null outside one. */
const RevisionObjectsContext = createContext<RevisionObjects | null>(null);

/** Render changes as the layout of their query shows them, each with its undo. */
export function RevisionLayout(properties: {
    /** The revisions, by the layout shown. */
    readonly query: LayoutQuery<ActivitySessionRow>;
    /** Render a change's row, by its object's type where absent. */
    readonly row?: (item: ObjectListItemProperties<ActivitySessionRow>) => JSX.Element;
    /** Whether nobody can undo a change now, as in a space that is closed. */
    readonly isReadOnly?: boolean;
}): JSX.Element {
    // find the type of each changed object
    const query = untrack(() => properties.query);
    const rows = createMemo(() =>
        query.groups().flatMap((group) => group.leaves().flatMap((each) => each.rows)),
    );
    const found = useObjects(() => rows().map(changedBy));
    const objectsByKey = createMemo(
        () =>
            new Map(
                found().map((each) => [ObjectReference.key(LookupObject.reference(each)), each]),
            ),
    );
    const objectOf = (row: ActivitySessionRow): LookupObject | undefined =>
        objectsByKey().get(ObjectReference.key(changedBy(row)));

    // follow the properties of each type once
    const listedTypes = createMemo(() => [...new Set(found().map(({ type }) => type))], {
        equals: (one, other) =>
            one.length === other.length && one.every((type, index) => type === other[index]),
    });
    const catalogs = createMemo(
        () => new Map(listedTypes().map((type) => [type, new LayoutCatalog(type)])),
    );
    const objects: RevisionObjects = {
        of: objectOf,
        properties: (type) => catalogs().get(type)?.properties() ?? {},
    };

    // take back the rows, the newest first
    const actions = useActions();
    const locale = useLocale();
    const toaster = useToastMaybe();
    const rowsById = createMemo(
        () => new Map<string, ActivitySessionRow>(rows().map((row) => [row.id, row])),
    );
    const listed = (ids: readonly string[]) =>
        ids
            .flatMap((id) => rowsById().get(id) ?? [])
            .toSorted((one, other) => other.endedAt - one.endedAt);
    const revert = async (row: ActivitySessionRow, element: Element | null) => {
        // revert the revision alone
        const type = objectOf(row)?.type;
        if (type?.inverse(row) === undefined) {
            return;
        }
        const action = type.action("revert");
        const target = present(action.call, `the call of '${action.name}'`).target;
        const results = await actions.run(action, element, {
            of: row.id,
            ...(target === undefined ? {} : { [target]: [changedBy(row)] }),
        });

        // tell which fields a later change left
        const { left = [] } = Reversion.safeParse(results?.[0]).data ?? {};
        const fields = untrack(() => objects.properties(type));
        const labels = left.flatMap((name) => {
            const label = type.label(name) ?? fields[name]?.label;

            return label === undefined ? [] : [locale().render(label)];
        });
        if (labels.length > 0) {
            toaster?.show(
                locale().render(t`Not undone: ${argument("fields")}`, {
                    fields: locale().capitalize(locale().list(labels)),
                }),
                { id: `revision-${row.id}` },
            );
        }
    };
    const reverting = handle(revertRevisions, {
        run: async ({ element, values }) => {
            for (const row of untrack(() => listed(values.items))) {
                await revert(row, element);
            }
        },
        isEnabled: () => properties.isReadOnly !== true,
        accepts: ({ items = [] }) =>
            listed(items).some((row) => objectOf(row)?.type.inverse(row) !== undefined),
    });

    return (
        <RevisionObjectsContext value={objects}>
            <div data-slot="revision-layout" ref={reverting} {...style.attrs(styles.layout)}>
                <ObjectLayoutContent query={query}>
                    <ObjectLayoutDisplay
                        query={query}
                        row={(item) => properties.row?.(item) ?? <RevisionItem {...item} />}
                    />
                </ObjectLayoutContent>
            </div>
        </RevisionObjectsContext>
    );
}

/** The titles of an object around a change of its title alone. */
interface RevisionTitles {
    /** The title before. */
    readonly before: string;
    /** The title after. */
    readonly after: string;
}

/** Render a title before and after a change, the new one last to be cut. */
export function RevisionTitle(properties: RevisionTitles): JSX.Element {
    return (
        <span {...style.attrs(styles.titles)}>
            <span {...style.attrs(truncate, styles.words, styles.former)}>{properties.before}</span>
            <span {...style.attrs(styles.arrow)}>{" → "}</span>
            <span {...style.attrs(truncate, styles.words)}>{properties.after}</span>
        </span>
    );
}

/** Render a change's row: which object, what the change did, its undo, by whom, and when. */
export function RevisionItem(
    properties: ObjectListItemProperties<ActivitySessionRow> & {
        /** The title of an object whose type has none for a person, such as a setting's. */
        readonly heading?: string | undefined;
        /** The word for what it did, such as that an app is updated. */
        readonly act?: Message | undefined;
    },
): JSX.Element {
    // read the changed object
    const locale = useLocale();
    const objects = present(useContext(RevisionObjectsContext), "a list around a change");
    const changed = () => objects.of(properties.item);
    const act = () => Revision.act(properties.item);

    // offer the undo of a deletion while its object is in the trash
    const isUndoable = () => {
        const object = changed();
        const isPresent = JsonValue.isEmpty(object?.row["deletedAt"] ?? null);

        return (
            object?.type.inverse(properties.item) !== undefined &&
            !(act() === "deleted" && isPresent)
        );
    };

    // title one without a title by the object it is in, such as a comment by its task
    const reference = createMemo(
        () => {
            // find the object, and the one it is in
            const object = changed();
            const isTitled = object === undefined || object.type.presentation.title !== undefined;
            const parent = isTitled ? undefined : object.type.parentReference(object.row);

            return parent ?? changedBy(properties.item);
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );

    // follow how it appears
    const shown = useObjectAppearance(reference);

    return (
        <ObjectListItem {...omit(properties, "heading", "act")}>
            <ObjectListItemIcon>
                <ObjectIcon reference={reference()} appearance={shown()} />
            </ObjectListItemIcon>
            <ObjectListItemTitle>
                <AsyncBoundary fallback={null}>
                    <Switch fallback={<ObjectTitle reference={reference()} />}>
                        <Match when={properties.heading}>{(heading) => <>{heading()}</>}</Match>
                        <Match when={properties.item.removedAt !== null}>
                            <RemovedTitle row={properties.item} />
                        </Match>
                    </Switch>
                </AsyncBoundary>
            </ObjectListItemTitle>
            <AsyncBoundary fallback={null}>
                <Show when={isUndoable()}>
                    <RevisionUndo isLasting={act() === "deleted"}>
                        <ActionButton
                            action={revertRevisions}
                            given={{ items: [properties.item.id] }}
                            isIconOnly
                            size="sm"
                            variant="ghost"
                        />
                    </RevisionUndo>
                </Show>
            </AsyncBoundary>
            <RevisionWord tone={TONES[act()]}>
                {locale().render(properties.act ?? ACTS[act()])}
            </RevisionWord>
            <RevisionCaller row={properties.item} />
            <RevisionTime row={properties.item} />
        </ObjectListItem>
    );
}

/** Render an object that no longer exists by the last title a change of it has. */
function RemovedTitle(properties: {
    /** The change. */
    readonly row: ActivitySessionRow;
}): JSX.Element {
    // read the title from the field that its type declares
    const type = useObjectType(
        () => properties.row.parent,
        () => properties.row.scope,
    );
    const title = () => {
        // read the last value of the field
        const field = type().presentation.title;
        const last = field === undefined ? undefined : properties.row.fields[field];
        const written = last?.after ?? last?.before;

        return typeof written === "string" ? written : undefined;
    };

    return (
        <Show when={title()} fallback={<ObjectTitle reference={changedBy(properties.row)} />}>
            {(written) => <>{written()}</>}
        </Show>
    );
}

/** Render what a change did in one word, in color for what a person looks for. */
export function RevisionWord(properties: {
    /** The word. */
    readonly children: JSX.Element;
    /** What its color says, absent for the quiet one. */
    readonly tone?: "negative" | "positive" | undefined;
}): JSX.Element {
    return (
        <span
            data-slot="revision-word"
            {...style.attrs(
                text.sm,
                styles.word,
                properties.tone === "negative" && styles.negative,
                properties.tone === "positive" && styles.positive,
            )}
        >
            {properties.children}
        </span>
    );
}

/** Render who made a change, nobody for the space itself. */
export function RevisionCaller(properties: {
    /** The change. */
    readonly row: ActivitySessionRow;
}): JSX.Element {
    const caller = () => {
        const { caller: subject } = properties.row;

        return principal.space.is(subject) ? undefined : subject;
    };

    return (
        <span data-slot="revision-caller" {...style.attrs(text.sm, styles.caller)}>
            <Show when={caller()}>
                {(subject) => (
                    <>
                        <SubjectAvatar subject={subject()} size="xs" />
                        <span {...style.attrs(truncate, styles.words, styles.name)}>
                            <SubjectTitle subject={subject()} />
                        </span>
                    </>
                )}
            </Show>
        </span>
    );
}

/** Render the time of the day a change ended, at the end of its row. */
export function RevisionTime(properties: {
    /** The change. */
    readonly row: ActivitySessionRow;
}): JSX.Element {
    const locale = useLocale();

    return (
        <span data-slot="revision-time" {...style.attrs(text.sm, styles.time)}>
            {locale().date(properties.row.endedAt, { timeStyle: "short" })}
        </span>
    );
}

/** Render the place of the button that undoes a change, on the row pointed at. */
export function RevisionUndo(properties: {
    /** The button. */
    readonly children: JSX.Element;
    /** Whether the button shows without a pointer on the row. */
    readonly isLasting?: boolean;
}): JSX.Element {
    return (
        <span
            data-slot="revision-undo"
            {...style.attrs(
                styles.undo,
                transition.reveal,
                properties.isLasting === true && styles.lasting,
            )}
        >
            {properties.children}
        </span>
    );
}

/** Render what a revision did on one line: its first change, and how many others. */
export function RevisionChange(properties: {
    /** Whether the row has the object's title, which a first title does not repeat. */
    readonly isTitled?: boolean;
    /** The changed object's type. */
    readonly object: ObjectType;
    /** The fields of the type's properties. */
    readonly properties: Readonly<Record<string, Field>>;
    /** The revision. */
    readonly row: Parameters<ObjectType["lines"]>[0];
}): JSX.Element {
    // write its lines
    const locale = useLocale();
    const lines = () => properties.object.lines(properties.row, properties.properties);

    // take the first, a change of the whole object in its own words
    const line = (): RevisionLine => {
        // write a first title without its value, after the other changes
        const [listed, ...others] = lines();
        const isRepeated =
            properties.isTitled === true &&
            listed.kind === "set" &&
            listed.field === properties.object.presentation.title;
        const first = isRepeated
            ? (others[0] ?? { kind: "edited", message: listed.message, field: listed.field })
            : listed;

        // write a change of the whole object in its own words
        const words = CHANGES[first.kind];

        return words === undefined || "field" in first
            ? first
            : { ...first, message: { ...words, values: first.message.values } };
    };
    const field = () => {
        const shown = line();

        return "field" in shown ? shown : undefined;
    };

    return (
        <span
            data-slot="revision-change"
            {...style.attrs(text.sm, styles.change, field() !== undefined && styles.field)}
        >
            <Show
                when={field()}
                fallback={
                    <span {...style.attrs(truncate, styles.words)}>
                        <ActivityChange line={line()} />
                    </span>
                }
            >
                {(shown) => {
                    const change = () => ({
                        object: properties.object,
                        line: shown(),
                        properties: properties.properties,
                    });

                    return (
                        <ActivityFieldValue {...change()} xstyle={styles.value}>
                            <span {...style.attrs(styles.count)}>
                                <ActivityFieldLabel {...change()} />
                            </span>
                        </ActivityFieldValue>
                    );
                }}
            </Show>
            <Show when={lines().length > 1}>
                <span
                    {...style.attrs(styles.count)}
                >{`+${locale().number(lines().length - 1)}`}</span>
            </Show>
        </span>
    );
}
