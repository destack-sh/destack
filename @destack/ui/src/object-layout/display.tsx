import {
    type Action,
    Choice,
    ObjectGroup,
    type ObjectRow,
    type ObjectType,
    TITLE_LINE,
} from "@destack/object";
import * as style from "@destack/style";
import { Hue } from "@destack/style";
import { ObjectReference } from "@destack/sync";
import {
    type JsonObject,
    PlainDate,
    present,
    schema,
    TimeZone,
    type TimeScale,
} from "@destack/schema";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    type LayoutQuery,
    omit,
    Show,
    useActionContext,
    useActions,
    useAppearance,
    useContext,
    useEnvironment,
    useLocale,
    useObjects,
    useSelection,
} from "@destack/view";
import {
    ActionBar,
    ActionBarActions,
    ActionBarClear,
    ActionBarCount,
    ActionBarMenu,
} from "../action/index.ts";
import * as board from "../board/index.ts";
import {
    CalendarEvent,
    type CalendarRepeatChange,
    type CalendarRepeatExtent,
    EventCalendar,
    EventCalendarAgenda,
    EventCalendarBody,
    EventCalendarHeader,
    EventCalendarMonth,
    EventCalendarPreviewCard,
    EventCalendarRepeatDialog,
    EventCalendarTime,
    useEventCalendar,
} from "../event-calendar/index.ts";
import { Feed } from "../feed/index.ts";
import type { Scroll } from "../scroll-area/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    Gallery,
    GalleryItem,
    GalleryItemMedia,
    GalleryItemTitle,
    GridLayout,
} from "../gallery/index.ts";
import { useObjectNavigation } from "../object-chip/index.ts";
import { ObjectGroupIcon, ObjectGroupTitle } from "../object-group/index.ts";
import {
    ObjectList,
    ObjectListGroupCheck,
    ObjectListGroupCount,
    ObjectListGroupCreate,
    ObjectListGroupFold,
    ObjectListGroupHeader,
    ObjectListGroupTitle,
    ObjectListGroupTotal,
    ObjectListItem,
    ObjectListItemCheck,
    ObjectListItemFold,
    ObjectListItemIcon,
    type ObjectListItemProperties,
    ObjectListItemTitle,
    ObjectListItemValue,
    ObjectListRows,
    ObjectListState,
    ObjectListViewport,
} from "../object-list/index.ts";
import { ObjectFieldLabel } from "../object-properties/index.ts";
import {
    ObjectTable,
    ObjectTableRow,
    ObjectTableTitle,
    ObjectTableValue,
} from "../object-table/index.ts";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "../table/index.ts";
import {
    Timeline,
    TimelineAxis,
    TimelineBar,
    TimelineBarCard,
    TimelineBarHandle,
    TimelineBarList,
    TimelineBody,
    TimelineCorner,
    TimelineGrid,
    TimelineHeader,
    type TimelineItem,
    TimelineNow,
    TimelineRow,
    TimelineRowLabel,
    TimelineRowList,
    TimelineTrack,
} from "../timeline/index.ts";
import { OpenChange } from "../layer/index.ts";
import { Popover, PopoverContent, PopoverState } from "../popover/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";
import { LineText } from "../line-text/index.ts";

/** The least width of a gallery's card, so a phone shows two beside each other. */
const CARD_WIDTH = 160;

/** The ratio of a gallery's card, landscape as a photo or a drawing is. */
const CARD_RATIO = 4 / 3;

/** The height of a board's card, in pixels, until it is measured. */
const CARD_HEIGHT = 104;

/** The height of a feed's entry, in pixels, until it is measured: a line between its paddings. */
const ENTRY_HEIGHT = 36;

/** The length of an event placed by a single time, an hour as calendars create one by default. */
const HOUR = 60 * 60 * 1000;

/** The days a timeline of whole days opens on before today, enough to show what just passed. */
const DAYS_BEFORE = 3;

/** The days it opens on from today on, which make two weeks with those before. */
const DAYS_AFTER = 11;

