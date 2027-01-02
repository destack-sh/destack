import type { IconName } from "@destack/icon";
import { installation } from "@destack/installation/object";
import { argument, type Message, t } from "@destack/locale";
import {
    type Field,
    type ObjectType,
    Revision,
    type RevisionAct,
    type RevisionLine,
    Reversion,
} from "@destack/object";
import { isSameList, JsonValue, present } from "@destack/schema";
import * as style from "@destack/style";
import type { SwatchName } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { ObjectReference, ObjectTypeReference, type Subject } from "@destack/sync";
import { transition } from "@destack/theme/motion";
import { text } from "@destack/theme/text";
import { color, icon, radius, size, space, swatch } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createMemo,
    createSignal,
    For,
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
    useAppearance,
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
import { AvatarGroup, ObjectTitle, SubjectAvatar, SubjectTitle } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Icon, IconTile } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import type { InstallationItem } from "../installation/index.ts";
import { ObjectChip, ObjectChipTrigger } from "../object-chip/index.ts";
import { ObjectLayoutContent, ObjectLayoutDisplay } from "../object-layout/index.ts";
import {
    ObjectListItem,
    ObjectListItemContent,
    ObjectListItemIcon,
    type ObjectListItemProperties,
    ObjectListItemSubtitle,
    ObjectListItemTitle,
} from "../object-list/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { useToastMaybe } from "../toast/index.ts";
import { ObjectFieldIcon } from "../value-field/index.ts";
import { revertRevisions } from "./action.ts";

/** The width of what a change did, "Zurückgeholt" its 12 characters 7 pixels. */
const WORD = "5.5rem";

/** The size of the undo of a deletion under a finger, as a control in a bar. */
const TOUCH = "40px";

/** The size of an emblem, the smallest that shows its details. */
const EMBLEM = "28px";

/** The width of a time of the day, such as "12:30 PM", its 8 characters 7 pixels. */
const TIME = "3.5rem";

/** The least width of a former title, one character 7 pixels wide and an ellipsis. */
const FORMER = "1.25rem";

/** The most objects that a row lists. */
const FEW_OBJECTS = 2;

/** The most people that a row shows. */
const FEW_PEOPLE = 3;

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

/** The signs of the changes that need no words. */
const SIGNS: {
    readonly [Act in RevisionAct]?: {
        /** The word that a screen reader says. */
        readonly title: Message;
        /** The icon. */
        readonly icon: IconName;
    };
} = {
    created: { icon: "plus", title: t.context("label")`Created` },
    edited: { icon: "pencil", title: t.context("label")`Edited` },
    deleted: { icon: "trash", title: t.context("label")`Moved to trash` },
    restored: { icon: "rotate-ccw", title: t.context("label")`Restored` },
    archived: { icon: "archive", title: t.context("label")`Archived` },
    unarchived: { icon: "archive-arrow-up", title: t.context("label")`Unarchived` },
};

/** The width of a list whose rows write a change after the title of its object. */
const ROW = "@container object-list (width > 28rem)";

/** The width of a list whose rows take several lines. */
const STACKED = "@container object-list (width <= 28rem)";

