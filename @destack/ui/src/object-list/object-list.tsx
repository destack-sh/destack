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
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    handleOnPage,
    merge,
    type JSX,
    omit,
    provide,
    provideOnPage,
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
    GridListProvider,
    GridListGroupHeader,
    type GridListGroupHeaderProperties,
    GridListViewport,
} from "../grid-list/index.ts";
import { Icon } from "../icon/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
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
    // push the button to the band's end
    create: {
        marginInlineStart: "auto",
    },
});

/** What a list of objects lists: a view's objects in their groups, and what people do with them. */
export interface ObjectListOptions<Row extends ObjectRow> {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The view it draws them by. */
    readonly view: Accessor<ObjectView>;
    /** The objects in the view's groups. */
    readonly groups: Accessor<readonly ObjectGroup<Row>[]>;
    /** Change the view, such as folding a group. */
    readonly onViewChange: (view: ObjectView) => void;
    /** Move an object into a group, after another of its objects or first, none where none move. */
    readonly onMove?: (row: Row, group: ObjectGroup<Row>, after: string | null) => void;
    /** Open an object. */
    readonly onOpen?: (row: Row) => void;
    /** Follow the object the person is at, none before any. */
    readonly onActiveChange?: (row: Row | undefined) => void;
}

/** A list of objects: its groups, how deep each object nests, what is folded and selected. */
export class ObjectListControl<Row extends ObjectRow> {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The grid the rows and headings are laid out in. */
    readonly grid: GridListControl<Row>;
    /** What it lists. */
    readonly #options: ObjectListOptions<Row>;
    /** How deep each object nests under others of its group, by identifier. */
    readonly #depths: Accessor<ReadonlyMap<string, number>>;
    /** The objects by identifier. */
    readonly #rows: Accessor<ReadonlyMap<string, Row>>;

    /** Create a list of objects. */
    constructor(options: ObjectListOptions<Row>) {
        // read the person's language, the time and how the objects present themselves
        const locale = useLocale();
        const context = useActionContext();
        const appearance = useAppearance(options.object);
        this.object = options.object;
        this.#options = options;

        // nest each group's objects under those they are under, where the type is a tree
        const tree = () => options.object.layouts.find((layout) => layout.kind === "tree");
        const nested = createMemo(
            () =>
                new Map(
                    options.groups().map((group) => {
                        const layout = tree();
                        const rows =
                            layout === undefined
                                ? group.rows.map((row) => ({ row, isLast: [] }))
                                : ObjectTreeLayout.nest(layout, group.rows);

                        return [ObjectGroup.key(group), rows];
                    }),
                ),
        );
        this.#depths = createMemo(
            () =>
                new Map(
                    [...nested().values()].flatMap((rows) =>
                        rows.map((each) => [each.row.id, each.isLast.length]),
                    ),
                ),
        );
        this.#rows = createMemo(
            () =>
                new Map<string, Row>(
                    options.groups().flatMap((group) => group.rows.map((row) => [row.id, row])),
                ),
        );

        // list each group's nested objects, none for a folded group
        const groupOf = (key: string) => this.group(key);
        const rowOf = (id: string) => this.row(id);
        this.grid = new GridListControl<Row>({
            sections: () =>
                options.groups().map((group) => ({
                    key: ObjectGroup.key(group),
                    label: Choice.group(options.object, options.view(), group, context(), locale)
                        .title,
                    items: this.isCollapsed(ObjectGroup.key(group))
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
                return Object.keys(options.view().orderBy ?? {}).length === 0 ? "manual" : "sorted";
            },
            reference: (id) => this.reference(id),
            onAction: (row) => options.onOpen?.(row),
            get onMove() {
                const move = options.onMove;

                return move === undefined
                    ? undefined
                    : ({ id, section, next }: GridListMove) => {
                          const group = groupOf(section);
                          move(rowOf(id), group, ObjectGroup.after(group, id, next));
                      };
            },
        });

        // follow the object the person is at
        createEffect(
            () => this.grid.active(),
            (row) => {
                options.onActiveChange?.(row);
            },
        );
    }

    /** The view it draws the objects by. */
    get view(): ObjectView {
        return this.#options.view();
    }

    /** Find a group by its key. */
    group(key: string): ObjectGroup<Row> {
        return present(
            this.#options.groups().find((group) => ObjectGroup.key(group) === key),
            `the group '${key}'`,
        );
    }

    /** Find an object by its identifier. */
    row(id: string): Row {
        return present(this.#rows().get(id), `the object '${id}'`);
    }

    /** Read how deep an object nests under others of its group, zero at the top. */
    depth(id: string): number {
        return present(this.#depths().get(id), `the depth of '${id}'`);
    }

    /** Refer to an object by its identifier. */
    reference(id: string): ObjectReference {
        const row = this.row(id);

        return this.object.reference(row.scope, row.id);
    }

    /** Report whether a group's objects are hidden. */
    isCollapsed(key: string): boolean {
        return (this.view.collapsed ?? []).includes(key);
    }

    /** Hide a group's objects, or show them, as a change of the view. */
    toggle(key: string): void {
        const collapsed = this.view.collapsed ?? [];
        this.#options.onViewChange({
            ...this.view,
            collapsed: this.isCollapsed(key)
                ? collapsed.filter((each) => each !== key)
                : [...collapsed, key],
        });
    }

    /** Select an object, or the range up to it. */
    pick(id: string, isRange: boolean): void {
        this.grid.selection?.select(
            id,
            { shiftKey: isRange, metaKey: true, ctrlKey: false },
            this.grid.collection,
        );
    }
}