/** The styles of a layout's displays. */
const styles = style.create({
    gallery: {
        flexGrow: 1,
        minHeight: 0,
        overflowY: "auto",
        padding: space[4],
    },
    board: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
        position: "relative",
        overflow: "hidden",
    },
    fill: {
        flexGrow: 1,
        minHeight: 0,
        height: "100%",
    },
    // shrink the columns to scroll their cards, which lanes take instead
    columns: {
        minHeight: 0,
    },
    table: {
        flexGrow: 1,
        minHeight: 0,
        overflow: "auto",
    },
    calendar: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
        paddingInline: space[3],
        paddingBlockEnd: space[3],
    },
    // fill the layout's height in place of the calendar's own
    days: {
        flexGrow: 1,
        height: "auto",
    },
    timeline: {
        flexGrow: 1,
        minHeight: 0,
    },
    entry: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingBlock: space[2],
        paddingInline: space[4],
    },
    // stack a card's title over its values
    card: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        minWidth: 0,
    },
    cardTitle: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
    },
    cardValues: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[2],
        color: color.mutedForeground,
    },
    identifier: {
        flexShrink: 0,
        marginInlineEnd: space[1],
        color: color.mutedForeground,
    },
    title: {
        flexGrow: 1,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** The objects a layout's display draws, and the list state its rows share. */
interface ObjectLayoutDisplayState<Row extends ObjectRow> {
    /** The objects, by the layout shown. */
    readonly query: LayoutQuery<Row>;
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The rows of a list or a tree, which keep their focus and selection. */
    readonly list: ObjectListState<Row>;
    /** Read the objects shown, in the layout's order. */
    readonly rows: Accessor<readonly Row[]>;
    /** What scrolls the objects: their own viewport, or the page around them. */
    readonly scroll: Scroll;
    /** Find an object shown by its id. */
    readonly rowOf: (id: string) => Row;
    /** Reference an object shown by its id, as actions on it take it. */
    readonly reference: (id: string) => ObjectReference;
    /** Read the ids of the objects shown that the tab selects. */
    readonly selected: Accessor<readonly string[]>;
    /** Select objects shown by their ids, in place of the tab's selection. */
    readonly select: (ids: readonly string[]) => void;
}

/** The display around a part, null outside one. */
const ObjectLayoutDisplayContext = createContext<unknown>(null);

/** Read the display around a part, its rows those of the query the display shows. */
function useDisplay<Row extends ObjectRow = ObjectRow>(): ObjectLayoutDisplayState<Row> {
    const display = present(
        useContext(ObjectLayoutDisplayContext),
        "a layout's display around the part",
    );

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the parts under a display state the row type of its query
    return display as ObjectLayoutDisplayState<Row>;
}

/** The properties of a layout's display. */
export interface ObjectLayoutDisplayProperties<Row extends ObjectRow> {
    /** The objects, by the layout shown. */
    readonly query: LayoutQuery<Row>;
    /** What scrolls the objects: their own viewport by default, or the page around them. */
    readonly scroll?: Scroll;
    /** Handle the person moving to an object in a list or a tree, such as to peek at it. */
    readonly onActiveChange?: (row: Row) => void;
    /** The displays it draws, each the default where absent. */
    readonly children?: JSX.Element;
}

/** Render the objects as the layout's display shows them, by the type's default items. */
export function ObjectLayoutDisplay<Row extends ObjectRow>(
    properties: ObjectLayoutDisplayProperties<Row>,
): JSX.Element {
    // follow the objects, and the list their rows share
    const query = properties.query;
    const object = query.catalog.type;
    const list = new ObjectListState<Row>({
        object,
        layout: () => query.layout(),
        groups: () => query.groups(),
        onLayoutChange: (layout) => void query.catalog.arrange(layout),
        ...(properties.onActiveChange === undefined
            ? {}
            : { onActiveChange: properties.onActiveChange }),
    });
    const scroll = properties.scroll ?? "self";
    const rows = createMemo(
        () =>
            query
                .groups()
                .flatMap((group) =>
                    group.walk().flatMap((each) => (each.groups.length === 0 ? each.rows : [])),
                ),
        {
            equals: (one, other) =>
                one.length === other.length && one.every((row, index) => row === other[index]),
        },
    );

    // find the objects shown, and the tab's selection of them
    const byId = createMemo(() => new Map(rows().map((row) => [row.id, row])));
    const rowOf = (id: string) => present(byId().get(id), `the object '${id}'`);
    const reference = (id: string) => object.reference(rowOf(id).scope, id);
    const selection = useSelection();
    const selected = createMemo(() =>
        selection.items().flatMap((each) => (byId().has(each.id) ? [each.id] : [])),
    );
    const select = (ids: readonly string[]) => selection.select(ids.map(reference));
    const state = { query, object, list, rows, scroll, rowOf, reference, selected, select };

    return (
        <ObjectLayoutDisplayContext value={state}>
            <Show
                when={properties.children}
                fallback={
                    <>
                        <ObjectLayoutTable />
                        <ObjectLayoutList />
                        <ObjectLayoutBoard />
                        <ObjectLayoutCalendar />
                        <ObjectLayoutTimeline />
                        <ObjectLayoutGallery />
                        <ObjectLayoutFeed />
                        <ObjectLayoutActionBar />
                    </>
                }
            >
                {properties.children}
            </Show>
        </ObjectLayoutDisplayContext>
    );
}

/** Report whether the layout shows a display kind. */
function useShows(kind: string): Accessor<boolean> {
    const display = useDisplay();

    return () => display.query.layout().display.kind === kind;
}

// ================================================================================
// List and tree
// ================================================================================

/** The properties of a list's display. */
export interface ObjectLayoutListProperties<Row extends ObjectRow> {
    /** Render an object's row, the type's default where absent. */
    readonly children?: (item: ObjectListItemProperties<Row>) => JSX.Element;
}

/** Render the objects as rows in their groups, nested where the layout nests them. */
export function ObjectLayoutList<Row extends ObjectRow>(
    properties: ObjectLayoutListProperties<Row>,
): JSX.Element {
    const shows = useShows("list");

    return (
        <Show when={shows()}>
            <ObjectLayoutRows {...properties} />
        </Show>
    );
}

/** Render the objects as the list's rows, with their group headings and bulk actions. */
function ObjectLayoutRows<Row extends ObjectRow>(
    properties: ObjectLayoutListProperties<Row>,
): JSX.Element {
    // total each group by the layout's totals, and create in it where the type creates
    const display = useDisplay<Row>();
    const { object, query } = display;
    const totals = () => Object.keys(query.layout().totals ?? {});
    const creation = object.creation();

    return (
        <ObjectList state={display.list}>
            <ObjectListViewport scroll={display.scroll}>
                <ObjectListRows
                    state={display.list}
                    heading={(section) => (
                        <ObjectListGroupHeader state={display.list} {...section}>
                            <ObjectListGroupCheck />
                            <ObjectListGroupFold />
                            <ObjectGroupIcon
                                object={object}
                                layout={query.layout()}
                                group={section.group}
                            />
                            <ObjectListGroupTitle />
                            <ObjectListGroupCount />
                            <For each={totals()}>
                                {(name) => (
                                    <ObjectListGroupTotal totals={query.totals()} name={name} />
                                )}
                            </For>
                            <Show when={creation}>
                                {(action) => <ObjectListGroupCreate action={action()} />}
                            </Show>
                        </ObjectListGroupHeader>
                    )}
                >
                    {(item) =>
                        properties.children === undefined ? (
                            <ObjectLayoutListItem {...item} />
                        ) : (
                            properties.children(item)
                        )
                    }
                </ObjectListRows>
            </ObjectListViewport>
        </ObjectList>
    );
}

/** The properties of an object's default row. */
export interface ObjectLayoutListItemProperties extends ObjectListItemProperties<ObjectRow> {
    /** The marks after the title, such as a badge, none by default. */
    readonly children?: JSX.Element;
}

/** Render an object's default row: its check, fold, icon and title, then the values shown. */
export function ObjectLayoutListItem(properties: ObjectLayoutListItemProperties): JSX.Element {
    const display = useDisplay();
    const appearance = useAppearance(display.object);

    return (
        <ObjectListItem {...omit(properties, "item", "depth", "onPick", "children")}>
            {/* Check, the fold, then the icon and title, indented under the parent */}
            <ObjectListItemCheck />
            <ObjectListItemFold />
            <ObjectListItemIcon>
                <ChoiceIcon
                    choice={{ value: properties.item.id, ...appearance(properties.item) }}
                />
            </ObjectListItemIcon>
            <ObjectListItemTitle>
                <LineText text={appearance(properties.item).title} />
            </ObjectListItemTitle>

            {/* Marks the caller adds after the title */}
            {properties.children}

            {/* Values the layout shows */}
            <For each={display.query.fields()}>
                {(name) => (
                    <ObjectListItemValue
                        object={display.object}
                        row={properties.item}
                        name={name}
                        properties={display.query.catalog.properties()}
                    />
                )}
            </For>
        </ObjectListItem>
    );
}

// ================================================================================
// Bulk actions
// ================================================================================

/** The properties of a display's bar of bulk actions. */
export interface ObjectLayoutActionBarProperties {
    /** The actions on the selected objects, their count, menu and clearing where absent. */
    readonly children?: JSX.Element;
}

/** Render the actions on the objects shown that the tab selects, in any display. */
export function ObjectLayoutActionBar(properties: ObjectLayoutActionBarProperties): JSX.Element {
    const display = useDisplay();

    return (
        <ActionBar
            items={display.selected()}
            reference={display.reference}
            onClear={() => display.select([])}
        >
            <Show
                when={properties.children}
                fallback={
                    <>
                        <ActionBarCount />
                        <ActionBarActions />
                        <ActionBarMenu />
                        <ActionBarClear />
                    </>
                }
            >
                {properties.children}
            </Show>
        </ActionBar>
    );
}

// ================================================================================
// Table
// ================================================================================

/** The row a table's columns render a cell of, null in its header. */
const TableRowContext = createContext<Accessor<ObjectRow> | null>(null);

/** Render a table's column of what the objects' own fields do not hold, such as a role's access. */
export function ObjectLayoutTableColumn(properties: {
    /** The heading. */
    readonly title: string;
    /** Render an object's cell. */
    readonly children: (row: ObjectRow) => JSX.Element;
}): JSX.Element {
    const row = useContext(TableRowContext);

    return row === null ? (
        <TableHead>{properties.title}</TableHead>
    ) : (
        <TableCell>{properties.children(row())}</TableCell>
    );
}

/** Render the objects as a table, a column per value the layout shows, while it shows a table. */
export function ObjectLayoutTable(properties: {
    /** The columns after those of the layout. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // follow the display while it shows a table
    const display = useDisplay();
    const shows = useShows("table");
    const locale = useLocale();

    return (
        <Show when={shows()}>
            <div {...style.attrs(styles.table)}>
                <ObjectTable object={display.object}>
                    {/* Columns */}
                    <TableHeader>
                        <TableRow>
                            <TableHead>
                                {locale().capitalize(
                                    locale().render(display.object.declared.title, { count: 1 }),
                                )}
                            </TableHead>
                            <For each={display.query.fields()}>
                                {(name) => (
                                    <TableHead>
                                        <ObjectFieldLabel object={display.object} name={name} />
                                    </TableHead>
                                )}
                            </For>
                            {properties.children}
                        </TableRow>
                    </TableHeader>

                    {/* Objects */}
                    <TableBody>
                        <For each={display.rows()} keyed={(row) => row.id}>
                            {(row) => (
                                <ObjectTableRow object={display.object} row={row()}>
                                    <TableCell>
                                        <ObjectTableTitle object={display.object} row={row()} />
                                    </TableCell>
                                    <For each={display.query.fields()}>
                                        {(name) => (
                                            <TableCell>
                                                <ObjectTableValue
                                                    object={display.object}
                                                    row={row()}
                                                    name={name}
                                                />
                                            </TableCell>
                                        )}
                                    </For>
                                    <TableRowContext value={row}>
                                        {properties.children}
                                    </TableRowContext>
                                </ObjectTableRow>
                            )}
                        </For>
                    </TableBody>
                </ObjectTable>
            </div>
        </Show>
    );
}

