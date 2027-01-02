import {
    type Action,
    Choice,
    Layout,
    ObjectAppearance,
    type ObjectDisplay,
    ObjectGroup,
    type ObjectRow,
    type ObjectType,
    Place,
    type Timed,
    TITLE_LINE,
    type ValueType,
} from "@destack/object";
import * as style from "@destack/style";
import { Hue } from "@destack/style";
import { ObjectReference } from "@destack/sync";
import type { JsonCondition, Moment } from "@destack/db";
import type { TypeLayout } from "@destack/object/client";
import {
    canonicalize,
    isSameList,
    type JsonObject,
    type JsonValue,
    PlainDate,
    present,
    type Repeat,
    schema,
    type TimeScale,
    TimeZone,
    WEEK_DAYS,
} from "@destack/schema";
import { text } from "@destack/theme/text";
import { color, icon, size, space } from "@destack/theme/tokens.stylex";
import { LINK_TYPE } from "../drag/index.ts";
import { type ObjectLayoutDrop, useObjectLayoutDrop, useObjectLayoutTransfer } from "./transfer.ts";
import { bar } from "../shell/bands.stylex.ts";
import { createContainer, createNarrow } from "../position/index.ts";
import {
    type Accessor,
    ActionRegistry,
    createContext,
    createDeferred,
    createEffect,
    createMemo,
    createSignal,
    For,
    handle,
    type JSX,
    LayoutCatalog,
    type LayoutQuery,
    Loading,
    mapArray,
    omit,
    onCleanup,
    place,
    QueryStatus,
    Show,
    untrack,
    useActionContext,
    useActions,
    useAppearance,
    useClient,
    useContext,
    useEnvironment,
    useLocale,
    useLocation,
    useObjects,
    useQuery,
    useSelection,
    useObjectRelations,
} from "@destack/view";
import {
    ActionBar,
    ActionBarActions,
    ActionBarClear,
    ActionBarCount,
    ActionBarMenu,
} from "../action/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import * as board from "../board/index.ts";
import {
    type CalendarDrop,
    CalendarSpan,
    CalendarEvent,
    CalendarRepeatChange,
    type CalendarRepeatExtent,
    CalendarRepeatRemoval,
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
import { Calendar } from "../calendar/index.ts";
import { Feed, FeedItems } from "../feed/index.ts";
import { LoadMore } from "../load-more/index.ts";
import type { Scroll } from "../scroll-area/index.ts";
import { ObjectRowIcon } from "../avatar/index.ts";
import {
    Gallery,
    GalleryItem,
    GalleryItemMedia,
    GalleryItemTitle,
    GridLayout,
} from "../gallery/index.ts";
import { useFrame } from "../frame/context.ts";
import {
    type ObjectNavigation,
    ObjectNavigationContext,
    useObjectNavigation,
} from "../object-chip/index.ts";
import { FramePlacement } from "@destack/view/frame";
import { ObjectCover } from "../object-cover/index.ts";
import { ObjectChart, ObjectChartSelection } from "../object-chart/index.ts";
import { ObjectGroupIcon, ObjectGroupTitle } from "../object-group/index.ts";
import {
    ObjectList,
    type ObjectListColumn,
    ObjectListColumnsContext,
    ObjectListGroupCheck,
    ObjectListGroupCount,
    ObjectListGroupCreate,
    ObjectListGroupFold,
    ObjectListGroupHeader,
    ObjectListGroupTitle,
    ObjectListGroupTotal,
    ObjectListItem,
    ObjectListItemActions,
    ObjectListItemAvatar,
    ObjectListItemByline,
    ObjectListItemContent,
    ObjectListItemControl,
    ObjectListItemEnd,
    ObjectListItemLast,
    ObjectListItemExcerpt,
    ObjectListItemSubtitle,
    ObjectListItemText,
    ObjectListItemIcon,
    type ObjectListItemProperties,
    ObjectListItemTitle,
    ObjectListItemUnread,
    ObjectListItemValue,
    ObjectListLetters,
    ObjectListRows,
    ObjectListState,
    ObjectListViewport,
} from "../object-list/index.ts";
import { ObjectFieldLabel } from "../object-properties/index.ts";
import {
    ObjectTable,
    ObjectTableRow,
    ObjectTableRows,
    ObjectTableTitle,
    ObjectTableValue,
} from "../object-table/index.ts";
import type { SortableMove } from "../sortable/index.ts";
import { TableCell, TableHead, TableHeader, TableRow } from "../table/index.ts";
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
import { SkeletonText } from "../skeleton/index.ts";
import { ObjectFieldValue, usePeriod, writeValue } from "../value-field/index.ts";
import { SearchContext } from "../highlight/index.ts";
import { LineText } from "../line-text/index.ts";

/** An object of any type as a client reads it. */
const ROW = schema.object({ id: schema.string(), scope: schema.string() }).catchall(schema.json());

/** The least width of a gallery's card, which fits a title of about 25 letters. */
const CARD_WIDTH = 224;

/** The gap between the cards of a gallery, the gap of Home's cards. */
const CARD_GAP = 12;

/** The ratio of a gallery's card, landscape as a photo or a drawing is. */
const CARD_RATIO = 4 / 3;

/** The height of a board's card, in pixels, until it is measured. */
const CARD_HEIGHT = 104;

/** The height of a feed's entry, in pixels, until it is measured: a line between its paddings. */
const ENTRY_HEIGHT = 36;

/** The lines shown while a pressed object's card loads: its title, its time and its place. */
const CARD_LINES = 3;

/** The length of an event placed by a single time, an hour as calendars create one by default. */
const HOUR = 60 * 60 * 1000;

/** The days a timeline of whole days opens on before today, enough to show what just passed. */
const DAYS_BEFORE = 3;

/** The days it opens on from today on, which make two weeks with those before. */
const DAYS_AFTER = 11;

/** The kinds of values a list lines up in columns, by the edge they line up on. */
const COLUMN_ALIGNMENTS: Partial<Record<ValueType["kind"], ObjectListColumn["alignment"]>> = {
    choice: "start",
    date: "end",
    number: "end",
    duration: "end",
};

/** The styles of a layout's displays. */
const styles = style.create({
    // inset a chart as rows are
    chart: {
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        boxSizing: "border-box",
        inlineSize: "100%",
        paddingInline: bar.inset,
        paddingBlock: bar.inset,
    },
    // leave a ring four steps of height
    chartRing: { blockSize: `calc(${space[8]} * 4)` },
    // give periods the height to compare
    chartTime: {
        blockSize: `calc(${space[8]} * 7)`,
    },
    // center the days of its first and last columns under a panel's icons and buttons
    small: {
        marginInline: `calc(${space.rowInset} + ${icon.base} / 2 - ${size.row} / 2)`,
    },
    gallery: {
        flexGrow: 1,
        minHeight: 0,
        overflowY: "auto",
        paddingBlock: space[4],
        paddingInline: bar.inset,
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
    calendar: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
        paddingInline: bar.inset,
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
    // take no room among the values of a row
    more: {
        position: "absolute",
    },
    entry: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingBlock: space[2],
        paddingInline: bar.inset,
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
    /** Read the innermost groups by the id of their last object. */
    readonly ends: Accessor<ReadonlyMap<string, ObjectGroup<Row>>>;
    /** What scrolls the objects: their own viewport, or the page around them. */
    readonly scroll: Scroll;
    /** Report whether a part inside draws a display kind. */
    readonly isDrawn: (kind: ObjectDisplay["kind"]) => boolean;
    /** Draw a display kind by a part inside, until it stops. */
    readonly draw: (kind: ObjectDisplay["kind"]) => () => void;
    /** Render an object's row. */
    readonly row: (item: ObjectListItemProperties<Row>) => JSX.Element;
    /** Whether the display is narrow and shows rows only. */
    readonly isNarrow: Accessor<boolean>;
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
    /** Render an object's row in a list and a narrow display, the type's default where absent. */
    readonly row?: (item: ObjectListItemProperties<Row>) => JSX.Element;
    /** The parts that draw a display their own way, each other one by the default part. */
    readonly children?: JSX.Element;
}

/** Render the objects as the layout's display shows them, by the type's default items. */
export function ObjectLayoutDisplay<Row extends ObjectRow>(
    properties: ObjectLayoutDisplayProperties<Row>,
): JSX.Element {
    const { query } = untrack(() => properties);

    return (
        <ObjectNavigationContext value={useLayoutNavigation(query)}>
            <ObjectLayoutDisplayRoot {...properties} />
        </ObjectNavigationContext>
    );
}

/** Open the objects of a list as the layout says, a page of their own or beside the list. */
function useLayoutNavigation(query: ObjectLayoutDisplayProperties<ObjectRow>["query"]) {
    // leave a list outside a frame
    const navigation = useContext(ObjectNavigationContext);
    if (navigation === null) {
        return null;
    }
    const isPeek = (reference: ObjectReference) =>
        query.layout().opening === "peek" && query.catalog.type.is(reference);

    return {
        ...navigation,
        link: (reference) => {
            const link = navigation.link(reference);

            // show an object beside the list where a plain press would open it here
            return link === undefined || !isPeek(reference)
                ? link
                : {
                      ...link,
                      onClick: (event) => {
                          const isHere = event.button === 0 && FramePlacement.of(event) === "here";
                          if (isHere && !event.defaultPrevented) {
                              event.preventDefault();
                              navigation.open(reference, "peek");
                          } else {
                              link.onClick(event);
                          }
                      },
                  };
        },
        open: (reference, placement) => {
            const isBeside = placement === "here" && isPeek(reference);
            navigation.open(reference, isBeside ? "peek" : placement);
        },
    } satisfies ObjectNavigation;
}

/** Render a layout's display inside the navigation of its objects. */
function ObjectLayoutDisplayRoot<Row extends ObjectRow>(
    properties: ObjectLayoutDisplayProperties<Row>,
): JSX.Element {
    // follow the objects, and the list their rows share
    const query = properties.query;
    const object = query.catalog.type;
    const list = new ObjectListState<Row>({
        object,
        layout: () => query.layout(),
        groups: () => query.groups(),
        // leave the days of a layout without a count, as its totals measure none
        count: (group) =>
            Layout.period(query.layout()) === undefined
                ? query.totals().groupCount(group)
                : undefined,
        onLayoutChange: (layout) => void query.catalog.arrange(layout),
        ...(properties.onActiveChange === undefined
            ? {}
            : { onActiveChange: properties.onActiveChange }),
    });
    const scroll = properties.scroll ?? "self";
    const groups = createMemo(() => query.groups().flatMap((group) => group.leaves()));
    const rows = createMemo(() => groups().flatMap((group) => group.rows), {
        equals: isSameList,
    });
    const ends = createMemo(() => endsOf(groups(), (group) => group.rows));

    // find the objects shown, and the tab's selection of them
    const byId = createMemo(() => new Map(rows().map((row) => [row.id, row])));
    const rowOf = (id: string) => present(byId().get(id), `the object '${id}'`);
    const reference = (id: string) => object.reference(rowOf(id).scope, id);
    const selection = useSelection();
    const selected = createMemo(() =>
        selection.items().flatMap((each) => (byId().has(each.id) ? [each.id] : [])),
    );
    const select = (ids: readonly string[]) => selection.select(ids.map(reference));

    // copy and drag the objects out, and place what lands on a row
    const isMoving = () => {
        // read how the layout shows the objects
        const { display } = query.layout();

        return display.kind === "calendar"
            ? new CalendarPlacement(object, display.by).isMovable
            : display.kind === "board" &&
                  object.movement(Layout.values(query.layout())) !== undefined;
    };
    useObjectLayoutTransfer({ object, rows: byId, selected, reference, isMoving });

    // mark what the objects are searched for
    const search = createMemo(() => query.search());

    // measure the display
    const container = createContainer();
    const isNarrow = createNarrow(container.element);
    const state = {
        query,
        object,
        list,
        rows,
        ends,
        scroll,
        ...createParts(),
        row: (item: ObjectListItemProperties<Row>) =>
            properties.row === undefined ? (
                <ObjectLayoutListItem {...item} />
            ) : (
                properties.row(item)
            ),
        isNarrow,
        rowOf,
        reference,
        selected,
        select,
    };

    return (
        <ObjectLayoutDisplayContext value={state}>
            <span hidden ref={container.attach} />
            <SearchContext value={search}>
                <ObjectLayoutParts>{properties.children}</ObjectLayoutParts>
            </SearchContext>
            <ObjectLayoutActionBar />
        </ObjectLayoutDisplayContext>
    );
}

/** The part drawing each display kind by default. */
const PARTS: Readonly<Record<ObjectDisplay["kind"], () => JSX.Element>> = {
    table: () => <ObjectLayoutTable />,
    list: () => <ObjectLayoutList />,
    board: () => <ObjectLayoutBoard />,
    calendar: () => <ObjectLayoutCalendar />,
    timeline: () => <ObjectLayoutTimeline />,
    gallery: () => <ObjectLayoutGallery />,
    feed: () => <ObjectLayoutFeed />,
    chart: () => <ObjectLayoutChart />,
};

/** Whether a part is the default one. */
const DefaultPart = createContext(false);

/** Follow the display kinds the parts of a display draw. */
function createParts(): Pick<ObjectLayoutDisplayState<ObjectRow>, "isDrawn" | "draw"> {
    // keep the parts at once
    const parts: ObjectDisplay["kind"][] = [];
    const [revision, setRevision] = createSignal(0, { ownedWrite: true });

    return {
        isDrawn: (kind) => {
            revision();

            return parts.includes(kind);
        },
        draw: (kind) => {
            parts.push(kind);
            setRevision((count) => count + 1);

            return () => {
                parts.splice(parts.indexOf(kind), 1);
                setRevision((count) => count + 1);
            };
        },
    };
}

/** Render an app's parts, then the default part of the layout's kind where none draws it. */
function ObjectLayoutParts(properties: { readonly children: JSX.Element }): JSX.Element {
    // create the app's parts first
    const display = useDisplay();
    const own = untrack(() => properties.children);
    const kind = createMemo(() => display.query.layout().display.kind);

    return (
        <>
            {own}
            <Show when={display.isDrawn(kind()) ? undefined : kind()} keyed>
                {(missing) => <DefaultPart value={true}>{PARTS[missing]()}</DefaultPart>}
            </Show>
        </>
    );
}

/** Render what reads more of a group's objects, beside its last one. */
function ObjectLayoutMore(properties: {
    /** The group that ends here, absent within one. */
    readonly group: ObjectGroup | undefined;
}): JSX.Element {
    const display = useDisplay();

    return (
        <Show when={properties.group}>
            {(group) => <LoadMore query={display.query.more(group())} xstyle={styles.more} />}
        </Show>
    );
}

/** Tell the display that an app's part draws a kind, and report whether the layout shows it. */
function useShows(kind: ObjectDisplay["kind"]): Accessor<boolean> {
    // draw the kind while the app's part is there
    const display = useDisplay();
    if (!useContext(DefaultPart)) {
        onCleanup(display.draw(kind));
    }

    return () => display.query.layout().display.kind === kind;
}

// ================================================================================
// List and tree
// ================================================================================

/** Render the objects as rows in their groups, nested where the layout nests them. */
export function ObjectLayoutList(): JSX.Element {
    const shows = useShows("list");

    return (
        <Show when={shows()}>
            <ObjectLayoutRows />
        </Show>
    );
}

/** Index groups by the id of the last object of each, leaving out empty ones. */
function endsOf<Row extends ObjectRow>(
    groups: readonly ObjectGroup<Row>[],
    rowsOf: (group: ObjectGroup<Row>) => readonly Row[],
): ReadonlyMap<string, ObjectGroup<Row>> {
    return new Map(
        groups.flatMap((group) => {
            const last = rowsOf(group).at(-1);

            return last === undefined ? [] : [[last.id, group] as const];
        }),
    );
}

/** Measure the column of a field, none for one without values or of any width. */
function columnOf(
    object: ObjectType,
    name: string,
    type: ValueType,
    rows: readonly ObjectRow[],
    write: (value: JsonValue) => string,
): ObjectListColumn | undefined {
    // leave an identifier as wide as it is
    const alignment = COLUMN_ALIGNMENTS[type.kind];
    if (alignment === undefined || (name === "number" && object.isIdentified)) {
        return undefined;
    }

    // list the different values
    const values = new Set<JsonValue>();
    for (const row of rows) {
        const value = object.value(row, name);
        if (value !== undefined) {
            values.add(value);
        }
    }

    // take the longest one's text
    let widest = "";
    for (const value of values) {
        const written = write(value);
        widest = written.length > widest.length ? written : widest;
    }

    return values.size === 0 ? undefined : { widest, hasIcon: type.kind === "choice", alignment };
}

/** Render the objects as the list's rows, with their group headings and bulk actions. */
function ObjectLayoutRows(): JSX.Element {
    // total each group by the layout's totals, and create in it where the type creates
    const display = useDisplay();
    const { object, query } = display;
    const totals = () => Object.keys(query.layout().totals ?? {});
    const creation = object.creation();

    // find the last row of each group, as the list nests and folds them
    const sections = createMemo(
        () =>
            new Map(display.list.grid.collection.sections().map((each) => [each.key, each.items])),
    );
    const ends = createMemo(() =>
        endsOf(
            [...sections().keys()].map((key) => display.list.group(key)),
            (group) => sections().get(group.key) ?? [],
        ),
    );

    // line up the values in columns
    const locale = useLocale();
    const relations = useObjectRelations(() => object);
    const period = usePeriod();
    const columns = createMemo(() => {
        const properties = query.catalog.properties();

        return new Map(
            query.fields().flatMap((name) => {
                // leave tags and other relations as wide as they are
                if (object.field(name, properties) === undefined) {
                    return [];
                }

                // write each value as its row does
                const type = relations().valueType(object, name, properties);
                const write = (value: JsonValue) =>
                    period({ object, name }, value) ?? writeValue(type, value, locale());

                // leave out a field of any width
                const column = columnOf(object, name, type, display.rows(), write);

                return column === undefined ? [] : [[name, column] as const];
            }),
        );
    });

    return (
        <ObjectListColumnsContext value={columns}>
            <ObjectList state={display.list}>
                <ObjectListViewport scroll={display.scroll}>
                    <ObjectListRows
                        state={display.list}
                        heading={(section) => (
                            <ObjectListGroupHeader state={display.list} {...section}>
                                {/* TODO #Incomplete: select a group whose objects are not all read */}
                                <Show when={!query.more(section.group).hasNext()}>
                                    <ObjectListGroupCheck />
                                </Show>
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
                        {(item) => (
                            <>
                                {display.row(item)}
                                <ObjectLayoutMore group={ends().get(item.item.id)} />
                            </>
                        )}
                    </ObjectListRows>
                </ObjectListViewport>
                <ObjectListLetters state={display.list} />
            </ObjectList>
        </ObjectListColumnsContext>
    );
}

/** The properties of an object's default row. */
export interface ObjectLayoutListItemProperties extends ObjectListItemProperties<ObjectRow> {
    /** The name in the byline, such as of the recipients, the byline's field by default. */
    readonly byline?: string;
    /** The marks after the title, such as a badge, none by default. */
    readonly children?: JSX.Element;
}

/** Render an object's default row: its check, fold, icon and title, then the values shown. */
export function ObjectLayoutListItem(properties: ObjectLayoutListItemProperties): JSX.Element {
    // place the fields shown by what they say of the object
    const display = useDisplay();
    const appearance = useAppearance(display.object);
    const context = useActionContext();
    const columns = useContext(TableColumnsContext);
    const lined = useContext(ObjectListColumnsContext);
    const { byline, subtitle } = display.object.presentation;
    const isShown = (name: string | undefined) =>
        name !== undefined && display.query.fields().includes(name);
    const isByline = () => properties.byline !== undefined || isShown(byline);
    const last = () => {
        const [first] = Object.keys(display.query.layout().orderBy ?? {});

        return first !== byline && first !== subtitle && isShown(first) ? first : undefined;
    };
    const values = () => {
        // put values of any width before the columns
        const names = display.query
            .fields()
            .filter((name) => ![byline, subtitle, last()].includes(name));

        return [
            ...names.filter((name) => !lined().has(name)),
            ...names.filter((name) => lined().has(name)),
        ];
    };
    const value = (name: string) => ({
        object: display.object,
        row: properties.item,
        name,
        properties: display.query.catalog.properties(),
    });

    // leave out the line of an empty subtitle
    const line = () => {
        const found =
            subtitle === undefined ? null : display.object.value(properties.item, subtitle);
        const isEmpty = found === undefined || found === null || found === "";

        return isShown(subtitle) && !isEmpty ? subtitle : undefined;
    };

    return (
        <ObjectListItem {...omit(properties, "item", "depth", "onPick", "children", "byline")}>
            {/* Fold, then the icon under the parent, in whose place a flat list shows the byline */}
            <ObjectListItemControl>
                <Show
                    when={isByline() && !properties.isNested ? undefined : display.object}
                    fallback={
                        <ObjectListItemAvatar {...value(byline ?? "")} text={properties.byline} />
                    }
                >
                    <ObjectListItemIcon>
                        <ObjectRowIcon object={display.object} row={properties.item} />
                    </ObjectListItemIcon>
                </Show>
            </ObjectListItemControl>
            <ObjectListItemContent>
                {/* Unread mark, then who it is from */}
                <Show when={display.object.isUnread(properties.item, context())}>
                    <ObjectListItemUnread />
                </Show>
                <Show when={isByline()}>
                    <ObjectListItemByline {...value(byline ?? "")} text={properties.byline} />
                </Show>

                {/* Title */}
                <ObjectListItemTitle>
                    <LineText text={appearance(properties.item).title} />
                </ObjectListItemTitle>

                {/* The caller's marks */}
                {properties.children}

                {/* Passage the search matches, else the subtitle */}
                <ObjectListItemExcerpt>
                    <Show when={line()}>
                        {(name) => (
                            <ObjectListItemSubtitle>
                                <ObjectListItemText {...value(name())} />
                            </ObjectListItemSubtitle>
                        )}
                    </Show>
                </ObjectListItemExcerpt>

                {/* The layout's other values, the one it orders by at the end */}
                <For each={values()}>{(name) => <ObjectListItemValue {...value(name)} />}</For>
                <Show when={last()}>{(name) => <ObjectListItemLast {...value(name())} />}</Show>

                {/* The columns of a narrow table */}
                <TableColumnContext value={{ row: () => properties.item, isNarrow: true }}>
                    {columns?.()}
                </TableColumnContext>
            </ObjectListItemContent>

            {/* Actions that the layout lists */}
            <Show when={display.query.layout().actions}>
                {(names) => <ObjectListItemActions item={properties.item} names={names()} />}
            </Show>
        </ObjectListItem>
    );
}

// ================================================================================
// Bulk actions
// ================================================================================

/** Render the actions on the objects shown that the tab selects, in any display. */
function ObjectLayoutActionBar(): JSX.Element {
    const display = useDisplay();

    return (
        <ActionBar
            items={display.selected()}
            reference={display.reference}
            onClear={() => display.select([])}
        >
            <ActionBarCount />
            <ActionBarActions />
            <ActionBarMenu />
            <ActionBarClear />
        </ActionBar>
    );
}

// ================================================================================
// Table
// ================================================================================

/** Where a table's columns render: a cell of a row, or the end of one when narrow. */
interface TableColumn {
    /** The row. */
    readonly row: Accessor<ObjectRow>;
    /** Whether the table shows as rows. */
    readonly isNarrow: boolean;
}

/** Where a table's columns render, null in its header. */
const TableColumnContext = createContext<TableColumn | null>(null);

/** The columns after those of the layout, which a narrow table's rows show at their end. */
const TableColumnsContext = createContext<Accessor<JSX.Element> | null>(null);

/** Render a table's column of what the objects' own fields leave out, such as a role's access. */
export function ObjectLayoutTableColumn(properties: {
    /** The heading. */
    readonly title: string;
    /** Render an object's cell. */
    readonly children: (row: ObjectRow) => JSX.Element;
}): JSX.Element {
    const column = useContext(TableColumnContext);

    // render its heading
    if (column === null) {
        return <TableHead>{properties.title}</TableHead>;
    }
    // render at the end of a narrow table's row
    else if (column.isNarrow) {
        return <ObjectListItemEnd>{properties.children(column.row())}</ObjectListItemEnd>;
    }
    // render a cell
    else {
        return <TableCell>{properties.children(column.row())}</TableCell>;
    }
}

/** Render a table, or rows when narrow. */
export function ObjectLayoutTable(properties: {
    /** The columns after those of the layout. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const display = useDisplay();
    const shows = useShows("table");

    return (
        <Show when={shows()}>
            <Show when={display.isNarrow()} fallback={<ObjectLayoutColumns {...properties} />}>
                <TableColumnsContext value={() => properties.children}>
                    <ObjectLayoutRows />
                </TableColumnsContext>
            </Show>
        </Show>
    );
}

/** Render a column per value the layout shows, and a row per object. */
function ObjectLayoutColumns(properties: {
    /** The columns after those of the layout. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the layout around
    const display = useDisplay();
    const locale = useLocale();

    // count the rows with the heading's, -1 while a group has more to read
    const count = () => {
        const groups = [...display.ends().values()];
        const hasMore = groups.some((group) => display.query.more(group).hasNext());

        return hasMore ? -1 : display.rows().length + 1;
    };

    // move dragged rows with the selection, into the group of the row before
    const { list } = display;
    const isManual = () => Object.keys(display.query.layout().orderBy ?? {}).length === 0;
    const isTree = () => display.query.layout().children === "tree";
    const move = ({ id, previous, next }: SortableMove) => {
        // find the group they land in, none once the rows around are gone
        const groups = display.query.groups().flatMap((group) => group.leaves());
        const groupOf = (key: string | undefined) =>
            groups.find((group) => group.rows.some((row) => row.id === key));
        const group = groupOf(previous) ?? groupOf(next);

        // leave rows the group refuses in place
        const ids = display.selected().includes(id) ? display.selected() : [id];
        if (group === undefined || !list.grid.isAllowed(ids, group.key)) {
            return;
        }

        // place them after the nearest row before that stays
        const keys = group.rows.map((row) => row.id);
        const before = keys.slice(0, keys.indexOf(previous ?? "") + 1);
        list.move?.({
            ids,
            section: group.key,
            previous: before.findLast((key) => !ids.includes(key)),
            next,
            parent: undefined,
        });
    };

    return (
        <ObjectTable
            object={display.object}
            scroll={display.scroll}
            aria-rowcount={count()}
            onMove={list.move !== undefined && isManual() && !isTree() ? move : undefined}
        >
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
            <ObjectTableRows each={display.rows()}>
                {(row) => (
                    <ObjectTableRow object={display.object} row={row()}>
                        <TableCell>
                            <ObjectTableTitle object={display.object} row={row()} />
                            <ObjectLayoutMore group={display.ends().get(row().id)} />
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
                        <TableColumnContext value={{ row, isNarrow: false }}>
                            {properties.children}
                        </TableColumnContext>
                    </ObjectTableRow>
                )}
            </ObjectTableRows>
        </ObjectTable>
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
                    itemKey={(row) => row.id}
                    ratio={() => CARD_RATIO}
                    layout={
                        new GridLayout({ minimum: CARD_WIDTH, ratio: CARD_RATIO, gap: CARD_GAP })
                    }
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
            {properties.children ?? (
                <GalleryItemMedia inert>
                    <ObjectCover object={{ type: display.object, row: properties.row }} />
                </GalleryItemMedia>
            )}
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

    // count the objects of a column, or of a lane across the columns
    const count = (within: board.BoardTotal) => {
        if ("column" in within) {
            return query.totals().groupCount(groupOf(within.column, undefined));
        }
        const lane = lanes().find((each) => JSON.stringify(each.value) === within.lane);

        return query.totals().laneCount(present(lane, `the lane '${within.lane}'`));
    };

    // label a column by its group's value now, and read a card's text as typeahead reads it
    const label = (group: ObjectGroup<Row>) =>
        Choice.group(object, query.layout(), group, context(), locale()).title;
    const appearance = useAppearance(object);
    const textOf = (id: string) => TITLE_LINE.plain(appearance(rowOf(id)).title);

    // move objects into a cell after a card where their states reach its column, and create one
    //  first or last there, with the cell's values
    let element: HTMLDivElement | undefined;
    const move = createMemo(() => object.movement(Layout.values(query.layout())));
    const create = object.creation();
    const valuesOf = (cell: board.BoardCell) =>
        object.defaults(query.layout(), context(), groupOf(cell.column, cell.lane));
    const moveTo = (moved: readonly ObjectReference[], values: JsonObject) => {
        const action = move();
        if (action !== undefined) {
            actions.start(action, element ?? null, { ...action.pick(values), ...action.on(moved) });
        }
    };
    const onItemMove = ({ ids, previous, ...cell }: board.BoardMove) =>
        moveTo(ids.map(reference), { ...valuesOf(cell), after: previous ?? null });
    const drop = useObjectLayoutDrop(object, (moved, { values }) => moveTo(moved, values));
    const onReceive = ({ items, previous, column, lane }: board.BoardDrop) =>
        drop?.({
            items,
            values: { ...valuesOf({ column, lane }), after: previous ?? null },
            element: element ?? null,
        });
    const isAllowed = (id: string, column: string) =>
        object.allows(
            rowOf(id),
            object.defaults(query.layout(), context(), groupOf(column, undefined)),
        );
    const onCreate =
        (action: Action) =>
        ({ title, position, ...cell }: board.BoardDraft) =>
            actions.start(action, element ?? null, {
                ...action.pick({
                    ...valuesOf(cell),
                    ...(position === "start" ? { after: null } : {}),
                }),
                title,
            });

    // rank the cards by hand where the type orders them and the layout sorts by nothing
    const isRanked = () =>
        object.order !== undefined && Object.keys(query.layout().orderBy ?? {}).length === 0;

    // render the cards of a column, or of a lane under it
    const cards = (group: Accessor<ObjectGroup<Row>>) => (
        <board.BoardColumnContent
            each={group().rows}
            itemKey={(row) => row.id}
            estimateSize={() => CARD_HEIGHT}
            textOf={textOf}
        >
            {(row) => (
                <>
                    {properties.children === undefined ? (
                        <ObjectLayoutBoardItem row={row} />
                    ) : (
                        properties.children(row)
                    )}
                    <ObjectLayoutMore group={display.ends().get(row.id)} />
                </>
            )}
        </board.BoardColumnContent>
    );

    return (
        <div {...style.attrs(styles.board)} ref={(each) => (element = each)}>
            <board.Board
                label={locale().render(query.layout().title)}
                scroll={display.scroll}
                xstyle={styles.fill}
                count={count}
                order={isRanked() ? "manual" : "sorted"}
                selection={{
                    multiple: true,
                    behavior: "replace",
                    value: display.selected(),
                    onValueChange: display.select,
                }}
                reference={reference}
                onAction={(id) => navigation.open(object.page(rowOf(id)), "here")}
                {...(move() === undefined ? {} : { onItemMove, isAllowed })}
                {...(create === undefined ? {} : { onCreate: onCreate(create) })}
                {...(drop === undefined ? {} : { dropTypes: [LINK_TYPE], onReceive })}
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
                                    <AsyncBoundary fallback={null}>
                                        <board.BoardColumnCount />
                                    </AsyncBoundary>
                                    <board.BoardColumnAdd />
                                </board.BoardColumnHeader>
                                <Show when={lanes().length === 0}>
                                    <Show when={create !== undefined}>
                                        <board.BoardComposer position="start" />
                                    </Show>
                                    {cards(group)}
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
                                <AsyncBoundary fallback={null}>
                                    <board.BoardLaneCount />
                                </AsyncBoundary>
                            </board.BoardLaneHeader>
                            <board.BoardLaneRow>
                                <For each={groups()} keyed={(group) => group.key}>
                                    {(group) => (
                                        <board.BoardLaneCell column={group().key}>
                                            {cards(() => group().cell(lane()))}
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
                    <ObjectRowIcon object={display.object} row={properties.row} />
                    <LineText text={appearance(properties.row).title} />
                </board.BoardItemTitle>
                <Show when={shown().length > 0}>
                    <board.BoardItemValues>
                        <For each={shown()}>
                            {(name) => (
                                <ObjectFieldValue
                                    object={display.object}
                                    row={properties.row}
                                    name={name}
                                    properties={display.query.catalog.properties()}
                                    time="timestamp"
                                />
                            )}
                        </For>
                    </board.BoardItemValues>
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
    /** Render the card a press opens, with the date of a repeat, else the object's page opens. */
    readonly children?: (row: Accessor<Row>, date: Accessor<PlainDate | undefined>) => JSX.Element;
    /** The layouts of other types whose objects it also shows, such as a person's tasks. */
    readonly others?: readonly TypeLayout[];
    /** Handle the person moving an object of whole days to a time. */
    readonly onPlan?: (plan: CalendarPlan) => void;
}

/** A time a person plans for an object of whole days, such as an hour for a task. */
export interface CalendarPlan {
    /** The object. */
    readonly reference: ObjectReference;
    /** The object's title. */
    readonly title: string;
    /** The time. */
    readonly period: TimeScale;
}

/** An object on the calendar, with how it looks. */
interface CalendarObject {
    /** How its type stands on the calendar. */
    readonly placement: CalendarPlacement;
    /** The object. */
    readonly row: ObjectRow;
    /** The object's title, color and icon. */
    readonly looks: CalendarLooks;
}

/** An object's title, color and icon. */
type CalendarLooks = Pick<ObjectAppearance, "title" | "color" | "icon">;

/** What a person changes in the card of one repeat, until they say which dates it means. */
interface CalendarDraft {
    /** The key of the repeating object. */
    readonly key: string;
    /** The date of the repeat. */
    readonly date: PlainDate;
    /** The changed values, by field. */
    readonly values: JsonObject;
}

/** How a type's objects stand on a calendar: over their periods, or by one date or time. */
class CalendarPlacement {
    /** The type. */
    readonly type: ObjectType;
    /** The field that places the objects. */
    readonly by: string;
    /** The type's times where they place the objects, absent for a plain field. */
    readonly times: Timed | undefined;

    /** Place a type's objects by a field. */
    constructor(type: ObjectType, by: string) {
        this.type = type;
        this.by = by;
        this.times = type.timed?.property === by ? type.timed : undefined;
    }

    /** Whether every object takes whole days. */
    get isDaily(): boolean {
        return (
            this.times?.isDaily ??
            present(this.type.fields[this.by], `the field '${this.by}'`).type === "date"
        );
    }

    /** Whether people move the objects. */
    get isMovable(): boolean {
        return this.times === undefined
            ? this.type.isSettable(this.by)
            : this.#updater(this.times) !== undefined;
    }

    /** Report whether people move an object, whose time nothing manages for them. */
    #isMovable(row: ObjectRow): boolean {
        const fields = this.times?.inputs ?? [this.by];

        return this.isMovable && fields.every((field) => this.type.isSettable(field, [row]));
    }

    /** Report whether people delete an object, which nothing manages for them. */
    #isRemovable(row: ObjectRow): boolean {
        const method = this.deletion?.call?.method;

        return method !== undefined && this.type.isChangeable(row, { method });
    }

    /** Read the action that deletes an object, absent where the type has none. */
    get deletion(): Action | undefined {
        const found = Object.entries(this.type.methods).find(([, each]) => each.kind === "delete");

        return found === undefined ? undefined : this.type.action(found[0]);
    }

    /** Find the update that takes an object's period, its repeat and some more fields. */
    #updater(times: Timed, names: readonly string[] = []) {
        return this.type.updater([
            ...times.inputs,
            ...(times.repeat === undefined ? [] : [times.repeat]),
            ...names,
        ]);
    }

    /** List the fields people change on one date of a repeating object. */
    get dated(): readonly string[] {
        // take no field of a type whose repeats never split
        const { times, type } = this;
        if (times === undefined || type.methods["split"] === undefined) {
            return [];
        }

        return Object.keys(type.fields).filter(
            (name) =>
                name !== times.repeat &&
                type.isSettable(name) &&
                this.#updater(times, [name]) !== undefined,
        );
    }

    /** Read the values that place a repeating object on one of its dates, none for another date. */
    on(row: ObjectRow, date: PlainDate, moment: Moment): JsonObject {
        // find the date's occurrence
        const { times } = this;
        const occurrence = times?.on(row, date, moment);

        return times === undefined || occurrence === undefined
            ? {}
            : times.move(row, occurrence.start, moment);
    }

    /** Write the change that gives an object some values. */
    write(
        reference: ObjectReference,
        values: JsonObject,
    ): { readonly action: Action; readonly values: JsonObject } {
        // find the update that takes every value
        const { name } = this.type;
        const times = present(this.times, `the times of ${name}`);
        const action = present(this.#updater(times, Object.keys(values)), `the update of ${name}`);

        return { action, values: { ...action.on([reference]), ...values } };
    }

    /** Say how an object repeats: a move splits its series, and a removal changes it. */
    #repeating(
        row: ObjectRow,
        repeat: Repeat,
    ): Pick<CalendarEvent, "repeat" | "isMovable" | "isRemovable"> {
        const isMovable = this.#isMovable(row);

        return {
            repeat,
            isMovable: isMovable && this.type.methods["split"] !== undefined,
            isRemovable: isMovable && this.deletion !== undefined,
        };
    }

    /** Place an object over its period, on the day of its date, or for the hour of its time. */
    event(row: ObjectRow, looks: CalendarLooks, moment: Moment): CalendarEvent[] {
        // read its color and icon, and what the person may do with it
        const { times } = this;
        const { timeZone } = moment;
        const { title } = looks;
        const hue = Hue.safeParse(looks.color);
        const event = {
            key: row.id,
            title,
            ...(hue.success ? { color: hue.data } : {}),
            ...(looks.icon !== undefined && "icon" in looks.icon ? { icon: looks.icon.icon } : {}),
            isMovable: this.#isMovable(row),
            isRemovable: this.#isRemovable(row),
        };

        // place a timed object over its period, the calendar repeating it
        if (times !== undefined) {
            const period = times.period(row, moment);
            const repeat = times.repeats(row);
            if (period === undefined) {
                return [];
            }
            const repeating = {
                ...event,
                ...(repeat === undefined ? {} : this.#repeating(row, repeat)),
            };

            return times.isWholeDay(row)
                ? [
                      {
                          ...repeating,
                          start: TimeZone.date(timeZone, period.start),
                          end: TimeZone.date(timeZone, period.end - 1),
                      },
                  ]
                : [{ ...repeating, ...period, timeZone: times.zone(row, timeZone) }];
        }

        // leave out an object without a value
        const value = row[this.by];
        if (value === undefined || value === null) {
            return [];
        }
        // take the day of a date
        else if (this.isDaily) {
            const day = PlainDate.parse(value);

            return [{ ...event, start: day, end: day }];
        }
        // take the hour a time starts
        else {
            const start = schema.number().parse(value);

            return [{ ...event, start, end: start + HOUR }];
        }
    }

    /** Write what a new object covers, whole days as the kind of them where the type has one. */
    over(span: CalendarSpan, moment: Moment): JsonObject {
        // take a time
        const { times } = this;
        const { timeZone } = moment;
        if (CalendarSpan.isTimed(span)) {
            const start = this.isDaily ? TimeZone.date(timeZone, span.start) : span.start;

            return times?.place(span, moment) ?? { [this.by]: start };
        }

        // else take the days up to the end of the last
        const next = PlainDate.add(span.end, { days: 1 });
        const period = {
            start: TimeZone.instant(timeZone, span.start, "00:00"),
            end: TimeZone.instant(timeZone, next, "00:00"),
        };
        const field = times?.field;
        const kind = times?.kind(true);

        return times === undefined || field === undefined || kind === undefined
            ? this.over(period, moment)
            : times.values({ [field]: { kind } }, period, moment);
    }

    /** Write the hour of a new object at a time, or the whole day. */
    starting(start: number | PlainDate, moment: Moment): JsonObject {
        const span =
            typeof start === "number" ? { start, end: start + HOUR } : { start, end: start };

        return this.over(span, moment);
    }

    /** Place an object from a day or a time on, as long as before, with the repeat. */
    from(
        row: ObjectRow,
        looks: CalendarLooks,
        start: number | PlainDate,
        moment: Moment,
    ): CalendarEvent {
        // place an object without a time for an hour, or on the day
        const { timeZone } = moment;
        const [event] = this.event(row, looks, moment);
        if (event === undefined) {
            const { title } = looks;

            return typeof start === "number"
                ? { key: row.id, title, start, end: start + HOUR }
                : { key: row.id, title, start, end: start };
        }

        // move the event
        const moved = CalendarEvent.startAt(event, start, timeZone);

        // move every repeat as the first
        return event.repeat === undefined
            ? moved
            : new CalendarRepeatChange(
                  event,
                  CalendarEvent.first(event, timeZone),
                  event,
                  moved,
                  timeZone,
              ).all();
    }

    /** Write the change that moves an object: an update of its period, else its field's setter. */
    change(
        row: ObjectRow,
        event: CalendarEvent,
        moment: Moment,
    ): { readonly action: Action; readonly values: JsonObject } {
        // set the one field of an object without a period
        const { times } = this;
        const target = this.type.reference(row.scope, row.id);
        if (times === undefined) {
            const setter = this.type.setter(this.by);

            return { action: setter, values: { ...setter.on([target]), [this.by]: event.start } };
        }

        return this.write(target, this.period(row, event, moment));
    }

    /** Write the values that place an object where an event stands, with the event's repeat. */
    period(row: ObjectRow, event: CalendarEvent, moment: Moment): JsonObject {
        // read the period, a day's end through its last instant
        const { timeZone } = moment;
        const times = present(this.times, `the times of ${this.type.name}`);
        const period = CalendarEvent.isTimed(event)
            ? { start: event.start, end: event.end }
            : {
                  start: TimeZone.instant(timeZone, event.start, "00:00"),
                  end: TimeZone.instant(timeZone, PlainDate.add(event.end, { days: 1 }), "00:00"),
              };
        const { repeat } = times;

        return {
            ...times.values(row, period, moment),
            ...(repeat === undefined || event.repeat === undefined
                ? {}
                : { [repeat]: event.repeat }),
        };
    }
}

/** Follow a layout's timed objects over the days a calendar shows. */
function useCalendarLayout(
    { type, layout }: TypeLayout,
    window: Accessor<TimeScale | undefined>,
    within: Accessor<JsonCondition> = () => ({}),
): { readonly objects: Accessor<readonly CalendarObject[]>; readonly status: () => QueryStatus } {
    // skip a type without times
    const { timed } = type;
    if (timed === undefined) {
        return { objects: () => [], status: () => "complete" };
    }

    // read the objects once the calendar shows its days
    const locale = useLocale();
    const client = useClient({ objects: type });
    const appearance = useAppearance(type);
    const placement = new CalendarPlacement(type, timed.property);
    const read = createMemo(() => {
        const shown = window();

        return shown === undefined
            ? undefined
            : useQuery(() =>
                  client.objects.findMany({
                      layout,
                      where: { AND: [timed.within(shown, locale().timeZone), within()] },
                  }),
              );
    });

    // show the calendar without them until they arrive
    const objects = createDeferred(
        () =>
            (read()?.() ?? []).map((each) => {
                const row = ROW.parse(each);

                return { placement, row, looks: appearance(row) };
            }),
        { loadingValue: [] },
    );

    return { objects, status: () => read()?.status() ?? "pending" };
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

    // show the days before the rows arrive, as the query reads those of the days shown
    const rows = createDeferred(display.rows, { loadingValue: [] });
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
        const references = rows().flatMap((row) => parentOf(row) ?? []);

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

    // place the layout's objects, then those of the other types over the days shown,
    //  the icon left to the other types, which it tells apart
    const [shown, setShown] = createSignal<TimeScale | undefined>(undefined);
    const placed = createMemo(() => new CalendarPlacement(object, by()));
    const own = createMemo(() =>
        rows().map((row) => ({
            placement: placed(),
            row,
            looks: { title: appearance(row).title, ...colorOf(row) },
        })),
    );
    const others = mapArray(
        () => properties.others ?? [],
        (each) => useCalendarLayout(each(), shown),
        { keyed: ({ key }) => key },
    );
    const objects = createMemo(
        () =>
            new Map(
                [...own(), ...others().flatMap((each) => each.objects())].map((each) => [
                    each.row.id,
                    each,
                ]),
            ),
    );
    const objectOf = (key: string) => present(objects().get(key), `the object '${key}'`);

    // join the statuses of every type shown
    const status = (): QueryStatus => {
        const each = others().map((other) => other.status());

        return QueryStatus.join([query.groups.status(), ...each]);
    };
    const reference = (key: string) => {
        const { placement, row } = objectOf(key);

        return placement.type.reference(row.scope, row.id);
    };

    // place each object, and reuse each unchanged event
    const events = createMemo(
        (previous: readonly CalendarEvent[] | undefined): readonly CalendarEvent[] => {
            const last = new Map(previous?.map((event) => [event.key, event]));

            return [...objects().values()]
                .flatMap(({ placement, row, looks }) => placement.event(row, looks, moment()))
                .map((event) => {
                    const same = last.get(event.key);

                    return same !== undefined && canonicalize(same) === canonicalize(event)
                        ? same
                        : event;
                });
        },
        { equals: isSameList },
    );

    // move an object to a time, or plan a time for one of whole days
    let element: HTMLDivElement | undefined;
    const onEventChange = (event: CalendarEvent, moved = objectOf(event.key)) => {
        const { placement, row, looks } = moved;
        const { onPlan } = properties;
        if (CalendarEvent.isTimed(event) && placement.isDaily && onPlan !== undefined) {
            const { start, end } = event;
            const target = placement.type.reference(row.scope, row.id);
            onPlan({ reference: target, title: looks.title, period: { start, end } });
        } else {
            const { action, values } = placement.change(row, event, moment());
            actions.start(action, element ?? null, values);
        }
    };

    // delete an object by its type's deletion
    const onEventRemove = (event: CalendarEvent) => {
        // take the deletion of the object's own type
        const { placement } = objectOf(event.key);
        const { name } = placement.type;
        const action = present(placement.deletion, `the deletion of ${name}`);

        // start it on the object
        actions.start(action, element ?? null, action.on([reference(event.key)]));
    };

    // open the card beside the pressed object
    const card = new PopoverState<{ readonly key: string; readonly date: PlainDate | undefined }>();

    // collect what the person changes in the card of a repeat
    const [draft, setDraft] = createSignal<CalendarDraft | undefined>(undefined);
    const draftOf = (key: string, date: PlainDate): JsonObject => {
        const given = draft();

        return given?.key === key && given.date === date ? given.values : {};
    };
    const carded = createMemo(() => {
        // find the pressed object
        const { key, date } = card.state.payload() ?? {};
        const row = rows().find((each) => each.id === key);
        if (row === undefined || date === undefined) {
            return row;
        }

        // show a repeat on its date, with what the person changed
        return { ...row, ...placed().on(row, date, moment()), ...draftOf(row.id, date) };
    });

    // ask which dates the changes mean once the card closes or shows another object
    const edit = createMemo((): CalendarRepeatChange | undefined => {
        // wait while the person changes the card
        const given = draft();
        const payload = card.state.payload();
        const isShown =
            card.isOpen() && payload?.key === given?.key && payload?.date === given?.date;
        const found = given === undefined ? undefined : objects().get(given.key);
        if (given === undefined || isShown || found === undefined) {
            return undefined;
        }

        // place the repeat as it stands, and as the person left it
        const { placement, row, looks } = found;
        const { date, values } = given;
        const [event] = placement.event(row, looks, moment());
        const placedRow = { ...row, ...placement.on(row, date, moment()), ...values };
        const [moved] = placement.event(placedRow, looks, moment());
        if (event === undefined || moved === undefined) {
            return undefined;
        }
        const { timeZone } = moment();
        const repeat = CalendarEvent.repeatOn(event, date, timeZone);

        return new CalendarRepeatChange(event, date, repeat, omit(moved, "repeat"), timeZone);
    });

    // write the changes of a card to the dates the person means
    const save = (
        extent: CalendarRepeatExtent,
        chosen: CalendarRepeatChange,
        { key, date, values }: CalendarDraft,
    ) => {
        // give every date the values, its period moved as the repeat's
        setDraft(undefined);
        const { placement, row } = objectOf(key);
        const { type, times } = placement;
        const isTimeChanged = times?.inputs.some((name) => Object.hasOwn(values, name)) === true;
        if (extent === "all") {
            const placedRow = { ...row, ...values };
            const moved = isTimeChanged ? placement.period(placedRow, chosen.all(), moment()) : {};
            const written = placement.write(reference(key), { ...values, ...moved });
            actions.start(written.action, element ?? null, written.values);
            return;
        }

        // split the series at the repeat, at its new time where it stays timed or daily
        const { repeat, moved } = chosen;
        const isSameKind = CalendarEvent.isTimed(repeat) === CalendarEvent.isTimed(moved);
        const { start, end } = moved;
        const split = type.action("split");
        const given = {
            ...split.on([reference(key)]),
            date,
            take: extent,
            ...(isSameKind ? { period: { start, end } } : {}),
        };

        // give the new object the values
        actions
            .run(split, element ?? null, given)
            .then(async (results) => {
                const created = schema.array(ObjectReference).parse(results ?? []);
                for (const each of created) {
                    const written = placement.write(each, values);
                    await actions.run(written.action, element ?? null, written.values);
                }
            })
            .catch((error: unknown) =>
                actions.fail(ActionRegistry.change(split, given, null), error),
            );
    };

    // ask how many repeats a change or a removal takes
    const [change, setChange] = createSignal<
        CalendarRepeatChange | CalendarRepeatRemoval | undefined
    >(undefined);
    const choose = (
        extent: CalendarRepeatExtent,
        chosen: CalendarRepeatChange | CalendarRepeatRemoval,
    ) => {
        // write what the person changed in a card
        const given = draft();
        if (chosen instanceof CalendarRepeatChange && chosen === edit() && given !== undefined) {
            save(extent, chosen, given);
            return;
        }

        // delete the object, or leave the removed dates out of its repeat
        setChange(undefined);
        if (chosen instanceof CalendarRepeatRemoval) {
            if (extent === "all") {
                onEventRemove(chosen.all());
            } else {
                onEventChange(extent === "one" ? chosen.only() : chosen.following());
            }
            return;
        }
        // move the whole series
        else if (extent === "all") {
            onEventChange(chosen.all());
            return;
        }

        // split the series at the repeat, where the person left it
        const action = objectOf(chosen.event.key).placement.type.action("split");
        const { start, end } = chosen.moved;
        actions.start(action, element ?? null, {
            ...action.on([reference(chosen.event.key)]),
            date: chosen.recurrenceId,
            take: extent,
            period: { start, end },
        });
    };

    // create an object over what the person sweeps
    const creation = object.creation();
    const onCreate = (span: CalendarSpan) =>
        actions.start(
            present(creation, "the creation"),
            element ?? null,
            placed().over(span, moment()),
        );

    // move the type's objects dropped from elsewhere, and create one from others
    const client = useClient({ objects: object });
    const { scheduler } = useEnvironment();
    const move = async (moved: readonly ObjectReference[], start: number | PlainDate) => {
        for (const { id } of moved) {
            // read an object the calendar does not show
            const shownObject = objects().get(id);
            const found = shownObject?.row ?? (await client.objects.findFirst({ where: { id } }));
            const row = ROW.parse(present(found, `the dropped object '${id}'`));
            const placement = placed();
            const looks = { title: appearance(row).title };
            const each = { placement, row, looks };
            onEventChange(placement.from(row, looks, start, moment()), each);
        }
    };
    const drop = useObjectLayoutDrop<ObjectLayoutDrop & Pick<CalendarDrop, "start">>(
        object,
        untrack(placed).isMovable
            ? (moved, { start }) => {
                  scheduler.task(async () => move(moved, start)).catch(reportError);
              }
            : undefined,
    );
    const onReceive = ({ items, start }: CalendarDrop) => {
        drop?.({
            items,
            values: placed().starting(start, moment()),
            element: element ?? null,
            start,
        });
    };

    // take the changes and the deletion of the repeat a card shows
    const pressedRepeat = () => {
        const { key, date } = card.state.payload() ?? {};

        return key === undefined || date === undefined ? undefined : { key, date };
    };
    const isRepeat = () => pressedRepeat() !== undefined;
    const { dated, deletion } = untrack(placed);
    const taking = [
        ...dated.map((name) =>
            handle(object.setter(name), {
                isEnabled: isRepeat,
                current: () => [carded()?.[name] ?? null],
                run: ({ values }) => {
                    const { key, date } = present(pressedRepeat(), "the repeat of the card");
                    const value = values[name] ?? null;
                    setDraft({ key, date, values: { ...draftOf(key, date), [name]: value } });
                },
            }),
        ),
        ...(deletion === undefined
            ? []
            : [
                  handle(deletion, {
                      isEnabled: isRepeat,
                      run: () => {
                          // drop the changes, and ask which dates it deletes
                          const { key, date } = present(pressedRepeat(), "the repeat of the card");
                          const { placement, row, looks } = objectOf(key);
                          const [event] = placement.event(row, looks, moment());
                          setDraft(undefined);
                          card.close();
                          setChange(
                              new CalendarRepeatRemoval(
                                  present(event, `the event of '${key}'`),
                                  date,
                                  locale().timeZone,
                              ),
                          );
                      },
                  }),
              ]),
    ];

    // open the pressed object's card, else its page
    const onAction = (key: string, date: PlainDate | undefined, pressed: HTMLElement | null) => {
        const { placement, row } = objectOf(key);
        const isOwn = placement.type === object;
        if (!isOwn || properties.children === undefined || pressed === null) {
            navigation.open(placement.type.page(row), "here");
        } else {
            const trigger = { element: pressed, payload: { key, date } };
            card.open(new OpenChange("trigger-press", undefined, trigger));
        }
    };

    return (
        <div {...style.attrs(styles.calendar)} ref={(each: HTMLDivElement) => (element = each)}>
            <EventCalendar
                xstyle={styles.days}
                aria-label={locale().render(query.layout().title)}
                events={events()}
                date={query.day()}
                onDateChange={(day) => query.setDay(day)}
                status={status()}
                timeZone={locale().timeZone}
                selection={{
                    multiple: true,
                    behavior: "replace",
                    value: display.selected(),
                    onValueChange: display.select,
                }}
                reference={reference}
                onAction={onAction}
                {...(creation === undefined ? {} : { onCreate })}
                {...(drop === undefined ? {} : { dropTypes: [LINK_TYPE], onReceive })}
                onEventChange={onEventChange}
                onRepeatChange={setChange}
                removal={(key) => objectOf(key).placement.deletion}
                onEventRemove={onEventRemove}
                onRepeatRemove={setChange}
            >
                <ObjectLayoutCalendarWindow onChange={setShown} />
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
                <PopoverContent side="right" align="start" width="wide">
                    <Show when={carded()}>
                        {(row) => (
                            <div ref={[place(() => Place.current(reference(row().id))), ...taking]}>
                                {/* Open at once, before the card's own objects are read */}
                                <Loading fallback={<SkeletonText lines={CARD_LINES} />}>
                                    {properties.children?.(row, () => card.state.payload()?.date)}
                                </Loading>
                            </div>
                        )}
                    </Show>
                </PopoverContent>
            </Popover>

            {/* How many repeats a change or a removal takes */}
            <EventCalendarRepeatDialog
                change={change() ?? edit()}
                timeZone={locale().timeZone}
                onChoose={choose}
                onCancel={() => {
                    setChange(undefined);
                    setDraft(undefined);
                }}
            />
        </div>
    );
}

/** Report the days the calendar shows to the query, which reads their objects alone. */
function ObjectLayoutCalendarWindow(properties: {
    /** Take the days the calendar shows, from the first one's start to the last one's end. */
    readonly onChange: (window: TimeScale) => void;
}): JSX.Element {
    // read from the first day's start to the start of the day after the last
    const display = useDisplay();
    const calendar = useEventCalendar();
    createEffect(
        () => ({ range: calendar.range(), zone: calendar.timeZone() }),
        ({ range, zone }) => {
            const window = {
                start: TimeZone.instant(zone, range.from, "00:00"),
                end: TimeZone.instant(zone, PlainDate.add(range.to, { days: 1 }), "00:00"),
            };
            display.query.setWindow(window);
            properties.onChange(window);
        },
    );

    return <></>;
}

// ================================================================================
// Timeline
// ================================================================================

/** Render a timeline, or rows when narrow. */
export function ObjectLayoutTimeline(): JSX.Element {
    // wait for the rows, whose span the timeline opens at
    const display = useDisplay();
    const shows = useShows("timeline");
    const rows = () => (shows() ? display.rows() : undefined);

    return (
        <Show when={rows()}>
            <Show when={display.isNarrow()} fallback={<ObjectLayoutTimelineBars />}>
                <ObjectLayoutRows />
            </Show>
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
                scroll={display.scroll}
            >
                <FeedItems
                    each={display.rows()}
                    itemKey={(row) => row.id}
                    label={(row) => TITLE_LINE.plain(appearance(row).title)}
                    estimateSize={() => ENTRY_HEIGHT}
                >
                    {(row) =>
                        properties.children === undefined ? (
                            <ObjectLayoutFeedItem row={row} />
                        ) : (
                            properties.children(row)
                        )
                    }
                </FeedItems>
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
            <ObjectRowIcon object={display.object} row={properties.row} />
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
                        time="timestamp"
                    />
                )}
            </For>
        </div>
    );
}

/** Render a chart, then the objects in the same groups. */
export function ObjectLayoutChart(): JSX.Element {
    // follow the display while it shows a chart
    const display = useDisplay();
    useShows("chart");
    const chart = () => {
        const shown = display.query.layout().display;

        return shown.kind === "chart" ? shown : undefined;
    };

    return (
        <Show when={chart()}>
            {(shown) => (
                <>
                    <div
                        // list all objects again
                        onKeyDown={(event) => {
                            if (event.key === "Escape" && display.query.selection() !== undefined) {
                                event.preventDefault();
                                display.query.select(undefined);
                            }
                        }}
                        {...style.attrs(
                            styles.chart,
                            shown().form === "donut" && styles.chartRing,
                            Layout.period(display.query.layout()) !== undefined && styles.chartTime,
                        )}
                    >
                        <ObjectChart query={display.query} display={shown()} />
                    </div>

                    {/* What the chart selects in the list, with a way back */}
                    <ObjectChartSelection query={display.query} />

                    {/* The objects, in the groups that the chart measures */}
                    <ObjectLayoutRows />
                </>
            )}
        </Show>
    );
}

/** The properties of a small month that moves the calendar of a type's list. */
export interface ObjectLayoutMonthProperties {
    /** The type of the objects, one with times. */
    readonly object: ObjectType;
    /** The condition of the objects whose days it marks, every object's by default. */
    readonly within?: JsonCondition;
}

/** Render a small month beside a list: dots on the days with objects, and a day shown on click. */
export function ObjectLayoutMonth(properties: ObjectLayoutMonthProperties): JSX.Element {
    // read the type's list and the layout that shows a calendar
    const { object } = untrack(() => properties);
    const view = useFrame();
    const route = present(view.listing(object), `the listing of '${object.name}'`);
    const [location, navigate] = useLocation(view);
    const catalog = new LayoutCatalog(object);
    const layout = present(
        object.layouts.find((each) => each.display.kind === "calendar"),
        `the calendar of '${object.name}'`,
    );

    // show the month of the day listed, today's without one, until the person turns it
    const locale = useLocale();
    const { clock } = useEnvironment();
    const isListed = () => location().route === route;
    const day = createMemo(() => (isListed() ? location().query.day : undefined));
    const [month, setMonth] = createSignal(() =>
        PlainDate.with(day() ?? TimeZone.date(locale().timeZone, clock.now()), { day: 1 }),
    );

    // read the objects of the month, with the days around it
    const range = createMemo(() => ({
        from: PlainDate.add(month(), { days: -WEEK_DAYS }),
        to: PlainDate.add(month(), { months: 1, days: WEEK_DAYS }),
    }));
    const window = createMemo(() => {
        const { from, to } = range();
        const { timeZone } = locale();

        return {
            start: TimeZone.instant(timeZone, from, "00:00"),
            end: TimeZone.instant(timeZone, to, "00:00"),
        };
    });

    // follow the objects in it
    const { objects } = useCalendarLayout(
        { key: object.name, type: object, layout },
        window,
        () => properties.within ?? {},
    );

    // list the days they take, each repeat on its own
    const marked = createMemo(() => {
        // read the days shown and the moment
        const days = range();
        const { timeZone } = locale();
        const moment = { now: clock.now(), timeZone };

        // take each day from an event's first to its last
        return new Set(
            objects()
                .flatMap(({ placement, row, looks }) => placement.event(row, looks, moment))
                .flatMap((event) => CalendarEvent.occurrences(event, days, timeZone))
                .flatMap(({ event }) => {
                    const { start, end } = CalendarEvent.span(event, timeZone);
                    const count = PlainDate.daysUntil(start, end) + 1;

                    return Array.from({ length: count }, (_, index) =>
                        PlainDate.add(start, { days: index }),
                    );
                }),
        );
    });

    // show a day on the calendar, in place of a layout without days
    const show = (picked: PlainDate): void => {
        const shown = isListed() ? location().query.layout : undefined;
        const isCalendar = catalog.shown(shown).display.kind === "calendar";
        navigate({
            route,
            parameters: {},
            query: {
                day: picked,
                phase: undefined,
                ...(isCalendar ? {} : { layout: layout.name }),
            },
        });
    };

    return (
        <Calendar
            size="sm"
            aria-label={locale().render(layout.title)}
            selected={day()}
            month={month()}
            onSelect={show}
            onMonthChange={(first) => void setMonth(first)}
            isDateMarked={(each) => marked().has(each)}
            xstyle={styles.small}
        />
    );
}
