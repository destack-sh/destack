import {
    type ActionInput,
    creating,
    Place,
    type ObjectRow,
    type ObjectType,
} from "@destack/object";
import * as style from "@destack/style";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { JsonValue, nth, present } from "@destack/schema";
import {
    LookupObject,
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    For,
    type JSX,
    omit,
    onCleanup,
    place,
    Show,
    untrack,
    useActions,
    useAppearance,
    useContext,
} from "@destack/view";
import { useObjectDraggable } from "../drag/index.ts";
import {
    ANCHOR_SCROLLER,
    AnchorContext,
    PERSON_EVENTS,
    useAnchorReveal,
    useEntryScroll,
    useEntryTop,
} from "../scroll-area/anchor.ts";
import { followOffset, type Scroll, ScrollerContext } from "../scroll-area/scroller.ts";
import { ActionSelect } from "../action/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Button } from "../button/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ABSENT, ObjectFieldValue } from "../value-field/index.ts";
import {
    Table,
    TableBody,
    type TableElementProperties,
    TableRow,
    tableControl,
} from "../table/index.ts";
import { outset } from "../table/outset.stylex.ts";
import { Sortable, SortableContainer, SortableItem, type SortableMove } from "../sortable/index.ts";
import { VirtualHostContext } from "../virtual-list/index.ts";
import { LineText } from "../line-text/index.ts";
import { mergeProperties, type RenderAttributes } from "../render/index.ts";
import { Virtualizer } from "../virtualizer/index.ts";

/** The height of a row before it is measured, in pixels: a cell of 40 and the line under it. */
const ROW_HEIGHT = 41;

/** The styles of a table of objects: its title buttons and value cells. */
const styles = style.create({
    // scroll the table inside the screen, inset as a list's rows are
    viewport: {
        flexGrow: 1,
        minHeight: 0,
        overflow: "auto",
        paddingInline: space[2],
        paddingBlockEnd: space[8],
    },
    // grow with the rows, which the page around them scrolls, in line with its content
    flow: {
        [outset.inline]: space[3],
        marginInline: `calc(-1 * ${space[3]})`,
    },
    // a title that starts where its column's heading does
    title: {
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
    // lay out a title nothing opens as the link's content
    plain: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[2],
        fontWeight: weight.medium,
    },
    // gray a title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },
    // leave the reader's place to the virtualizer
    rows: {
        overflowAnchor: "none",
    },
    // lay the columns out by their widths alone
    fixed: {
        tableLayout: "fixed",
    },
    column: (width: number) => ({
        width,
    }),
    // take the room of the rows out of view
    room: (height: string) => ({
        height,
        padding: 0,
    }),
    value: {
        // fill the cell, so an empty one takes a press
        width: "max-content",
        minWidth: "100%",
        // leave room for the whole value up to a long one
        maxWidth: "24rem",
    },
});

/** The properties of a table of objects, its table's attributes included. */
export type ObjectTableProperties = TableElementProperties<JSX.HTMLAttributes<HTMLTableElement>> & {
    /** The objects' type. */
    readonly object: ObjectType;
    /** What scrolls the rows: the table's own viewport by default, or the page around it. */
    readonly scroll?: Scroll;
    /** Handle a person dragging a row between others, undefined where the rows stay in place. */
    readonly onMove?: ((move: SortableMove) => void) | undefined;
};

/** The sortable rows of the table around, null for a row drawn on its own. */
const ObjectTableSortableContext = createContext<{
    /** The id of the sortable container. */
    readonly id: string;
    /** Report whether a drag moves the rows. */
    readonly isMovable: () => boolean;
} | null>(null);

/** What scrolls the rows of the table around, null outside one. */
const ObjectTableScrollerContext = createContext<{
    /** The element that scrolls them. */
    readonly element: Accessor<HTMLElement | undefined>;
    /** Where it is scrolled to at first, in pixels. */
    readonly top: number;
} | null>(null);

/** The place of a row among those a table draws, null for a row drawn on its own. */
const ObjectTableRowContext = createContext<{
    /** The row's index among all rows. */
    readonly index: Accessor<number>;
    /** Measure the row's element whenever it mounts. */
    readonly measure: (element: Accessor<Element | undefined>) => void;
} | null>(null);

