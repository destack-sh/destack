import caretDown from "@destack/icon/phosphor/caret-down";
import plusIcon from "@destack/icon/phosphor/plus";
import { argument, t } from "@destack/locale";
import {
    type Action,
    Choice,
    creating,
    ObjectGroup,
    type ObjectRow,
    ObjectTreeLayout,
    type ObjectType,
    type ObjectView,
    Place,
} from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createEffect,
    createMemo,
    handleOnPage,
    merge,
    type JSX,
    omit,
    provide,
    Show,
    useActionContext,
    useAppearance,
    useContext,
    useLocale,
} from "@destack/view";
import { ActionBar, ActionButton, nextItem, previousItem } from "../action/index.ts";
import { Button } from "../button/index.ts";
import {
    GridList,
    GridListControl,
    type GridListCellProperties,
    type GridListMove,
    GridListEmpty,
    GridListProvider,
    GridListSectionHeader,
    type GridListSectionHeaderProperties,
    GridListViewport,
} from "../grid-list/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectGroupIcon } from "../object-group/index.ts";
import { objectList } from "./object-list.stylex.ts";

/** The styles of a list of objects and its group headings. */
const styles = style.create({
    list: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
        position: "relative",
    },
    viewport: {
        flexGrow: 1,
        minHeight: 0,
        maxHeight: "none",
        paddingInline: space[2],
        paddingBlockEnd: space[8],
    },
    // keep a row's height, the band inside it a little lower
    heading: {
        display: "flex",
        boxSizing: "border-box",
        height: objectList.rowHeight,
        paddingBlock: space[1],
    },
    // cover the rows that scroll under it, a shade off the page
    band: {
        display: "flex",
        alignItems: "center",
        flexGrow: 1,
        gap: space[2],
        paddingInline: space[3],
        borderRadius: radius[4],
        backgroundColor: `color-mix(in oklab, ${color.muted}, ${color.background} 40%)`,
        color: color.foreground,
        fontWeight: weight.medium,
    },
    count: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    caret: {
        color: color.mutedForeground,
    },
    folded: {
        transform: "rotate(-90deg)",
    },
    grow: { flexGrow: 1 },
});

/** One object a list draws, with how deep it nests under others of its group. */
export interface ObjectListItemProperties<
    Row extends ObjectRow,
> extends GridListCellProperties<Row> {
    /** How deep it nests under other objects of its group, zero at the top. */
    readonly depth: number;
    /** Select the object, or the range up to it. */
    readonly onPick: (isRange: boolean) => void;
}

/** The properties of a list of objects. */
export interface ObjectListProperties<Row extends ObjectRow> extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "children"
> {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The view it draws them by. */
    readonly view: ObjectView;
    /** The objects in the view's groups. */
    readonly groups: readonly ObjectGroup<Row>[];
    /** Change the view, such as folding a group. */
    readonly onViewChange: (view: ObjectView) => void;
    /** Move an object into a group, after another of its objects or first, none where none move. */
    readonly onMove?: (row: Row, group: ObjectGroup<Row>, after: string | null) => void;
    /** Open an object. */
    readonly onOpen?: (row: Row) => void;
    /** Follow the object the person is at, none before any. */
    readonly onActiveChange?: (row: Row | undefined) => void;
    /** The action creating an object, which each group's heading offers with the group's values. */
    readonly create?: Action;
    /** What it shows without objects. */
    readonly empty?: JSX.Element;
    /** Draw an object. */
    readonly item: (properties: ObjectListItemProperties<Row>) => JSX.Element;
    /** More parts inside the list, such as its action bar. */
    readonly children?: JSX.Element;
}

/** What the parts inside a list of objects read. */
interface ObjectListContextValue {
    /** Read the identifiers of the selected objects. */
    readonly selected: () => readonly string[];
    /** Clear the selection. */
    readonly clear: () => void;
    /** Read an object's reference by its identifier. */
    readonly reference: (id: string) => ObjectReference;
}

/** The list of objects the parts inside it belong to. */
const ObjectListContext = createContext<ObjectListContextValue | null>(null);

