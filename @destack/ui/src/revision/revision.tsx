import { argument, type Message, t } from "@destack/locale";
import {
    type Field,
    type ObjectType,
    type Revision,
    revision,
    type RevisionLine,
    Reversion,
} from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { ObjectReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createMemo,
    handle,
    type JSX,
    LayoutCatalog,
    type LayoutQuery,
    LookupObject,
    omit,
    Show,
    untrack,
    useActions,
    useContext,
    useLocale,
    useObjectAppearance,
    useObjects,
} from "@destack/view";
import {
    ActivityChange,
    ActivityFieldLabel,
    ActivityFieldValue,
    type ActivitySessionRow,
} from "../activity/index.ts";
import { ActionButton } from "../action/index.ts";
import { ObjectTitle } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { ObjectLayoutContent, ObjectLayoutDisplay } from "../object-layout/index.ts";
import {
    ObjectListItem,
    ObjectListItemAvatar,
    ObjectListItemByline,
    ObjectListItemContent,
    ObjectListItemControl,
    ObjectListItemEnd,
    ObjectListItemLast,
    type ObjectListItemProperties,
    ObjectListItemSubtitle,
    ObjectListItemTitle,
} from "../object-list/index.ts";
import { useToastMaybe } from "../toast/index.ts";
import { revertRevisions } from "./action.ts";

/** The width of a time of the day, such as "12:30 PM", its 8 characters 7 pixels. */
const TIME = "3.5rem";

/** The width of a person's name, two words of 7 characters 7 pixels wide. */
const CALLER = "6.5rem";

/** The width of a list whose rows stack their values below the title. */
const STACKED = "@container object-list (width <= 28rem)";

/** The least width of a former title, one character 7 pixels wide and an ellipsis. */
const FORMER = "1.25rem";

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
    // leave the room to the change
    caller: { maxWidth: { default: CALLER, [STACKED]: "none" } },
    // read the object's icon and title as one
    title: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
        // leave the rest of the row to the change
        maxWidth: { default: "60%", [STACKED]: "none" },
    },
    // end a long title in an ellipsis
    words: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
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
    // stand on the row pointed at before its time, and in the row's menu under a finger
    undo: {
        position: "absolute",
        insetInlineEnd: `calc(${space.rowInset} + ${TIME})`,
        display: { default: "none", [media.hover]: "inline-flex" },
        opacity: {
            default: 1,
            ":is([role=row]:not(:hover):not(:focus-within) *)": 0,
        },
    },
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
                        row={(item) => properties.row?.(item) ?? <RevisionRow {...item} />}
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
            <span {...style.attrs(styles.words, styles.former)}>{properties.before}</span>
            <span {...style.attrs(styles.arrow)}>{" → "}</span>
            <span {...style.attrs(styles.words)}>{properties.after}</span>
        </span>
    );
}

/** Render a change's row: who changed which object and how, its undo, and when. */
export function RevisionRow(properties: ObjectListItemProperties<ActivitySessionRow>): JSX.Element {
    // read the changed object
    const objects = present(useContext(RevisionObjectsContext), "a list around a change");
    const item = () => properties.item;
    const changed = () => objects.of(item());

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

    // follow how it appears, with its icon as quiet as those of the other rows
    const shown = useObjectAppearance(reference);
    const appearance = () => {
        const found = shown();

        return found && omit(found, "color");
    };

    // read both titles of a change of the title alone
    const renamed = createMemo(
        (): RevisionTitles | undefined => {
            // read the one line of the change
            const object = changed();
            const fields = object === undefined ? {} : objects.properties(object.type);
            const [first, ...others] = object?.type.lines(item(), fields) ?? [];
            if (first === undefined || !("before" in first) || others.length > 0) {
                return undefined;
            }

            // read a title before and after
            const { field, before, after } = first;
            const isTitle = field === object?.type.presentation.title;
            const isWritten = typeof before === "string" && typeof after === "string";

            return isTitle && isWritten && before !== "" && after !== ""
                ? { before, after }
                : undefined;
        },
        { equals: (one, other) => one?.before === other?.before && one?.after === other?.after },
    );
    const value = (name: string) => ({
        object: revision,
        row: properties.item,
        name,
        properties: {},
    });

    return (
        <ObjectListItem {...properties}>
            <ObjectListItemControl />
            <ObjectListItemAvatar {...value("caller")} />
            <ObjectListItemContent>
                <ObjectListItemByline {...value("caller")} xstyle={styles.caller} />

                {/* Object */}
                <ObjectListItemTitle xstyle={styles.title}>
                    <ObjectIcon reference={reference()} appearance={appearance()} />
                    <span {...style.attrs(styles.words)}>
                        <Show when={renamed()} fallback={<ObjectTitle reference={reference()} />}>
                            {(titles) => <RevisionTitle {...titles()} />}
                        </Show>
                    </span>
                </ObjectListItemTitle>

                {/* Change */}
                <AsyncBoundary fallback={null}>
                    <Show when={changed()?.type}>
                        {(object) => (
                            <>
                                <Show when={renamed() === undefined}>
                                    <ObjectListItemSubtitle>
                                        <RevisionChange
                                            isTitled
                                            object={object()}
                                            properties={objects.properties(object())}
                                            row={properties.item}
                                        />
                                    </ObjectListItemSubtitle>
                                </Show>
                                <Show when={object().inverse(properties.item)}>
                                    <RevisionUndo>
                                        <ActionButton
                                            action={revertRevisions}
                                            given={{ items: [properties.item.id] }}
                                            isIconOnly
                                            size="sm"
                                            variant="ghost"
                                        />
                                    </RevisionUndo>
                                </Show>
                            </>
                        )}
                    </Show>
                </AsyncBoundary>
                <ObjectListItemLast {...value("endedAt")} />
            </ObjectListItemContent>
        </ObjectListItem>
    );
}

/** Render the place of the button that undoes a change, on the row pointed at. */
export function RevisionUndo(properties: {
    /** The button. */
    readonly children: JSX.Element;
    /** The styles of a row whose menu lacks the undo. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    return (
        <ObjectListItemEnd xstyle={[styles.undo, properties.xstyle]}>
            {properties.children}
        </ObjectListItemEnd>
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
                    <span {...style.attrs(styles.words)}>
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