// ================================================================================
// Gallery
// ================================================================================

/** The properties of a gallery's display. */
export interface ObjectLayoutGalleryProperties<Row extends ObjectRow> {
    /** Render an object's card, the type's default where absent. */
    readonly children?: (row: Row) => JSX.Element;
}

/** Render the objects as cards that open them, while the layout shows a gallery. */
export function ObjectLayoutGallery<Row extends ObjectRow>(
    properties: ObjectLayoutGalleryProperties<Row>,
): JSX.Element {
    // follow the display while it shows a gallery
    const display = useDisplay<Row>();
    const shows = useShows("gallery");
    const locale = useLocale();

    return (
        <Show when={shows()}>
            <div {...style.attrs(styles.gallery)}>
                <Gallery
                    aria-label={locale().render(display.query.layout().title)}
                    each={display.rows()}
                    ratio={() => CARD_RATIO}
                    layout={new GridLayout({ minimum: CARD_WIDTH, ratio: CARD_RATIO })}
                >
                    {(row) =>
                        properties.children === undefined ? (
                            <ObjectLayoutGalleryItem row={row()} />
                        ) : (
                            properties.children(row())
                        )
                    }
                </Gallery>
            </div>
        </Show>
    );
}

/** The properties of an object's card. */
export interface ObjectLayoutGalleryItemProperties {
    /** The object. */
    readonly row: ObjectRow;
    /** The card's media, the object's icon on its plate where absent. */
    readonly children?: JSX.Element;
}