/** Render a view's objects as rows under their groups, those under others nested beneath them. */
export function ObjectList<Row extends ObjectRow>(
    properties: ObjectListProperties<Row>,
): JSX.Element {
    // read the person's language, the time and how the objects present themselves
    const locale = useLocale();
    const context = useActionContext();
    const appearance = useAppearance(properties.object);
    const rest = omit(
        properties,
        "object",
        "view",
        "groups",
        "onViewChange",
        "onMove",
        "onOpen",
        "onActiveChange",
        "create",
        "empty",
        "item",
        "children",
    );
    const collapsed = () => properties.view.collapsed ?? [];
    const isCollapsed = (key: string) => collapsed().includes(key);
    const groupOf = (key: string) =>
        present(
            properties.groups.find((group) => ObjectGroup.key(group) === key),
            `the group '${key}'`,
        );

    // nest each group's objects under those they are under, where the type is a tree
    const tree = () => properties.object.layouts.find((layout) => layout.kind === "tree");
    const nested = createMemo(
        () =>
            new Map(
                properties.groups.map((group) => {
                    const layout = tree();
                    const rows =
                        layout === undefined
                            ? group.rows.map((row) => ({ row, isLast: [] }))
                            : ObjectTreeLayout.nest(layout, group.rows);

                    return [ObjectGroup.key(group), rows];
                }),
            ),
    );
    const depths = createMemo(
        () =>
            new Map(
                [...nested().values()].flatMap((rows) =>
                    rows.map((each) => [each.row.id, each.isLast.length]),
                ),
            ),
    );
    const rows = createMemo(
        () =>
            new Map<string, Row>(
                properties.groups.flatMap((group) => group.rows.map((row) => [row.id, row])),
            ),
    );
    const rowOf = (id: string) => present(rows().get(id), `the object '${id}'`);
    const reference = (id: string) => {
        const row = rowOf(id);

        return properties.object.reference(row.scope, row.id);
    };

    // list each group's nested objects, none for a folded group
    const list = new GridListControl<Row>({
        sections: () =>
            properties.groups.map((group) => ({
                key: ObjectGroup.key(group),
                label: Choice.group(properties.object, properties.view, group, context(), locale)
                    .title,
                items: isCollapsed(ObjectGroup.key(group))
                    ? []
                    : (nested().get(ObjectGroup.key(group)) ?? []).map((each) => each.row),
            })),
        key: (row) => row.id,
        text: (row) => appearance(row).title,
        selection: { multiple: true, behavior: "replace" },
        rowHeight: Number.parseFloat(objectList.rowHeight),
        hasEmptySections: true,
        hasStickyHeadings: true,
        shouldFocusOnHover: true,
        get order() {
            return Object.keys(properties.view.orderBy ?? {}).length === 0 ? "manual" : "sorted";
        },
        reference,
        onAction: (row) => properties.onOpen?.(row),
        get onMove() {
            const move = properties.onMove;

            return move === undefined
                ? undefined
                : ({ id, section, next }: GridListMove) => {
                      const group = groupOf(section);
                      move(rowOf(id), group, ObjectGroup.after(group, id, next));
                  };
        },
    });

    // fold a group, or unfold it, as a change of the view
    const toggle = (key: string) =>
        properties.onViewChange({
            ...properties.view,
            collapsed: isCollapsed(key)
                ? collapsed().filter((each) => each !== key)
                : [...collapsed(), key],
        });

    // move into the list with j and k from anywhere on the page, as the list moves within itself
    handleOnPage(nextItem, { run: () => list.enter(1) });
    handleOnPage(previousItem, { run: () => list.enter(-1) });

    // follow the object the person is at
    createEffect(
        () => list.active(),
        (row) => {
            properties.onActiveChange?.(row);
        },
    );

    return (
        <ObjectListContext
            value={{
                selected: () => list.selection?.values() ?? [],
                clear: () => list.selection?.clear(),
                reference,
            }}
        >
            <div {...rest} data-slot="object-list" {...style.attrs(styles.list)}>
                {/* Groups */}
                <GridListProvider control={list}>
                    <GridListViewport xstyle={styles.viewport}>
                        <GridListEmpty>{properties.empty}</GridListEmpty>
                        <GridList
                            control={list}
                            aria-label={locale.render(properties.view.title)}
                            label={(row) => appearance(row).title}
                            sectionHeader={(heading) => (
                                <Show when={groupOf(heading.section)}>
                                    {(group) => (
                                        <ObjectListHeading
                                            {...heading}
                                            object={properties.object}
                                            view={properties.view}
                                            group={group()}
                                            create={properties.create}
                                            isCollapsed={isCollapsed(heading.section)}
                                            onToggle={() => toggle(heading.section)}
                                        />
                                    )}
                                </Show>
                            )}
                        >
                            {(cell) =>
                                properties.item(
                                    merge(cell, {
                                        get depth() {
                                            return present(
                                                depths().get(cell.item.id),
                                                `the depth of '${cell.item.id}'`,
                                            );
                                        },
                                        onPick: (isRange: boolean) =>
                                            list.selection?.select(
                                                cell.item.id,
                                                {
                                                    shiftKey: isRange,
                                                    metaKey: true,
                                                    ctrlKey: false,
                                                },
                                                list.collection,
                                            ),
                                    }),
                                )
                            }
                        </GridList>
                    </GridListViewport>
                </GridListProvider>

                {/* More parts, such as the action bar */}
                {properties.children}
            </div>
        </ObjectListContext>
    );
}