/** Render a table of objects of a type, the place that creates them. */
export function ObjectTable(properties: ObjectTableProperties): JSX.Element {
    // create the table's objects from it, and from the page where no part nearer starts any
    const starting = () => new Place().with(creating(properties.object), () => ({}));
    const actions = useActions();
    onCleanup(actions.place(starting));

    // keep where the table is scrolled to in its entry
    const [scroller, setScroller] = createSignal<HTMLElement>();
    const top = useEntryTop();
    const reveals = useEntryScroll(scroller);

    // scroll the rows with the page around the table where it says so
    const page = useContext(ScrollerContext);
    const isPaged = untrack(() => properties.scroll) === "page";
    const rows = isPaged ? page : scroller;

    // fix the widths of the columns while the rows in view change
    const [table, setTable] = createSignal<HTMLElement>();
    const widths = useColumnWidths(table, () => rows?.());

    // draw the table in what scrolls its rows
    const content = () => (
        <ObjectTableScrollerContext value={rows === null ? null : { element: rows, top }}>
            <Table
                {...omit(properties, "object", "scroll", "onMove", "children")}
                ref={[place(starting), setTable]}
                data-slot="object-table"
                xstyle={[widths() !== undefined && styles.fixed, properties.xstyle]}
            >
                <Show when={widths()}>
                    {(each) => (
                        <colgroup>
                            <For each={each()}>
                                {(width) => <col {...style.attrs(styles.column(width))} />}
                            </For>
                        </colgroup>
                    )}
                </Show>
                {properties.children}
            </Table>
        </ObjectTableScrollerContext>
    );

    // let a drag move the rows while the table orders them
    const sortable = {
        id: createUniqueId(),
        isMovable: () => properties.onMove !== undefined,
    };
    const sorted = () => (
        <ObjectTableSortableContext value={sortable}>
            <Sortable onMove={(move) => properties.onMove?.(move)}>{content()}</Sortable>
        </ObjectTableSortableContext>
    );

    // leave the scrolling and its anchors to the page
    if (isPaged) {
        return <div {...style.attrs(styles.flow)}>{sorted()}</div>;
    }

    return (
        <AnchorContext value={reveals}>
            <div
                data-slot="object-table-viewport"
                {...{ [ANCHOR_SCROLLER]: "" }}
                ref={setScroller}
                {...style.attrs(styles.viewport)}
            >
                {sorted()}
            </div>
        </AnchorContext>
    );
}

/** Read the widths a table's columns have once a person scrolls its rows, none before. */
function useColumnWidths(
    table: Accessor<HTMLElement | undefined>,
    scroller: Accessor<HTMLElement | undefined>,
): Accessor<readonly number[] | undefined> {
    // start without widths, which lays the columns out by their rows
    const [widths, setWidths] = createSignal<readonly number[] | undefined>(undefined);
    createEffect(
        () => ({ table: table(), scroller: scroller() }),
        (next) => {
            // wait for the heading and what scrolls the rows
            const heading = next.table?.querySelector("thead tr");
            if (heading === null || heading === undefined || next.scroller === undefined) {
                return undefined;
            }

            // take the widths the columns have as the person starts to move
            const listening = new AbortController();
            const options = { signal: listening.signal, passive: true, capture: true };
            const measure = () =>
                setWidths(
                    (current) =>
                        current ??
                        [...heading.children].map((cell) => cell.getBoundingClientRect().width),
                );
            for (const type of PERSON_EVENTS) {
                next.scroller.addEventListener(type, measure, options);
            }

            // lay them out again once a column comes or goes
            const columns = new MutationObserver(() => setWidths(undefined));
            columns.observe(heading, { childList: true });

            // lay them out again once the room across changes
            const { scroller: viewport } = next;
            let room = viewport.clientWidth;
            const resizes = new ResizeObserver(() => {
                if (viewport.clientWidth !== room) {
                    room = viewport.clientWidth;
                    setWidths(undefined);
                }
            });
            resizes.observe(viewport);

            // stop with the table
            return () => {
                listening.abort();
                columns.disconnect();
                resizes.disconnect();
            };
        },
    );

    return widths;
}