/** Render an object's card: its media over its title, opening the object. */
export function ObjectLayoutGalleryItem(
    properties: ObjectLayoutGalleryItemProperties,
): JSX.Element {
    // open the object by its link, where the frame links it
    const display = useDisplay();
    const appearance = useAppearance(display.object);
    const navigation = useObjectNavigation();
    const reference = () => display.object.reference(properties.row.scope, properties.row.id);
    const open = () => {
        const link = navigation.link(display.object.page(properties.row));

        return link === undefined
            ? {}
            : { link, label: TITLE_LINE.plain(appearance(properties.row).title) };
    };

    return (
        <GalleryItem reference={reference()} {...open()}>
            <Show
                when={properties.children}
                fallback={
                    <GalleryItemMedia>
                        <ChoiceIcon
                            choice={{ value: properties.row.id, ...appearance(properties.row) }}
                        />
                    </GalleryItemMedia>
                }
            >
                {properties.children}
            </Show>
            <GalleryItemTitle>
                <LineText text={appearance(properties.row).title} />
            </GalleryItemTitle>
        </GalleryItem>
    );
}

// ================================================================================
// Board
// ================================================================================

/** The properties of a board's display. */
export interface ObjectLayoutBoardProperties<Row extends ObjectRow> {
    /** Render an object's card, the type's default where absent. */
    readonly children?: (row: Row) => JSX.Element;
}

/** Render the objects as cards in a column per group, while the layout shows a board. */
export function ObjectLayoutBoard<Row extends ObjectRow>(
    properties: ObjectLayoutBoardProperties<Row>,
): JSX.Element {
    const shows = useShows("board");

    return (
        <Show when={shows()}>
            <ObjectLayoutBoardColumns {...properties} />
        </Show>
    );
}