/** The properties of the bar acting on a list's selected objects. */
export interface ObjectListActionBarProperties {
    /** The actions it offers, such as setters. */
    readonly children: JSX.Element;
}

/** Render the bar acting on the objects selected in the list around it. */
export function ObjectListActionBar(properties: ObjectListActionBarProperties): JSX.Element {
    const list = useObjectList();

    return (
        <ActionBar items={list.selected()} reference={list.reference} onClear={() => list.clear()}>
            {properties.children}
        </ActionBar>
    );
}

/** The properties of a group's heading in a list of objects. */
export interface ObjectListHeadingProperties extends GridListSectionHeaderProperties {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The view. */
    readonly view: ObjectView;
    /** The group. */
    readonly group: ObjectGroup;
    /** The action creating an object in the group, none for none. */
    readonly create: Action | undefined;
    /** Whether its objects are hidden. */
    readonly isCollapsed: boolean;
    /** Hide its objects, or show them. */
    readonly onToggle: () => void;
}

/** Render a group's heading: its value, how many objects it has, and whether they show. */
export function ObjectListHeading(properties: ObjectListHeadingProperties): JSX.Element {
    // read the group's value as a choice, and the values a new object in it takes
    const locale = useLocale();
    const context = useActionContext();
    const rest = omit(
        properties,
        "object",
        "view",
        "group",
        "create",
        "isCollapsed",
        "onToggle",
        "xstyle",
    );
    const choice = () =>
        Choice.group(properties.object, properties.view, properties.group, context(), locale);
    const defaults = () => properties.object.defaults(properties.view, properties.group, context());

    return (
        <GridListSectionHeader {...rest} xstyle={[text.sm, styles.heading, properties.xstyle]}>
            <div data-slot="object-list-band" {...style.attrs(styles.band)}>
                {/* Fold */}
                <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    aria-label={properties.label}
                    aria-expanded={properties.isCollapsed ? "false" : "true"}
                    onClick={() => properties.onToggle()}
                >
                    <Icon
                        icon={caretDown}
                        xstyle={[styles.caret, properties.isCollapsed && styles.folded]}
                    />
                </Button>

                {/* Value and count */}
                <ObjectGroupIcon
                    object={properties.object}
                    view={properties.view}
                    group={properties.group}
                />
                <span role="columnheader">{choice().title}</span>
                <span {...style.attrs(styles.count)}>{properties.group.rows.length}</span>
                <span {...style.attrs(styles.grow)} />

                {/* New object in the group */}
                <Show when={properties.create}>
                    {(action) => (
                        <span
                            ref={provide(
                                () =>
                                    new Place(
                                        new Map([[creating(properties.object).key, defaults()]]),
                                    ),
                            )}
                        >
                            <ActionButton
                                action={action()}
                                icon={plusIcon}
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                aria-label={locale.render(
                                    t.context(
                                        "action",
                                    )`${argument("action")} in ${argument("group")}`,
                                    {
                                        action: locale.render(action().title),
                                        group: choice().title,
                                    },
                                )}
                            />
                        </span>
                    )}
                </Show>
            </div>
        </GridListSectionHeader>
    );
}

/** Read the list of objects around a part. */
export function useObjectList(): ObjectListContextValue {
    const list = useContext(ObjectListContext);
    if (list === null) {
        throw new TypeError("an object list part needs an object list around it");
    }

    return list;
}