/** The properties of the rows of a table of objects. */
export interface ObjectTableRowsProperties<Row extends ObjectRow> {
    /** The objects. */
    readonly each: readonly Row[];
    /** Render an object's row. */
    readonly children: (row: Accessor<Row>) => JSX.Element;
}

/** Render the body of a table of objects, with only the rows in view in the document. */
export function ObjectTableRows<Row extends ObjectRow>(
    properties: ObjectTableRowsProperties<Row>,
): JSX.Element {
    // land drags between the rows
    const { id } = present(useContext(ObjectTableSortableContext), "the table around its rows");

    return (
        <SortableContainer
            id={id}
            accepts={[id]}
            render={(attributes) => <ObjectTableBody {...properties} attributes={attributes} />}
        />
    );
}

/** Render a table's body with the rows in view. */
function ObjectTableBody<Row extends ObjectRow>(
    properties: ObjectTableRowsProperties<Row> & {
        /** The attributes of the sortable container the body is. */
        readonly attributes: RenderAttributes;
    },
): JSX.Element {
    // follow where the rows start in what scrolls them
    const { element: scroller, top } = present(
        useContext(ObjectTableScrollerContext),
        "the scroller of the table around",
    );
    const [body, setBody] = createSignal<HTMLElement>();
    const [offset, setOffset] = createSignal<number | undefined>(undefined, { ownedWrite: true });
    createEffect(
        () => ({ body: body(), scroller: scroller() }),
        (next) =>
            next.body === undefined || next.scroller === undefined
                ? undefined
                : followOffset(next.body, next.scroller, setOffset),
    );

    // draw the rows in view, the one with the focus, and those the sortable container needs
    const host = present(useContext(VirtualHostContext), "the sortable container around");
    const [focused, setFocused] = createSignal<string>();
    const keys = createMemo(() => properties.each.map((row) => row.id));
    const virtualizer = new Virtualizer({
        count: () => keys().length,
        estimateSize: () => estimateHeight,
        itemKey: () => {
            const known = keys();

            return (index) => known[index] ?? index;
        },
        scrollElement: scroller,
        initialOffset: top,
        scrollMargin: () => offset() ?? 0,
        persisted: () => {
            const known = keys();

            return [focused() ?? "", ...host.persisted()].flatMap((key) => {
                const index = known.indexOf(key);

                return index === -1 ? [] : [index];
            });
        },
    });
    const rows = createMemo(() => {
        const known = keys();

        return virtualizer.items().filter(({ index }) => index < known.length);
    });

    // show a row out of view that the page scrolls to
    const reveal = (key: string) => {
        const index = keys().indexOf(key);
        if (index !== -1) {
            virtualizer.scrollToIndex(index, { align: "start" });
        }
    };
    useAnchorReveal(reveal);

    // tell the sortable container of the rows out of view
    const positions = createMemo(() => new Map(keys().map((key, index) => [key, index])));
    host.add({ keys, positions, reveal, scroller });

    return (
        <TableBody
            {...mergeProperties(properties.attributes, {
                ref: setBody,
                onFocusIn: (event: FocusEvent) => {
                    const row =
                        event.target instanceof Element
                            ? event.target.closest("[data-anchor]")
                            : null;
                    setFocused(row?.getAttribute("data-anchor") ?? undefined);
                },
                onFocusOut: () => setFocused(undefined),
            })}
            xstyle={styles.rows}
        >
            <For each={rows()} keyed={(row) => row.key}>
                {(item) => {
                    // follow the object, which changes less often than its item
                    const row = createMemo(() => nth(properties.each, item().index));

                    return (
                        <>
                            <Show when={item().index === virtualizer.runStart()}>
                                <TableRoom height={virtualizer.spacers().before} />
                            </Show>
                            <ObjectTableRowContext
                                value={{
                                    index: () => item().index,
                                    measure: (element) => virtualizer.measure(element),
                                }}
                            >
                                {properties.children(row)}
                            </ObjectTableRowContext>
                        </>
                    );
                }}
            </For>
            <TableRoom height={virtualizer.spacers().after} />
        </TableBody>
    );
}

/** Estimate the height of a row before it is measured, in pixels. */
function estimateHeight(): number {
    return ROW_HEIGHT;
}