/** Render the board's columns and lanes, moving and creating cards by the type's actions. */
function ObjectLayoutBoardColumns<Row extends ObjectRow>(
    properties: ObjectLayoutBoardProperties<Row>,
): JSX.Element {
    // find the group of a column, or of its cell in a lane, which a new card takes its values from
    const display = useDisplay<Row>();
    const { object, query } = display;
    const locale = useLocale();
    const context = useActionContext();
    const actions = useActions();
    const navigation = useObjectNavigation();
    const groups = () => query.groups();
    const lanes = createMemo(() => ObjectGroup.lanes(groups()));
    const groupOf = (column: string, lane: string | undefined) => {
        const outer = present(
            groups().find((group) => group.key === column),
            `the group '${column}'`,
        );
        const inner = lanes().find((each) => JSON.stringify(each.value) === lane);

        return inner === undefined ? outer : outer.cell(inner);
    };
    const { rowOf, reference } = display;

    // label a column by its group's value now, and read a card's text as typeahead reads it
    const label = (group: ObjectGroup<Row>) =>
        Choice.group(object, query.layout(), group, context(), locale()).title;
    const appearance = useAppearance(object);
    const textOf = (id: string) => TITLE_LINE.plain(appearance(rowOf(id)).title);

    // move objects into a cell after a card where their states reach its column, and create one
    //  first or last there, with the cell's values
    let element: HTMLDivElement | undefined;
    const move = object.movement();
    const create = object.creation();
    const valuesOf = (cell: board.BoardCell) =>
        object.defaults(query.layout(), context(), groupOf(cell.column, cell.lane));
    const onMove =
        (action: Action) =>
        ({ ids, previous, ...cell }: board.BoardMove) => {
            actions.start(action, element ?? null, {
                ...valuesOf(cell),
                ...action.on(ids.map(reference)),
                after: previous ?? null,
            });
        };
    const isAllowed = (id: string, column: string) =>
        object.allows(
            rowOf(id),
            object.defaults(query.layout(), context(), groupOf(column, undefined)),
        );
    const onCreate =
        (action: Action) =>
        ({ title, position, ...cell }: board.BoardDraft) =>
            actions.start(action, element ?? null, {
                ...valuesOf(cell),
                title,
                ...(position === "start" ? { after: null } : {}),
            });

    // render a cell's cards: a column's, or a lane's under a column
    const cards = (group: ObjectGroup<Row>) => (
        <board.BoardColumnContent
            each={group.rows}
            itemKey={(row) => row.id}
            estimateSize={() => CARD_HEIGHT}
            textOf={textOf}
        >
            {(row) =>
                properties.children === undefined ? (
                    <ObjectLayoutBoardItem row={row} />
                ) : (
                    properties.children(row)
                )
            }
        </board.BoardColumnContent>
    );

    return (
        <div {...style.attrs(styles.board)} ref={(each) => (element = each)}>
            <board.Board
                label={locale().render(query.layout().title)}
                scroll={display.scroll}
                xstyle={styles.fill}
                order={Object.keys(query.layout().orderBy ?? {}).length === 0 ? "manual" : "sorted"}
                selection={{
                    multiple: true,
                    behavior: "replace",
                    value: display.selected(),
                    onValueChange: display.select,
                }}
                reference={reference}
                onAction={(id) => navigation.open(object.page(rowOf(id)), "here")}
                {...(move === undefined ? {} : { onItemMove: onMove(move), isAllowed })}
                {...(create === undefined ? {} : { onCreate: onCreate(create) })}
            >
                <board.BoardColumnList xstyle={lanes().length === 0 && styles.columns}>
                    {/* Columns, with their cards where the board has no lanes */}
                    <For each={groups()} keyed={(group) => group.key}>
                        {(group) => (
                            <board.BoardColumn id={group().key} label={label(group())}>
                                <board.BoardColumnHeader>
                                    <ObjectGroupIcon
                                        object={object}
                                        layout={query.layout()}
                                        group={group()}
                                    />
                                    <ObjectGroupTitle
                                        object={object}
                                        layout={query.layout()}
                                        group={group()}
                                    />
                                    <board.BoardColumnCount />
                                    <board.BoardColumnAdd />
                                </board.BoardColumnHeader>
                                <Show when={lanes().length === 0}>
                                    <Show when={create !== undefined}>
                                        <board.BoardComposer position="start" />
                                    </Show>
                                    {cards(group())}
                                    <Show when={create !== undefined}>
                                        <board.BoardComposer />
                                    </Show>
                                </Show>
                            </board.BoardColumn>
                        )}
                    </For>
                </board.BoardColumnList>

                {/* Lanes, one per value of the groups inside the columns */}
                <For each={lanes()} keyed={(lane) => JSON.stringify(lane.value)}>
                    {(lane) => (
                        <board.BoardLane id={JSON.stringify(lane().value)} label={label(lane())}>
                            <board.BoardLaneHeader>
                                <board.BoardLaneCollapse />
                                <ObjectGroupIcon
                                    object={object}
                                    layout={query.layout()}
                                    group={lane()}
                                />
                                <ObjectGroupTitle
                                    object={object}
                                    layout={query.layout()}
                                    group={lane()}
                                />
                                <board.BoardLaneCount />
                            </board.BoardLaneHeader>
                            <board.BoardLaneRow>
                                <For each={groups()} keyed={(group) => group.key}>
                                    {(group) => (
                                        <board.BoardLaneCell column={group().key}>
                                            {cards(group().cell(lane()))}
                                            <Show when={create !== undefined}>
                                                <board.BoardComposer />
                                            </Show>
                                        </board.BoardLaneCell>
                                    )}
                                </For>
                            </board.BoardLaneRow>
                        </board.BoardLane>
                    )}
                </For>
            </board.Board>
        </div>
    );
}

/** The properties of an object's card on a board. */
export interface ObjectLayoutBoardItemProperties {
    /** The object. */
    readonly row: ObjectRow;
}

/** Render an object's default card: its icon and title, then the values the layout shows. */
export function ObjectLayoutBoardItem(properties: ObjectLayoutBoardItemProperties): JSX.Element {
    // show the fields with a value
    const display = useDisplay();
    const appearance = useAppearance(display.object);
    const shown = () =>
        display.query
            .fields()
            .filter((name) => display.object.value(properties.row, name) !== undefined);

    return (
        <board.BoardItem
            id={properties.row.id}
            label={TITLE_LINE.plain(appearance(properties.row).title)}
        >
            <div {...style.attrs(styles.card)}>
                <board.BoardItemTitle xstyle={styles.cardTitle}>
                    <ChoiceIcon
                        choice={{ value: properties.row.id, ...appearance(properties.row) }}
                    />
                    <LineText text={appearance(properties.row).title} />
                </board.BoardItemTitle>
                <Show when={shown().length > 0}>
                    <div {...style.attrs(text.xs, styles.cardValues)}>
                        <For each={shown()}>
                            {(name) => (
                                <ObjectFieldValue
                                    object={display.object}
                                    row={properties.row}
                                    name={name}
                                    properties={display.query.catalog.properties()}
                                />
                            )}
                        </For>
                    </div>
                </Show>
            </div>
        </board.BoardItem>
    );
}

// ================================================================================
// Calendar
// ================================================================================

/** The properties of a calendar's display. */
export interface ObjectLayoutCalendarProperties<Row extends ObjectRow> {
    /** Render the card a press on an object opens, the object's page opened where absent. */
    readonly children?: (row: Accessor<Row>) => JSX.Element;
}