/** The properties of a part of a list of objects, its native element's attributes included. */
export type ObjectListElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** The properties of a list of objects. */
export type ObjectListProperties<Row extends ObjectRow> =
    ObjectListElementProperties<HTMLDivElement> & {
        /** The list. */
        readonly control: ObjectListControl<Row>;
    };

/** Render a list of objects: the place that creates them, and its parts. */
export function ObjectList<Row extends ObjectRow>(
    properties: ObjectListProperties<Row>,
): JSX.Element {
    // move into the list with j and k from anywhere on the page, as the list moves within itself
    handleOnPage(nextItem, { run: () => properties.control.grid.enter(1) });
    handleOnPage(previousItem, { run: () => properties.control.grid.enter(-1) });

    // create the list's objects from it, and from the page where no part nearer starts any
    const starting = () => new Place().with(creating(properties.control.object), {});
    provideOnPage(starting);

    return (
        <GridListProvider control={properties.control.grid}>
            {renderElement("div", "object-list", omit(properties, "control"), styles.list, {
                ref: provide(starting),
            })}
        </GridListProvider>
    );
}

/** Render the area of a list that scrolls its rows. */
export function ObjectListViewport(
    properties: ObjectListElementProperties<HTMLDivElement>,
): JSX.Element {
    return <GridListViewport {...properties} xstyle={[styles.viewport, properties.xstyle]} />;
}

/** One object a list draws, with how deep it nests under others of its group. */
export interface ObjectListItemProperties<
    Row extends ObjectRow,
> extends GridListCellProperties<Row> {
    /** How deep it nests under other objects of its group, zero at the top. */
    readonly depth: number;
    /** Select the object, or the range up to it. */
    readonly onPick: (isRange: boolean) => void;
}

/** A group's heading as a list draws it: the heading's attributes and the group. */
export type ObjectListGroupHeaderCell<Row extends ObjectRow> = GridListGroupHeaderProperties & {
    /** The group. */
    readonly group: ObjectGroup<Row>;
};

/** The properties of the rows of a list of objects. */
export interface ObjectListRowsProperties<Row extends ObjectRow> {
    /** The list. */
    readonly control: ObjectListControl<Row>;
    /** Draw a group's heading. */
    readonly heading: (section: ObjectListGroupHeaderCell<Row>) => JSX.Element;
    /** Draw an object. */
    readonly children: (item: ObjectListItemProperties<Row>) => JSX.Element;
}

/** Render a list's objects as rows under their groups, nested under those they are under. */
export function ObjectListRows<Row extends ObjectRow>(
    properties: ObjectListRowsProperties<Row>,
): JSX.Element {
    // label the rows by the objects' titles, and the grid by the view's
    const locale = useLocale();
    const appearance = useAppearance(properties.control.object);
    const control = () => properties.control;

    return (
        <GridList
            control={control().grid}
            aria-label={locale.render(control().view.title)}
            label={(row) => appearance(row).title}
            groupHeader={(heading) =>
                properties.heading(
                    merge(heading, {
                        get group() {
                            return control().group(heading.section);
                        },
                    }),
                )
            }
        >
            {(cell) =>
                properties.children(
                    merge(cell, {
                        get depth() {
                            return control().depth(cell.item.id);
                        },
                        onPick: (isRange: boolean) => control().pick(cell.item.id, isRange),
                    }),
                )
            }
        </GridList>
    );
}