/** Render the room of rows out of view, nothing where there are none. */
function TableRoom(properties: {
    /** The height of the rows, in pixels. */
    readonly height: number;
}): JSX.Element {
    return (
        <Show when={properties.height > 0}>
            <tr aria-hidden="true">
                <td {...style.attrs(styles.room(`${String(properties.height)}px`))} />
            </tr>
        </Show>
    );
}

/** The properties of a table's row of an object. */
export interface ObjectTableRowProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The row's cells. */
    readonly children: JSX.Element;
}

/** Render a table's row of an object, the place its cells act on it from. */
export function ObjectTableRow(properties: ObjectTableRowProperties): JSX.Element {
    // measure the row where the table draws those in view alone
    const drawn = useContext(ObjectTableRowContext);
    const [element, setElement] = createSignal<Element | undefined>(undefined, {
        ownedWrite: true,
    });
    drawn?.measure(element);
    const starting = place(() =>
        Place.current(properties.object.reference(properties.row.scope, properties.row.id)),
    );

    // number the row after the heading's for assistive technology
    const attributes = mergeProperties(useObjectDraggable(), {
        ref: [setElement, starting],
        get "data-index"() {
            return drawn?.index();
        },
        get "aria-rowindex"() {
            return drawn === null ? undefined : drawn.index() + 2;
        },
        get "data-anchor"() {
            return properties.row.id;
        },
    });

    // leave a row drawn on its own in place
    const sortable = useContext(ObjectTableSortableContext);
    if (drawn === null || sortable === null) {
        return <TableRow {...attributes}>{properties.children}</TableRow>;
    }

    return (
        <SortableItem
            id={untrack(() => properties.row.id)}
            type={sortable.id}
            disabled={!sortable.isMovable()}
            activator="item"
            sensors={["pointer"]}
            {...attributes}
            render={(each) => <TableRow {...each}>{properties.children}</TableRow>}
        />
    );
}

/** The properties of an object's title in a table. */
export interface ObjectTableTitleProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render an object's icon and title as the link to its page, plain where nothing opens it. */
export function ObjectTableTitle(properties: ObjectTableTitleProperties): JSX.Element {
    // read how the object looks, and its link through the frame
    const appearance = useAppearance(properties.object);
    const face = () => appearance(properties.row);
    const navigation = useContext(ObjectNavigationContext);
    const link = () =>
        navigation?.link(
            properties.object.page(properties.row),
            LookupObject.page(properties.object, properties.row),
        );
    const content = () => (
        <>
            <ChoiceIcon choice={{ value: properties.row.id, ...face() }} />
            <span {...style.attrs(face().isUntitled && styles.untitled)}>
                <LineText text={face().title} />
            </span>
        </>
    );

    return (
        <Show when={link()} fallback={<span {...style.attrs(styles.plain)}>{content()}</span>}>
            {(found) => (
                <Button
                    variant="ghost"
                    size="sm"
                    xstyle={styles.title}
                    render={(attributes) => <a {...attributes} {...found()} />}
                >
                    {content()}
                </Button>
            )}
        </Show>
    );
}

/** The properties of an object's value in a table. */
export interface ObjectTableValueProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The field the value shows. */
    readonly name: string;
}

/** Render a field's value as the select that sets it, or as it is where no menu asks for it. */
export function ObjectTableValue(properties: ObjectTableValueProperties): JSX.Element {
    // find the input that sets it, none for a structure without a list, such as hours
    const input = () => {
        const found = properties.object.setterInput(properties.name, [properties.row]);

        return found?.type.kind === "json" ? undefined : found;
    };

    // take its value from the row
    const values = (asked: ActionInput) => {
        const { object, row, name } = properties;

        return object.setter(name).call?.values(asked, [JsonValue.object(row)], object);
    };

    return (
        <Show
            when={input()}
            fallback={
                <ObjectFieldValue
                    object={properties.object}
                    row={properties.row}
                    name={properties.name}
                    properties={{}}
                    time="timestamp"
                />
            }
        >
            {(asked) => (
                <ActionSelect
                    action={properties.object.setter(properties.name)}
                    values={values(asked())}
                    placeholder={ABSENT}
                    variant="ghost"
                    size="sm"
                    xstyle={[tableControl.cell, styles.value]}
                />
            )}
        </Show>
    );
}