/** Render the objects on the days of the layout's time or date field, while it shows a calendar. */
export function ObjectLayoutCalendar<Row extends ObjectRow>(
    properties: ObjectLayoutCalendarProperties<Row>,
): JSX.Element {
    const shows = useShows("calendar");

    return (
        <Show when={shows()}>
            <ObjectLayoutCalendarDays {...properties} />
        </Show>
    );
}

/** Render the calendar's events, moving each object's time as the person drags it. */
function ObjectLayoutCalendarDays<Row extends ObjectRow>(
    properties: ObjectLayoutCalendarProperties<Row>,
): JSX.Element {
    // read the field placing the objects, and the type's times where it starts them
    const display = useDisplay<Row>();
    const { object, query } = display;
    const locale = useLocale();
    const actions = useActions();
    const navigation = useObjectNavigation();
    const appearance = useAppearance(object);
    const by = (): string => {
        const shown = query.layout().display;
        if (shown.kind !== "calendar") {
            throw new TypeError("a calendar's days need a layout that shows a calendar");
        }

        return shown.by;
    };
    const isDate = () => present(object.fields[by()], `the field '${by()}'`).type === "date";
    const timed = () => (object.timed?.property === by() ? object.timed : undefined);
    const { clock } = useEnvironment();
    const moment = () => ({ now: clock.now(), timeZone: locale().timeZone });

    // read the parent of a nested object, none for one without
    const parentOf = (row: ObjectRow): ObjectReference | undefined => {
        const parent = object.parent === undefined ? null : row["parent"];

        return parent === null || parent === undefined ? undefined : ObjectReference.parse(parent);
    };

    // follow the parents, which color the objects without a color
    const parents = useObjects(() => {
        // take each parent once
        const references = display.rows().flatMap((row) => parentOf(row) ?? []);

        return [...new Map(references.map((each) => [ObjectReference.key(each), each])).values()];
    });

    // read each parent's color
    const context = useActionContext();
    const parentColors = createMemo(
        () =>
            new Map(
                parents().map((parent) => [
                    parent.row.id,
                    parent.type.appearance(
                        parent.row,
                        { ...context(), scope: parent.row.scope },
                        locale(),
                    ).color,
                ]),
            ),
    );

    // color an object itself, else by its parent
    const colorOf = (row: ObjectRow): { readonly color?: Hue } => {
        // take the parent's color for an object without one
        const parent = parentOf(row);
        const inherited = parent === undefined ? undefined : parentColors().get(parent.id);
        const hue = Hue.safeParse(appearance(row).color ?? inherited);

        return hue.success ? { color: hue.data } : {};
    };

    // place each object over its period, on the day of its date, or for the hour of its time
    const events = createMemo((): CalendarEvent[] =>
        display.rows().flatMap((row): CalendarEvent[] => {
            // place a timed object over its period, the calendar repeating it
            const { title } = appearance(row);
            const times = timed();
            const period = times?.period(row, moment());
            if (times !== undefined && period !== undefined) {
                const { timeZone } = moment();
                const repeat = times.repeats(row);
                const event = {
                    key: row.id,
                    title,
                    ...colorOf(row),
                    ...(repeat === undefined ? {} : { repeat }),
                };

                return times.isWholeDay(row)
                    ? [
                          {
                              ...event,
                              start: TimeZone.date(timeZone, period.start),
                              end: TimeZone.date(timeZone, period.end - 1),
                          },
                      ]
                    : [{ ...event, ...period, timeZone: times.zone(row, timeZone) }];
            }

            // leave out an object without a value
            const value = row[by()];
            if (times !== undefined || value === undefined || value === null) {
                return [];
            }
            // take the day of a date
            else if (isDate()) {
                const day = PlainDate.parse(value);

                return [{ key: row.id, title, ...colorOf(row), start: day, end: day }];
            }

            // take the hour a time starts
            const start = schema.number().parse(value);

            return [{ key: row.id, title, ...colorOf(row), start, end: start + HOUR }];
        }),
    );
    const { rowOf, reference } = display;

    // move an object by one update of its period, else its field by its setter
    let element: HTMLDivElement | undefined;
    const updater = () => {
        const times = timed();
        const inputs = [
            ...(times?.inputs ?? []),
            ...(times?.repeat === undefined ? [] : [times.repeat]),
        ];

        return times === undefined ? undefined : object.updater(inputs);
    };
    const isMovable = () =>
        timed() === undefined ? object.isSettable(by()) : updater() !== undefined;
    const onEventChange = (event: CalendarEvent) => {
        // move a period and its repeat, a day's end through its last instant
        const times = timed();
        const update = updater();
        if (times !== undefined && update !== undefined) {
            const { timeZone } = moment();
            const period = CalendarEvent.isTimed(event)
                ? { start: event.start, end: event.end }
                : {
                      start: TimeZone.instant(timeZone, event.start, "00:00"),
                      end: TimeZone.instant(
                          timeZone,
                          PlainDate.add(event.end, { days: 1 }),
                          "00:00",
                      ),
                  };
            const { repeat } = times;
            actions.start(update, element ?? null, {
                ...update.on([reference(event.key)]),
                ...times.values(rowOf(event.key), period, moment()),
                ...(repeat === undefined || event.repeat === undefined
                    ? {}
                    : { [repeat]: event.repeat }),
            });
        }
        // move a value by its setter
        else {
            const setter = object.setter(by());
            actions.start(setter, element ?? null, {
                ...setter.on([reference(event.key)]),
                [by()]: event.start,
            });
        }
    };

    // ask how many repeats a move takes, and split the series or move all of it
    const [change, setChange] = createSignal<CalendarRepeatChange | undefined>(undefined);
    const canSplit = () => isMovable() && object.methods["split"] !== undefined;
    const choose = (extent: CalendarRepeatExtent, chosen: CalendarRepeatChange) => {
        // move the whole series
        setChange(undefined);
        if (extent === "all") {
            onEventChange(chosen.all());
            return;
        }

        // split the series at the repeat, where the person left it
        const action = object.action("split");
        const { start, end } = chosen.moved;
        actions.start(action, element ?? null, {
            ...action.on([reference(chosen.event.key)]),
            date: chosen.recurrenceId,
            take: extent,
            period: { start, end },
        });
    };

    // create an object over the span the person sweeps
    const creation = object.creation();
    const onCreate = (span: TimeScale) => {
        // write the period, else the day or the time it starts
        const { timeZone } = moment();
        const start = isDate() ? TimeZone.date(timeZone, span.start) : span.start;
        const values = timed()?.place(span, moment()) ?? { [by()]: start };
        actions.start(present(creation, "the creation"), element ?? null, values);
    };

    // open the card beside the pressed object, else the object's page
    const card = new PopoverState<string>();
    const carded = () => display.rows().find((row) => row.id === card.state.payload());
    const onAction = (key: string, _date: PlainDate | undefined, pressed: HTMLElement | null) => {
        if (properties.children === undefined || pressed === null) {
            navigation.open(object.page(rowOf(key)), "here");
        } else {
            const trigger = { element: pressed, payload: key };
            card.open(new OpenChange("trigger-press", undefined, trigger));
        }
    };

    return (
        <div {...style.attrs(styles.calendar)} ref={(each) => (element = each)}>
            <EventCalendar
                xstyle={styles.days}
                aria-label={locale().render(query.layout().title)}
                events={events()}
                timeZone={locale().timeZone}
                reference={reference}
                onAction={onAction}
                {...(creation === undefined ? {} : { onCreate })}
                {...(isMovable() ? { onEventChange } : {})}
                {...(canSplit() ? { onRepeatChange: setChange } : {})}
            >
                <ObjectLayoutCalendarWindow />
                <EventCalendarHeader />
                <EventCalendarBody>
                    <EventCalendarMonth />
                    <EventCalendarTime />
                    <EventCalendarAgenda />
                    <Show when={properties.children === undefined}>
                        <EventCalendarPreviewCard />
                    </Show>
                </EventCalendarBody>
            </EventCalendar>

            {/* The pressed object's card */}
            <Popover state={card}>
                <PopoverContent side="right" align="start">
                    <Show when={carded()}>{(row) => properties.children?.(row)}</Show>
                </PopoverContent>
            </Popover>

            {/* How many repeats a move takes */}
            <EventCalendarRepeatDialog
                change={change()}
                timeZone={locale().timeZone}
                onChoose={choose}
                onCancel={() => setChange(undefined)}
            />
        </div>
    );
}