/** The styles of a change's row. */
const styles = style.create({
    layout: { display: "contents" },
    // line up what each change did
    word: { flexShrink: 0, width: WORD, whiteSpace: "nowrap", color: color.mutedForeground },
    negative: { color: swatch.destructiveText },
    positive: { color: swatch.greenText },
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
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    // cut the former title before the new one
    titles: { display: "flex", minWidth: 0, whiteSpace: "pre" },
    former: { flexShrink: 999, minWidth: FORMER, color: color.mutedForeground },
    arrow: { flexShrink: 0, color: color.mutedForeground },
    // extend the press area over the row
    press: {
        all: "unset",
        "::after": { content: "''", position: "absolute", inset: 0 },
    },
    // wrap the sentence in a narrow list
    event: { whiteSpace: { default: "normal", [ROW]: "nowrap" } },
    sign: {
        [icons.size]: icon.base,
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        verticalAlign: "bottom",
        blockSize: "1lh",
        color: color.mutedForeground,
    },
    object: {
        [icons.size]: icon.base,
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        maxWidth: "100%",
        minWidth: 0,
        verticalAlign: "bottom",
    },
    objects: { display: "flex", gap: space[3] },
    // wrap each part with its sign
    part: {
        display: "inline-block",
        maxWidth: "100%",
        marginInlineEnd: space[3],
        overflow: "hidden",
        verticalAlign: "bottom",
        whiteSpace: "nowrap",
    },
    placeholder: { width: "8rem", height: "0.75em" },
    fold: { display: "inline-flex", flexShrink: 0, color: color.mutedForeground },
    // center the person under the emblem
    caller: { display: "grid", placeItems: "center", flexShrink: 0, inlineSize: EMBLEM },
    emblem: {
        flexShrink: 0,
        inlineSize: EMBLEM,
        blockSize: EMBLEM,
        borderRadius: radius[3],
        overflow: "hidden",
        [icons.size]: EMBLEM,
    },
    // list the changes below the sentence
    run: {
        listStyle: "none",
        margin: 0,
        paddingBlock: `0 ${space[2]}`,
        paddingInline: space.rowInset,
    },
    entry: {
        display: "flex",
        alignItems: "center",
        gap: space.rowGap,
        minHeight: size[2],
    },
    link: { flexGrow: 1, minWidth: 0 },
    // line up with the titles above
    indent: { marginInlineStart: `calc(${EMBLEM} + ${space.rowGap})` },
    titled: {
        display: "flex",
        flexWrap: { default: null, [STACKED]: "wrap" },
        alignItems: "center",
        columnGap: space[2],
        minWidth: 0,
        whiteSpace: "nowrap",
    },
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
    // leave the name to its icon in a narrow list
    fieldName: {
        display: { default: null, [STACKED]: { default: null, ":not(:first-child)": "none" } },
    },
    label: {
        [icons.size]: icon.base,
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[1],
    },
    // show the button on the row pointed at, and in the row's menu under a finger
    undo: {
        [size[1]]: { default: null, [media.pointerCoarse]: TOUCH },
        // center the button under the avatars
        marginInline: {
            default: `calc((${icon.base} - ${size[1]}) / 2)`,
            [media.pointerCoarse]: `calc(-1 * ${space.rowGap})`,
        },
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

/** The styles that the rows of a history share. */
export const revisionStyles = style.create({
    // line up avatars and icons with the emblems
    mark: { gridTemplate: `${icon.base} / ${EMBLEM}` },
    // leave a gap between the emblems
    row: { minHeight: `calc(${EMBLEM} + ${space[2]})` },
});

/** Read the key of a run from its oldest change. */
function keyOf(run: RevisionRun): string {
    return present(run.at(-1), "the oldest change of a run").id;
}

/** Read the object a revision changed. */
function changedBy(row: Pick<Revision, "scope" | "parent">): ObjectReference {
    return { ...row.parent, scope: row.scope };
}

/** The emblem of a change. */
export interface RevisionMarkProperties {
    /** The icon of the emblem. */
    readonly icon: IconName;
    /** The hue of the emblem. */
    readonly color: SwatchName;
}

/** Render the emblem of a change on a tile. */
export function RevisionMark(properties: RevisionMarkProperties): JSX.Element {
    return (
        <IconTile color={properties.color} xstyle={styles.emblem}>
            <Emblem icon={properties.icon} />
        </IconTile>
    );
}

/** The state that the rows of a list share. */
interface RevisionListState {
    /** Find the object a revision changed, absent until it is read. */
    readonly of: (row: ActivitySessionRow) => LookupObject | undefined;
    /** Read the fields of a type's properties, by name. */
    readonly properties: (type: ObjectType) => Readonly<Record<string, Field>>;
    /** List the changes of the run that starts with a change. */
    readonly run: (row: ActivitySessionRow) => RevisionRun;
    /** Read the installation of a change, absent for a change of the space. */
    readonly installation: (row: ActivitySessionRow) => InstallationItem | undefined;
    /** Read the emblem of a change, absent for the person's avatar. */
    readonly mark: (row: ActivitySessionRow) => RevisionMarkProperties | undefined;
    /** Read what a change did, absent for a change in the words of its type. */
    readonly act: (row: ActivitySessionRow) => RevisionAct | undefined;
    /** Render the title of an object whose type has none, such as a setting. */
    readonly title: (row: ActivitySessionRow) => JSX.Element | undefined;
    /** Report whether a run is open. */
    readonly isOpen: (run: RevisionRun) => boolean;
    /** Open or close a run. */
    readonly toggle: (run: RevisionRun) => void;
}

/** The changes of one row, the newest first. */
type RevisionRun = readonly [ActivitySessionRow, ...ActivitySessionRow[]];

/** The list around a row, null outside one. */
const RevisionListContext = createContext<RevisionListState | null>(null);

/** Join the changes of each installation, and equal changes in a row. */
function joinRevisions(
    rows: readonly ActivitySessionRow[],
    { act, installation: installationOf }: Pick<RevisionListState, "act" | "installation">,
): readonly RevisionRun[] {
    const runs: [ActivitySessionRow, ...ActivitySessionRow[]][] = [];
    for (const row of rows) {
        // find the earlier changes of the same app
        const own = installationOf(row)?.packageId;
        const others =
            own === undefined
                ? undefined
                : runs.find(([first]) => installationOf(first)?.packageId === own);

        // compare another change with the one before it
        const last = runs.at(-1);
        const isSame =
            own === undefined &&
            last !== undefined &&
            act(row) !== undefined &&
            act(row) === act(last[0]) &&
            ObjectTypeReference.isSame(row.parent, last[0].parent) &&
            ObjectReference.isSame(row.caller, last[0].caller);

        // join the change, or start a run
        if (others !== undefined) {
            others.push(row);
        } else if (isSame) {
            last.push(row);
        } else {
            runs.push([row]);
        }
    }

    return runs;
}

/** Render changes as the layout of their query shows them, each with its undo. */
export function RevisionLayout(properties: {
    /** The revisions, by the layout shown. */
    readonly query: LayoutQuery<ActivitySessionRow>;
    /** Render a change's row, by its object's type where absent. */
    readonly row?: (item: ObjectListItemProperties<ActivitySessionRow>) => JSX.Element;
    /** Read what a change did, absent for a change in the words of its type. */
    readonly act?: (row: ActivitySessionRow) => RevisionAct | undefined;
    /** Render the title of an object whose type has none, such as a setting. */
    readonly title?: (row: ActivitySessionRow) => JSX.Element | undefined;
    /** Read the installation that joins a change with others, absent for a change of the space. */
    readonly installation?: (row: ActivitySessionRow) => InstallationItem | undefined;
    /** Read the emblem of a change, absent for the person's avatar. */
    readonly mark?: (row: ActivitySessionRow) => RevisionMarkProperties | undefined;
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
    const fieldsOf = (type: ObjectType) => catalogs().get(type)?.properties() ?? {};

    // join the changes of each day
    const act = (row: ActivitySessionRow) => {
        const own = properties.act === undefined ? Revision.act(row) : properties.act(row);

        return own === undefined || SIGNS[own] === undefined ? undefined : own;
    };
    const installationOf = (row: ActivitySessionRow) =>
        act(row) === undefined ? undefined : properties.installation?.(row);
    const runs = createMemo(
        () =>
            new Map(
                query
                    .groups()
                    .flatMap((group) => group.leaves())
                    .flatMap((group) =>
                        joinRevisions(group.rows, { act, installation: installationOf }),
                    )
                    .map((run) => [run[0].id, run]),
            ),
    );

    // list the single changes of the opened runs
    const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set(), { ownedWrite: true });
    const state: RevisionListState = {
        of: objectOf,
        properties: fieldsOf,
        run: (row) => runs().get(row.id) ?? [row],
        act,
        installation: installationOf,
        mark: (row) => properties.mark?.(row),
        title: (row) => properties.title?.(row),
        isOpen: (run) => opened().has(keyOf(run)),
        toggle: (run) => setOpened((keys) => keys.symmetricDifference(new Set([keyOf(run)]))),
    };

    // take back the rows, the newest first
    const actions = useActions();
    const locale = useLocale();
    const toaster = useToastMaybe();
    const rowsById = createMemo(
        () => new Map<string, ActivitySessionRow>(rows().map((row) => [row.id, row])),
    );
    const listed = (ids: readonly string[]) =>
        [...new Set(ids)]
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
        const fields = untrack(() => fieldsOf(type));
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
        <RevisionListContext value={state}>
            <div data-slot="revision-layout" ref={reverting} {...style.attrs(styles.layout)}>
                <ObjectLayoutContent query={query}>
                    <ObjectLayoutDisplay
                        query={query}
                        choose={(listing) => listing.filter((row) => runs().has(row.id))}
                        row={(item) => properties.row?.(item) ?? <RevisionItem {...item} />}
                    />
                </ObjectLayoutContent>
            </div>
        </RevisionListContext>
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

/** Render the row of a run. */
export function RevisionItem(
    properties: ObjectListItemProperties<ActivitySessionRow>,
): JSX.Element {
    const list = useRevisionList();

    return (
        <Show
            when={list.installation(properties.item)}
            fallback={<RevisionRunItem {...properties} />}
        >
            {(row) => <RevisionInstallationItem {...properties} installation={row()} />}
        </Show>
    );
}

/** Render the changes of an installation on a day. */
function RevisionInstallationItem(
    properties: ObjectListItemProperties<ActivitySessionRow> & {
        /** The installation. */
        readonly installation: InstallationItem;
    },
): JSX.Element {
    // group the objects by what was done to them
    const list = useRevisionList();
    const run = () => list.run(properties.item);
    const events = createMemo(
        () => {
            const objects = new Map(
                run()
                    .toReversed()
                    .map((row) => [
                        `${String(list.act(row))} ${ObjectReference.key(changedBy(row))}`,
                        row,
                    ]),
            );
            const alike = Map.groupBy(
                [...objects.values()].toReversed(),
                (row) => `${String(list.act(row))} ${ObjectTypeReference.key(row.parent)}`,
            );

            return [...alike.values()];
        },
        { equals: isSameRuns },
    );
    const people = createMemo(
        (): readonly Subject[] =>
            [
                ...new Map(
                    run().map(({ caller }) => [ObjectReference.key(caller), caller]),
                ).values(),
            ].slice(0, FEW_PEOPLE),
        { equals: isSameList },
    );
    const isOpen = () => list.isOpen(run());

    // describe a change that a sign does not cover
    const described = (row: ActivitySessionRow) => {
        // look for a changed field
        const object = list.of(row);
        const lines = object?.type.lines(row, list.properties(object.type)) ?? [];
        const hasValues = lines.some((line) => "field" in line);

        return list.act(row) === undefined || (list.act(row) === "edited" && hasValues)
            ? object
            : undefined;
    };
    const read = useAppearance(installation);
    const appearance = createMemo(() => read(properties.installation));
    const drawing = () => {
        const { icon: own } = appearance();

        return own !== undefined && "icon" in own ? own.icon : undefined;
    };

    return (
        <>
            <ObjectListItem {...omit(properties, "installation")} xstyle={revisionStyles.row}>
                <ObjectListItemIcon xstyle={revisionStyles.mark}>
                    <IconTile
                        color={appearance().color}
                        icon={appearance().icon}
                        xstyle={styles.emblem}
                    >
                        <Show when={drawing()} fallback={<Icon icon="package" />}>
                            {(own) => <Emblem icon={own()} />}
                        </Show>
                    </IconTile>
                </ObjectListItemIcon>
                <ObjectListItemContent>
                    {/* App */}
                    <ObjectListItemTitle>
                        <button
                            type="button"
                            aria-expanded={isOpen() ? "true" : "false"}
                            onClick={() => list.toggle(run())}
                            {...style.attrs(styles.press)}
                        >
                            {appearance().title}
                        </button>
                    </ObjectListItemTitle>

                    {/* What changed */}
                    <ObjectListItemSubtitle xstyle={styles.event}>
                        <For each={events()} keyed={false}>
                            {(rows) => (
                                <span {...style.attrs(styles.part)}>
                                    <RevisionEvent rows={rows()} />
                                </span>
                            )}
                        </For>
                    </ObjectListItemSubtitle>
                </ObjectListItemContent>
                <AvatarGroup size="xs">
                    <For each={people()} keyed={(subject) => ObjectReference.key(subject)}>
                        {(subject) => <SubjectAvatar subject={subject()} size="xs" />}
                    </For>
                </AvatarGroup>
                <RevisionTime row={properties.item} />
            </ObjectListItem>

            {/* Single changes */}
            <Show when={isOpen()}>
                <ul data-slot="revision-run" {...style.attrs(styles.run)}>
                    <For each={run()} keyed={(row) => row.id}>
                        {(row) => (
                            <li {...style.attrs(styles.entry)}>
                                <span {...style.attrs(styles.caller)}>
                                    <SubjectAvatar subject={row().caller} size="xs" />
                                </span>
                                <ObjectChip reference={changedBy(row())}>
                                    <ObjectChipTrigger variant="plain" xstyle={styles.link}>
                                        <span {...style.attrs(styles.titled)}>
                                            <RevisionSign row={row()} />
                                            <RevisionObject row={row()} />
                                            <Show when={described(row())}>
                                                {(object) => (
                                                    <RevisionChange
                                                        isTitled
                                                        object={object().type}
                                                        properties={list.properties(object().type)}
                                                        row={row()}
                                                    />
                                                )}
                                            </Show>
                                        </span>
                                    </ObjectChipTrigger>
                                </ObjectChip>
                                <RevisionUndoButton row={row()} isLasting />
                                <RevisionTime row={row()} />
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
        </>
    );
}

/** Render a change of the space, or several equal ones. */
function RevisionRunItem(properties: ObjectListItemProperties<ActivitySessionRow>): JSX.Element {
    // list each object once
    const locale = useLocale();
    const list = useRevisionList();
    const run = () => list.run(properties.item);
    const changed = createMemo(
        () => {
            const rows = new Map<string, ActivitySessionRow>();
            for (const row of run()) {
                const key = ObjectReference.key(changedBy(row));
                rows.set(key, rows.get(key) ?? row);
            }

            return [...rows.values()];
        },
        { equals: isSameList },
    );
    const avatar = () => <SubjectAvatar subject={properties.item.caller} size="xs" />;
    const isRun = () => run().length > 1;
    const isOpen = () => isRun() && list.isOpen(run());

    return (
        <>
            <ObjectListItem {...properties} xstyle={revisionStyles.row}>
                <ObjectListItemIcon xstyle={revisionStyles.mark}>
                    <Show when={list.mark(properties.item)} fallback={avatar()}>
                        {(mark) => <RevisionMark {...mark()} />}
                    </Show>
                </ObjectListItemIcon>
                <ObjectListItemContent>
                    {/* Person and change */}
                    <ObjectListItemTitle>
                        <Show when={isRun()} fallback={<RevisionSentence rows={changed()} />}>
                            <button
                                type="button"
                                aria-expanded={isOpen() ? "true" : "false"}
                                onClick={() => list.toggle(run())}
                                {...style.attrs(styles.press)}
                            >
                                <RevisionSentence rows={changed()} />
                            </button>
                        </Show>
                    </ObjectListItemTitle>

                    {/* First objects */}
                    <Show when={changed().length > 1 && !isOpen()}>
                        <ObjectListItemSubtitle xstyle={styles.objects}>
                            <For each={changed().slice(0, FEW_OBJECTS)} keyed={(row) => row.id}>
                                {(row) => <RevisionObject row={row()} />}
                            </For>
                            <Show when={changed().length > FEW_OBJECTS}>
                                <span {...style.attrs(styles.count)}>
                                    {`+${locale().number(changed().length - FEW_OBJECTS)}`}
                                </span>
                            </Show>
                        </ObjectListItemSubtitle>
                    </Show>
                </ObjectListItemContent>
                <Show
                    when={isRun()}
                    fallback={<RevisionUndoButton row={properties.item} isLasting={false} />}
                >
                    <span aria-hidden="true" {...style.attrs(styles.fold)}>
                        <Icon icon={isOpen() ? "chevron-up" : "chevron-down"} />
                    </span>
                </Show>
                <Show when={list.mark(properties.item)}>{avatar()}</Show>
                <RevisionTime row={properties.item} />
            </ObjectListItem>

            {/* Changes of the run */}
            <Show when={isOpen()}>
                <ul data-slot="revision-run" {...style.attrs(styles.run)}>
                    <For each={run()} keyed={(row) => row.id}>
                        {(row) => (
                            <li {...style.attrs(styles.entry)}>
                                <ObjectChip reference={changedBy(row())}>
                                    <ObjectChipTrigger
                                        variant="plain"
                                        xstyle={[styles.link, styles.indent]}
                                    >
                                        <RevisionObject row={row()} />
                                    </ObjectChipTrigger>
                                </ObjectChip>
                                <RevisionUndoButton row={row()} isLasting />
                                <RevisionTime row={row()} />
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
        </>
    );
}

/** Report whether two lists of runs have the same changes. */
function isSameRuns(
    one: readonly (readonly ActivitySessionRow[])[],
    other: readonly (readonly ActivitySessionRow[])[],
): boolean {
    return (
        one.length === other.length &&
        one.every((rows, index) => isSameList(rows, other[index] ?? []))
    );
}

/** Read the list around a row. */
function useRevisionList(): RevisionListState {
    return present(useContext(RevisionListContext), "a list around a change");
}

/** Render the sign of a change, nothing for a change in words. */
function RevisionSign(properties: {
    /** The change. */
    readonly row: ActivitySessionRow;
}): JSX.Element {
    // find the icon of what the change did
    const locale = useLocale();
    const list = useRevisionList();
    const act = () => list.act(properties.row);
    const sign = () => {
        const own = act();

        return own === undefined ? undefined : SIGNS[own];
    };

    return (
        <Show when={sign()}>
            {(own) => (
                <span
                    data-slot="revision-sign"
                    role="img"
                    aria-label={locale().render(own().title)}
                    {...style.attrs(
                        styles.sign,
                        act() === "created" && styles.positive,
                        act() === "deleted" && styles.negative,
                    )}
                >
                    <Icon icon={own().icon} />
                </span>
            )}
        </Show>
    );
}

/** Write a change with its person, or as a sign without the person. */
function RevisionSentence(properties: {
    /** The latest change of each object. */
    readonly rows: readonly ActivitySessionRow[];
}): JSX.Element {
    // read the words of the type
    const list = useRevisionList();
    const first = () => present(properties.rows[0], "a change of a run");
    const line = () => {
        const object = list.of(first());

        return object?.type.lines(first(), list.properties(object.type))[0];
    };

    return (
        <Show
            when={list.act(first()) === undefined}
            fallback={<RevisionEvent rows={properties.rows} />}
        >
            <span {...style.attrs(styles.event)}>
                <SubjectTitle subject={first().caller} />{" "}
                <Show when={line()}>{(shown) => <ActivityChange line={shown()} />}</Show>{" "}
                <RevisionObject row={first()} />
            </span>
        </Show>
    );
}

/** Write the sign of a change before an object, or before the number of several. */
function RevisionEvent(properties: {
    /** The latest change of each object. */
    readonly rows: readonly ActivitySessionRow[];
}): JSX.Element {
    // count several objects
    const locale = useLocale();
    const list = useRevisionList();
    const first = () => present(properties.rows[0], "a change of a run");
    const amount = () => {
        const { length } = properties.rows;
        const type = length === 1 ? undefined : list.of(first())?.type;

        return type && locale().render(type.amount(length));
    };

    return (
        <span {...style.attrs(styles.event)}>
            <RevisionSign row={first()} /> {amount() ?? <RevisionObject row={first()} />}
        </span>
    );
}

/** Render the icon and title of a changed object. */
function RevisionObject(properties: {
    /** The change. */
    readonly row: ActivitySessionRow;
}): JSX.Element {
    // show the parent of an object without a title
    const list = useRevisionList();
    const reference = createMemo(
        () => {
            // find the object, and the one it is in
            const object = list.of(properties.row);
            const isTitled = object === undefined || object.type.presentation.title !== undefined;
            const parent = isTitled ? undefined : object.type.parentReference(object.row);

            return parent ?? changedBy(properties.row);
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );
    const shown = useObjectAppearance(reference);
    const placeholder = () => <Skeleton xstyle={styles.placeholder} />;

    return (
        <span data-slot="revision-object" {...style.attrs(styles.object)}>
            <AsyncBoundary fallback={placeholder()}>
                <Show when={shown() ?? properties.row.removedAt} fallback={placeholder()}>
                    <ObjectIcon reference={reference()} appearance={shown()} />
                    <span {...style.attrs(styles.words)}>
                        <Switch fallback={<ObjectTitle reference={reference()} />}>
                            <Match when={list.title(properties.row)}>
                                {(title) => <>{title()}</>}
                            </Match>
                            <Match when={properties.row.removedAt !== null}>
                                <RemovedTitle row={properties.row} />
                            </Match>
                        </Switch>
                    </span>
                </Show>
            </AsyncBoundary>
        </span>
    );
}

/** Render the button that undoes a change. */
function RevisionUndoButton(properties: {
    /** The change. */
    readonly row: ActivitySessionRow;
    /** Whether the button shows without a pointer on the row. */
    readonly isLasting: boolean;
}): JSX.Element {
    // offer the undo of a deletion while its object is in the trash
    const list = useRevisionList();
    const isDeletion = () => Revision.act(properties.row) === "deleted";
    const isUndoable = () => {
        const object = list.of(properties.row);
        const isPresent = JsonValue.isEmpty(object?.row["deletedAt"] ?? null);

        return object?.type.inverse(properties.row) !== undefined && !(isDeletion() && isPresent);
    };

    return (
        <AsyncBoundary fallback={null}>
            <Show when={isUndoable()}>
                <RevisionUndo isLasting={properties.isLasting || isDeletion()}>
                    <ActionButton
                        action={revertRevisions}
                        given={{ items: [properties.row.id] }}
                        isIconOnly
                        size="sm"
                        variant="ghost"
                    />
                </RevisionUndo>
            </Show>
        </AsyncBoundary>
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
                            <span {...style.attrs(styles.label)}>
                                <Show when={properties.object.field(shown().field)}>
                                    <ObjectFieldIcon
                                        object={properties.object}
                                        name={shown().field}
                                    />
                                </Show>
                                <span {...style.attrs(styles.fieldName)}>
                                    <ActivityFieldLabel {...change()} />
                                </span>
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