/** The properties of the bar acting on a list's selected objects. */
export interface ObjectListActionBarProperties<Row extends ObjectRow> {
    /** The list. */
    readonly control: ObjectListControl<Row>;
    /** The actions it offers, such as setters. */
    readonly children: JSX.Element;
}

/** Render the bar acting on the objects selected in a list. */
export function ObjectListActionBar<Row extends ObjectRow>(
    properties: ObjectListActionBarProperties<Row>,
): JSX.Element {
    const grid = () => properties.control.grid;

    return (
        <ActionBar
            items={grid().selection?.values() ?? []}
            reference={(id) => properties.control.reference(id)}
            onClear={() => grid().selection?.clear()}
        >
            {properties.children}
        </ActionBar>
    );
}

/** A group's heading the parts inside it read: its list and its group. */
interface ObjectListGroupHeaderValue {
    /** The list, as its heading reads it. */
    readonly control: Pick<
        ObjectListControl<ObjectRow>,
        "object" | "view" | "isCollapsed" | "toggle"
    >;
    /** The group. */
    readonly group: ObjectGroup;
    /** The heading as people read it. */
    readonly label: string;
}

/** The heading around a part, null outside one. */
const HeadingContext = createContext<ObjectListGroupHeaderValue | null>(null);

/** The properties of a group's heading in a list of objects. */
export type ObjectListGroupHeaderProperties<Row extends ObjectRow> =
    ObjectListGroupHeaderCell<Row> & {
        /** The list. */
        readonly control: ObjectListControl<Row>;
        /** The parts inside the heading's band, such as its fold, title and count. */
        readonly children: JSX.Element;
    };

/** Render a group's heading: a band over the rows that scroll under it, holding its parts. */
export function ObjectListGroupHeader<Row extends ObjectRow>(
    properties: ObjectListGroupHeaderProperties<Row>,
): JSX.Element {
    const rest = omit(properties, "control", "group", "children", "xstyle");

    return (
        <HeadingContext value={properties}>
            <GridListGroupHeader {...rest} xstyle={[text.sm, styles.heading, properties.xstyle]}>
                <div data-slot="object-list-group-band" {...style.attrs(styles.band)}>
                    {properties.children}
                </div>
            </GridListGroupHeader>
        </HeadingContext>
    );
}

/** Render the button that hides a group's objects or shows them. */
export function ObjectListGroupFold(): JSX.Element {
    const heading = useHeading();
    const isCollapsed = () => heading.control.isCollapsed(ObjectGroup.key(heading.group));

    return (
        <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={heading.label}
            aria-expanded={isCollapsed() ? "false" : "true"}
            onClick={() => heading.control.toggle(ObjectGroup.key(heading.group))}
        >
            <Icon icon={caretDown} xstyle={[styles.caret, isCollapsed() && styles.folded]} />
        </Button>
    );
}

/** Render a group's value, such as "In progress". */
export function ObjectListGroupTitle(): JSX.Element {
    const heading = useHeading();

    return <span role="columnheader">{heading.label}</span>;
}

/** Render how many objects a group has. */
export function ObjectListGroupCount(): JSX.Element {
    const heading = useHeading();

    return <span {...style.attrs(styles.count)}>{heading.group.rows.length}</span>;
}

/** Render the button creating an object in a group, with the group's values. */
export function ObjectListGroupCreate(properties: {
    /** The action creating an object. */
    readonly action: Action;
}): JSX.Element {
    // start the object with the values the group gives
    const locale = useLocale();
    const context = useActionContext();
    const heading = useHeading();
    const defaults = () =>
        heading.control.object.defaults(heading.control.view, heading.group, context());

    return (
        <span
            {...style.attrs(styles.create)}
            ref={provide(() => new Place().with(creating(heading.control.object), defaults()))}
        >
            <ActionButton
                action={properties.action}
                icon={plusIcon}
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={locale.render(
                    t.context("action")`${argument("action")} in ${argument("group")}`,
                    { action: locale.render(properties.action.title), group: heading.label },
                )}
            />
        </span>
    );
}

/** Read the group heading around a part. */
function useHeading(): ObjectListGroupHeaderValue {
    const heading = useContext(HeadingContext);
    if (heading === null) {
        throw new TypeError("a group heading part needs a group heading around it");
    }

    return heading;
}