/** Report the days the calendar shows to the query, which reads their objects alone. */
function ObjectLayoutCalendarWindow(): JSX.Element {
    // read from the first day's start to the start of the day after the last
    const display = useDisplay();
    const calendar = useEventCalendar();
    createEffect(
        () => ({ range: calendar.range(), zone: calendar.timeZone() }),
        ({ range, zone }) =>
            display.query.setWindow({
                start: TimeZone.instant(zone, range.from, "00:00"),
                end: TimeZone.instant(zone, PlainDate.add(range.to, { days: 1 }), "00:00"),
            }),
    );

    return <></>;
}

// ================================================================================
// Timeline
// ================================================================================

/** Render the objects as bars over their periods, while the layout shows a timeline. */
export function ObjectLayoutTimeline(): JSX.Element {
    // wait for the rows, whose span the timeline opens at
    const display = useDisplay();
    const shows = useShows("timeline");
    const rows = () => (shows() ? display.rows() : undefined);

    return (
        <Show when={rows()}>
            <ObjectLayoutTimelineBars />
        </Show>
    );
}

/** Render a bar per object over its period, beside its identifier and title. */
function ObjectLayoutTimelineBars(): JSX.Element {
    // place each object over its period, without those missing a start or an end
    const display = useDisplay();
    const { object, query } = display;
    const locale = useLocale();
    const navigation = useObjectNavigation();
    const appearance = useAppearance(object);
    const timed = present(object.timed, `the times of ${object.name}`);
    const { clock } = useEnvironment();
    const moment = () => ({ now: clock.now(), timeZone: locale().timeZone });

    // color each bar by its state, where the type has one
    const state = Object.entries(object.fields).find(([, field]) => field.type === "state");
    const colorOf = (row: JsonObject): { readonly color?: Hue } => {
        const value = state === undefined ? undefined : row[state[0]];
        const hue =
            state === undefined || typeof value !== "string"
                ? undefined
                : state[1].choice(value, locale()).color;

        return hue === undefined ? {} : { color: Hue.parse(hue) };
    };
    const items = createMemo((): TimelineItem[] =>
        display.rows().flatMap((row) => {
            const period = timed.period(row, moment());

            return period === undefined
                ? []
                : [
                      {
                          key: row.id,
                          label: TITLE_LINE.plain(appearance(row).title),
                          ...colorOf(row),
                          ...period,
                      },
                  ];
        }),
    );
    const { rowOf, reference } = display;

    // open whole days on two weeks around today
    const daily = () => {
        // read midnights in the reader's zone
        const { now, timeZone } = moment();
        const today = TimeZone.date(timeZone, now);
        const midnight = (days: number) =>
            TimeZone.instant(timeZone, PlainDate.add(today, { days }), "00:00");

        return {
            snap: "day" as const,
            defaultWindow: { start: midnight(-DAYS_BEFORE), end: midnight(DAYS_AFTER) },
        };
    };

    // resize the bars of objects with an end of their own
    const isResizable = timed.field !== undefined || timed.inputs.length > 1;

    // move or resize each changed bar by one update of its start and end, where one takes both
    const actions = useActions();
    let element: HTMLDivElement | undefined;
    const update = object.updater(timed.inputs);
    const onItemsChange = (action: Action) => (changed: readonly TimelineItem[]) => {
        for (const item of changed) {
            const start = present(item.start, `the start of '${item.key}'`);
            const end = present(item.end, `the end of '${item.key}'`);
            actions.start(action, element ?? null, {
                ...action.on([reference(item.key)]),
                ...timed.values(rowOf(item.key), { start, end }, moment()),
            });
        }
    };

    return (
        <Timeline
            ref={(each: HTMLDivElement) => (element = each)}
            items={items()}
            {...(timed.isDaily ? daily() : {})}
            {...(update === undefined ? {} : { onItemsChange: onItemsChange(update) })}
            aria-label={locale().render(query.layout().title)}
            reference={reference}
            onAction={(key) => navigation.open(object.page(rowOf(key)), "here")}
            xstyle={styles.timeline}
        >
            {/* Columns */}
            <TimelineHeader>
                <TimelineCorner>
                    {locale().capitalize(locale().render(object.declared.title, { count: 1 }))}
                </TimelineCorner>
                <TimelineAxis />
            </TimelineHeader>

            {/* Bars */}
            <TimelineBody>
                <TimelineGrid />
                <TimelineNow />
                <TimelineRowList>
                    {(node) => (
                        <TimelineRow>
                            {/* Identifier and title */}
                            <TimelineRowLabel>
                                <Show when={object.isIdentified}>
                                    <span {...style.attrs(styles.identifier)}>
                                        <ObjectFieldValue
                                            object={object}
                                            row={rowOf(node().item.key)}
                                            name="number"
                                            properties={query.catalog.properties()}
                                        />
                                    </span>
                                </Show>
                                <span {...style.attrs(styles.title)}>
                                    <LineText text={appearance(rowOf(node().item.key)).title} />
                                </span>
                            </TimelineRowLabel>

                            {/* Bar, whose row says its title */}
                            <TimelineTrack>
                                <TimelineBarList>
                                    {() => (
                                        <TimelineBar variant="line">
                                            <TimelineBarCard />
                                            <Show when={isResizable}>
                                                <TimelineBarHandle edge="start" />
                                                <TimelineBarHandle edge="end" />
                                            </Show>
                                        </TimelineBar>
                                    )}
                                </TimelineBarList>
                            </TimelineTrack>
                        </TimelineRow>
                    )}
                </TimelineRowList>
            </TimelineBody>
        </Timeline>
    );
}

// ================================================================================
// Feed
// ================================================================================

/** The properties of a feed's display. */
export interface ObjectLayoutFeedProperties<Row extends ObjectRow> {
    /** Render an event's entry, the type's default where absent. */
    readonly children?: (row: Row) => JSX.Element;
}

/** Render the objects as entries, newest first, while the layout shows a feed. */
export function ObjectLayoutFeed<Row extends ObjectRow>(
    properties: ObjectLayoutFeedProperties<Row>,
): JSX.Element {
    // follow the display while it shows a feed
    const display = useDisplay<Row>();
    const shows = useShows("feed");
    const locale = useLocale();
    const appearance = useAppearance(display.object);

    return (
        <Show when={shows()}>
            <Feed
                aria-label={locale().render(display.query.layout().title)}
                each={display.rows()}
                itemKey={(row) => row.id}
                label={(row) => TITLE_LINE.plain(appearance(row).title)}
                estimateSize={() => ENTRY_HEIGHT}
                scroll={display.scroll}
            >
                {(row) =>
                    properties.children === undefined ? (
                        <ObjectLayoutFeedItem row={row} />
                    ) : (
                        properties.children(row)
                    )
                }
            </Feed>
        </Show>
    );
}

/** The properties of an event's entry in a feed. */
export interface ObjectLayoutFeedItemProperties {
    /** The event. */
    readonly row: ObjectRow;
}

/** Render an event's default entry: its icon and title, then the values the layout shows. */
export function ObjectLayoutFeedItem(properties: ObjectLayoutFeedItemProperties): JSX.Element {
    const display = useDisplay();
    const appearance = useAppearance(display.object);

    return (
        <div {...style.attrs(text.sm, styles.entry)}>
            {/* Icon and title */}
            <ChoiceIcon choice={{ value: properties.row.id, ...appearance(properties.row) }} />
            <span {...style.attrs(styles.title)}>
                <LineText text={appearance(properties.row).title} />
            </span>

            {/* Values the layout shows */}
            <For each={display.query.fields()}>
                {(name) => (
                    <ObjectFieldValue
                        object={display.object}
                        row={properties.row}
                        name={name}
                        properties={display.query.catalog.properties()}
                    />
                )}
            </For>
        </div>
    );
}
