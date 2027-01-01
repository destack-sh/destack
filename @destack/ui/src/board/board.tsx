import { transition } from "@destack/theme/motion";
import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import {
    color,
    radius,
    shadow,
    size,
    space,
    stroke,
    weight,
    width,
    swatch,
} from "@destack/theme/tokens.stylex";
import { bar } from "../shell/bands.stylex.ts";
import { text } from "@destack/theme/text";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { type Direction, type Localization, t } from "@destack/locale";
import {
    isTextField,
    handle,
    type ActionRegistry,
    type Accessor,
    createContext,
    createControllableSignal,
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    flush,
    For,
    type JSX,
    merge,
    omit,
    onCleanup,
    Show,
    untrack,
    useContext,
    useActions,
    useLocale,
} from "@destack/view";
import type { Action, ActionInputs, ValuesOf } from "@destack/object";
import {
    clearSelection,
    createItem,
    hideColumn,
    moveItems,
    moveItemsTo,
    openItem,
    placeItems,
    removeItems,
    selectAll,
    toggleSelection,
} from "../action/index.ts";
import { Icon } from "../icon/index.ts";
import { Collection, CollectionBuilder } from "../collection/index.ts";
import { Focus, type KeyboardDelegate } from "../focus/index.ts";
import { Press, type InteractionEvent } from "../interaction/index.ts";
import { MenuAction } from "../action/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { contentOr, mergeProperties, renderElement } from "../render/index.ts";
import { type MultipleSelection, Selection } from "../selection/index.ts";
import {
    type VirtualHost,
    VirtualHostContext,
    VirtualList,
    VirtualListItems,
    type VirtualWindow,
} from "../virtual-list/index.ts";
import { type DragItem, useObjectDraggable } from "../drag/index.ts";
import { bleed } from "../page/bleed.stylex.ts";
import type { Scroll } from "../scroll-area/scroller.ts";
import {
    Sortable,
    SortableContainer,
    type SortableElementProperties,
    SortableHandle,
    type SortableHandleProperties,
    SortableItem,
    type SortableActivator,
    SortableMove,
    useSortable,
} from "../sortable/index.ts";
import { surface } from "@destack/theme/surface";

/** The name of a board's row of columns, which its container id ends in. */
const COLUMNS = "columns";

/** The item type of a board's columns, scoped by the board's id. */
const COLUMN_TYPE = "column";

/** The item type of a board's cards. */
export const CARD_TYPE = "card";

/** A card's edge inside its box, which no scrolling column clips, and its cast shadow below. */
const CARD_SHADOW = shadow.raised;

/** The height of a card until it is measured, in pixels, two lines in its padding. */
const CARD_HEIGHT = 64;

/** The styles of a board and its parts. */
const styles = style.create({
    note: {
        color: color.mutedForeground,
    },
    board: {
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        minHeight: 0,
        maxWidth: "100%",
        overflowX: "auto",
        overscrollBehaviorX: "contain",
        scrollSnapType: "x proximity",
        paddingBlock: space[3],
        // keep room for the cards' edges, and the columns in line with a page's column at full bleed
        paddingInline: `max(${bar.inset}, ${bleed.inset})`,
        scrollPaddingInline: `max(${bar.inset}, ${bleed.inset})`,
    },
    // stand as wide as the columns, so the board's inset follows the last one
    columns: {
        display: "flex",
        alignItems: "stretch",
        gap: space[3],
        minWidth: "max-content",
    },
    // fill the height of a board without lanes
    fill: {
        flexGrow: 1,
    },
    column: {
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        width: width.column,
        maxHeight: "100%",
        borderRadius: radius[3],
        backgroundColor: color.muted,
        scrollSnapAlign: "start",
    },
    columnBare: {
        backgroundColor: "transparent",
    },
    over: {
        boxShadow: `inset 0 0 0 ${stroke.border} ${swatch.destructiveMark}`,
    },
    header: {
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minHeight: size[3],
        paddingBlock: space[1],
        paddingInlineStart: `calc(${space[2]} + ${space[3]})`,
        paddingInlineEnd: space[2],
        fontWeight: weight.medium,
    },
    count: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
        fontVariantNumeric: "tabular-nums",
    },
    countOver: {
        color: swatch.destructiveMark,
    },
    toggle: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size[1],
        height: size[1],
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[2],
        color: color.mutedForeground,
        font: "inherit",
    },
    end: {
        marginInlineStart: "auto",
    },
    action: {
        opacity: {
            default: 1,
            [media.hover]: {
                default: 0,
                ":is([data-slot=board-column-header]:hover *)": 1,
                ":is([data-slot=board-column-header]:focus-within *)": 1,
                ":is([aria-expanded=true])": 1,
            },
        },
    },
    grip: {
        position: "absolute",
        insetInlineStart: 0,
        width: `calc(${space[2]} + ${space[3]})`,
        padding: 0,
        opacity: {
            default: 1,
            [media.hover]: { default: 0, ":is(:hover > *)": 1, ":focus-visible": 1 },
        },
    },
    content: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[2],
        minHeight: space[8],
        overflowY: "auto",
        paddingInline: space[2],
        paddingBlockStart: `calc(${stroke.ring} + ${stroke.border})`,
        paddingBlockEnd: space[2],
    },
    cell: {
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        width: width.column,
        borderRadius: radius[3],
        backgroundColor: color.muted,
        paddingBlockStart: space[2],
    },
    cards: {
        display: "flex",
        flexDirection: "column",
        // leave the scrolling to a virtual list inside, as tall as its column
        minHeight: { default: null, ":has(> [data-slot=virtual-list])": 0 },
        gap: space[2],
        margin: {
            default: 0,
            ":has(> [data-slot=virtual-list])": `calc(-1 * (${stroke.ring} + ${stroke.border}))`,
        },
    },
    virtual: {
        minHeight: 0,
    },
    hidden: {
        display: "none",
    },
    hiddenList: {
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        gap: space[1],
        width: width.column,
        paddingBlock: space[1],
        paddingInline: space[2],
    },
    hiddenTitle: {
        display: "flex",
        alignItems: "center",
        minHeight: size[1],
        paddingInline: space[3],
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    hiddenRow: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minHeight: size[2],
        paddingInlineStart: space[3],
        paddingInlineEnd: space[1],
        borderRadius: radius[3],
        backgroundColor: color.muted,
    },
    hiddenRowAimed: {
        boxShadow: `inset 0 0 0 ${stroke.ring} ${swatch.accentMark}`,
    },
    hiddenLabel: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
    lane: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
    },
    laneHeader: {
        position: "sticky",
        insetInlineStart: 0,
        display: "flex",
        alignItems: "center",
        gap: space[2],
        width: "max-content",
        minHeight: size[3],
        fontWeight: weight.medium,
    },
    laneCells: {
        display: "flex",
        alignItems: "stretch",
        gap: space[3],
    },
    item: {
        borderWidth: { default: null, [media.forcedColors]: stroke.border },
        borderStyle: { default: null, [media.forcedColors]: "solid" },
        paddingBlock: space[2],
        paddingInline: space[3],
        borderRadius: radius[3],
        boxShadow: CARD_SHADOW,
    },
    itemTitle: {
        fontWeight: weight.medium,
    },
    // space the values wider than their buttons' padding
    itemValues: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: space[3],
        rowGap: space[1],
        color: color.mutedForeground,
    },
    lifting: {
        cursor: { default: "grab", ":active": "grabbing" },
    },
    selected: {
        boxShadow: `0 0 0 ${stroke.ring} ${swatch.accentMark}`,
    },
    add: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        paddingBlock: space[1],
        marginInline: space[2],
        marginBlockEnd: space[2],
        paddingInline: space[3],
        borderWidth: 0,
        borderRadius: radius[3],
        color: color.mutedForeground,
        font: "inherit",
        textAlign: "start",
    },
    composer: {
        display: "block",
        flexShrink: 0,
        alignSelf: "stretch",
        marginInline: space[2],
        marginBlockEnd: space[2],
        fieldSizing: "content",
        paddingBlock: space[2],
        paddingInline: space[3],
        borderWidth: { default: 0, [media.forcedColors]: stroke.border },
        borderRadius: radius[3],
        outlineStyle: "none",
        boxShadow: CARD_SHADOW,
        color: color.foreground,
        font: "inherit",
        resize: "none",
        "::placeholder": { color: color.mutedForeground },
    },
});

/** How a board's cells order their cards: by hand, or sorted by the owner so moves only re-file. */
export type BoardOrder = "manual" | "sorted";

/** A cell of a board: a column, in a lane where the board has lanes. */
export interface BoardCell {
    /** The id of the column. */
    readonly column: string;
    /** The id of the lane, none on a board without lanes. */
    readonly lane: string | undefined;
}

/** Cards landing in a cell between two cards, one after another in their order. */
export interface BoardMove extends BoardCell {
    /** The ids of the cards, in their order. */
    readonly ids: readonly string[];
    /** The id of the card before them, undefined at the start. */
    readonly previous: string | undefined;
    /** The id of the card after them, undefined at the end. */
    readonly next: string | undefined;
}

/** The verbs of a board's moves. */
export const BoardMove = {
    /** Apply a move to the owner's lists of cards, keyed by cell as the owner keys them. */
    apply<Item>(
        lists: Readonly<Record<string, readonly Item[]>>,
        move: Pick<BoardMove, "ids" | "column" | "lane" | "next">,
        keyOf: (cell: BoardCell) => string,
        idOf: (item: Item) => string,
    ): Record<string, readonly Item[]> {
        // insert each card before the next card, which keeps the cards in their order
        const container = keyOf(move);

        return move.ids.reduce(
            (current, id) => SortableMove.apply(current, { id, container, next: move.next }, idOf),
            lists,
        );
    },
};

/** Another view's item dropped into a cell between two cards. */
export interface BoardDrop extends BoardCell {
    /** The id of the item. */
    readonly id: string;
    /** The type of the item, another view's. */
    readonly type: string;
    /** The id of the card before it, undefined at the start. */
    readonly previous: string | undefined;
    /** The id of the card after it, undefined at the end. */
    readonly next: string | undefined;
    /** What it brings from outside the page, such as files, nothing of an item of the page. */
    readonly items: readonly DragItem[];
}

/** A column moving along the row between two columns. */
export interface BoardColumnMove {
    /** The id of the column. */
    readonly id: string;
    /** The id of the column before it, undefined at the start. */
    readonly previous: string | undefined;
    /** The id of the column after it, undefined at the end. */
    readonly next: string | undefined;
}

/** A card a person writes into a cell's composer, at its start or its end. */
export interface BoardDraft extends BoardCell {
    /** The card's title, as the person wrote it. */
    readonly title: string;
    /** Where in the cell it goes. */
    readonly position: BoardPosition;
}

/** Where in a cell a composer writes its card. */
export type BoardPosition = "start" | "end";

/** A card of a board as its control collects it. */
interface BoardCard {
    /** The card's id. */
    readonly key: string;
    /** The cell it stands in. */
    readonly cell: BoardCell;
    /** The id of its cell's sortable container. */
    readonly cellId: string;
    /** The card's text, which typeahead and announcements read. */
    readonly text: Accessor<string>;
    /** The card's element, which orders it among the others. */
    readonly element: Accessor<HTMLElement | undefined>;
}

/** A column or a lane of a board, which its headers and cells read. */
export interface BoardTrack {
    /** The track's id. */
    readonly key: string;
    /** The track's name. */
    readonly label: Accessor<string>;
    /** The track's element, which orders it among the others. */
    readonly element: Accessor<HTMLElement | undefined>;
}

/** A column of a board: a track with a limit of cards. */
export interface BoardColumnTrack extends BoardTrack {
    /** The most cards the column should take, none without a limit. */
    readonly limit: Accessor<number | undefined>;
}

/** A cell's virtual list: its window, and its cards in order, mounted or not. */
interface BoardWindow {
    /** The cell's id. */
    readonly cellId: string;
    /** The virtual list's window of cards. */
    readonly window: VirtualWindow;
    /** The cell's cards in order, those out of view by their text alone. */
    readonly cards: Accessor<readonly BoardCard[]>;
}

/** A hidden column's row in the hidden list. */
interface BoardHiddenRow {
    /** The column's key. */
    readonly column: string;
    /** The row's element, which drags aim at. */
    readonly element: Accessor<HTMLElement | undefined>;
}

/** What opened a composer, which takes the focus back as it closes: a card by c, or a button. */
export type BoardOpener =
    | { readonly kind: "card"; readonly key: string; readonly nearest: string | undefined }
    | { readonly kind: "button"; readonly button: () => HTMLElement };

/** The open composer, and what opened it. */
export interface BoardComposition {
    /** The composer's id, by its cell and position. */
    readonly composer: string;
    /** What opened it. */
    readonly opener: BoardOpener;
}

/** What a board counts the cards of: a column across its lanes, or a lane across its columns. */
export type BoardTotal = { readonly column: string } | { readonly lane: string };

/** The properties of a board, the native element's attributes included. */
export interface BoardProperties extends SortableElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> {
    /** What scrolls the columns' cards: each column, by default, or the page around the board. */
    readonly scroll?: Scroll;
    /** Handle a person moving cards into a cell between two cards, once per move. */
    readonly onItemMove?: (move: BoardMove) => void;
    /** Handle a person moving a column between two columns, absent to fix the columns in place. */
    readonly onColumnMove?: (move: BoardColumnMove) => void;
    /** Report whether a card may move into a column, every column by default. */
    readonly isAllowed?: (item: string, column: string) => boolean;
    /** Handle a person opening a card with a plain press or Enter. */
    readonly onAction?: (key: string) => void;
    /** Read the object a card stands for, which actions on its type take, absent for none. */
    readonly reference?: (key: string) => ObjectReference | undefined;
    /** Handle a person removing cards with Delete or a menu. */
    readonly onItemRemove?: (keys: readonly string[]) => void;
    /** Handle a person writing a new card into a cell's composer. */
    readonly onCreate?: (draft: BoardDraft) => void;
    /** The types of other views' items the board takes, which it hands to its receiver. */
    readonly dropTypes?: readonly string[];
    /** Handle an item of another view dropped into a cell. */
    readonly onReceive?: (drop: BoardDrop) => void;
    /** Count the cards of a column or a lane, those drawn by default. */
    readonly count?: (within: BoardTotal) => number | undefined;
    /** How the cells order their cards, by hand by default. */
    readonly order?: BoardOrder;
    /** The selected cards, controlled or the board's, replacing on a plain press by default. */
    readonly selection?: MultipleSelection;
    /** The hidden columns, listed at the end of the columns' row, controlled. */
    readonly hiddenColumns?: readonly string[];
    /** The columns hidden at first, uncontrolled. */
    readonly defaultHiddenColumns?: readonly string[];
    /** Report the hidden columns as a person hides or shows one. */
    readonly onHiddenColumnsChange?: (columns: readonly string[]) => void;
    /** The collapsed lanes, controlled. */
    readonly collapsedLanes?: readonly string[];
    /** The lanes collapsed at first, uncontrolled. */
    readonly defaultCollapsedLanes?: readonly string[];
    /** Report the collapsed lanes as a person collapses or expands one. */
    readonly onCollapsedLanesChange?: (lanes: readonly string[]) => void;
    /** The name announcements call the row of columns by. */
    readonly label?: string;
}

/** The properties of a board's column, the native element's attributes included. */
export interface BoardColumnProperties extends SortableElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> {
    /** The column's id, which a card's move reports. */
    readonly id: string;
    /** The column's name, which announcements call it by. */
    readonly label: string;
    /** The most cards the column should take, after kanban's work-in-progress limits. */
    readonly limit?: number;
}

/** The properties of a board's lane, the native element's attributes included. */
export interface BoardLaneProperties extends SortableElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> {
    /** The lane's id, which a card's move reports. */
    readonly id: string;
    /** The lane's name, which announcements call its cells by. */
    readonly label: string;
}

/** The items of a cell, each drawn as a card, only those in view outside lanes. */
export interface BoardItems<Item> {
    /** The items in order. */
    readonly each: readonly Item[];
    /** Read the id of an item. */
    readonly itemKey: (item: Item) => string;
    /** Estimate the height of a card before it is measured, in pixels. */
    readonly estimateSize?: (index: number) => number;
    /** Render an item's card. */
    readonly children: (item: Item) => JSX.Element;
}

/** The cards of a cell themselves, such as the few of a fixed board. */
export interface BoardElements {
    /** The items, absent for the cards themselves. */
    readonly each?: undefined;
    /** The id of an item, absent without items. */
    readonly itemKey?: undefined;
    /** The height of an item's card, absent without items. */
    readonly estimateSize?: undefined;
    /** The cards. */
    readonly children?: JSX.Element;
}

/** The properties of a cell's cards, the native element's attributes included. */
export type BoardColumnContentProperties<Item = unknown> = Omit<
    SortableElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
    "children"
> & {
    /** Read a card's text by its id, which cards out of view need. */
    readonly textOf?: (id: string) => string;
} & (BoardItems<Item> | BoardElements);

/** The properties of a lane's cell, the native element's attributes included. */
export interface BoardLaneCellProperties extends SortableElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> {
    /** The id of the column the cell stands under. */
    readonly column: string;
}

/** The properties of a cell's composer, the native button's attributes included. */
export interface BoardComposerProperties extends SortableElementProperties<
    JSX.ButtonHTMLAttributes<HTMLButtonElement>
> {
    /** Where the new card goes, the cell's end by default. */
    readonly position?: BoardPosition;
}

/** The properties of a board's card, the native element's attributes included. */
export interface BoardItemProperties extends SortableElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> {
    /** The card's id, which a move reports. */
    readonly id: string;
    /** The name announcements call it by, its text by default. */
    readonly label?: string;
    /** Whether the card stays where it is. */
    readonly disabled?: boolean;
    /** The element that lifts the card: the whole card by default, or its handle. */
    readonly activator?: SortableActivator;
}

/** The cards of a board by cell, the one focused card, the selection and composers. */
export class BoardState {
    /** The cards of cells without a virtual list, in document order. */
    readonly cards: CollectionBuilder<BoardCard>;
    /** The mounted cards of cells with a virtual list, which their elements come from. */
    readonly #mounted = new Map<string, BoardCard>();
    /** The columns in document order. */
    readonly columns: CollectionBuilder<BoardColumnTrack>;
    /** The lanes in document order, none on a board without lanes. */
    readonly lanes: CollectionBuilder<BoardTrack>;
    /** The cards by cell, one section per cell, lane by lane. */
    readonly collection: Collection<BoardCard>;
    /** The focused card, the whole board's one tab stop. */
    readonly focus: Focus<string>;
    /** The selected cards, which bulk actions apply to. */
    readonly selection: Selection;
    /** The hidden columns. */
    readonly hiddenColumns: Accessor<readonly string[]>;
    /** Hide or show columns. */
    readonly setHiddenColumns: (columns: readonly string[]) => void;
    /** The collapsed lanes. */
    readonly collapsedLanes: Accessor<readonly string[]>;
    /** Collapse or expand lanes. */
    readonly setCollapsedLanes: (lanes: readonly string[]) => void;
    /** The open composer, by its cell and position, none while every composer is closed. */
    readonly composing: Accessor<BoardComposition | undefined>;
    /** Open a composer by its cell and position, or close it. */
    readonly setComposing: (composing: BoardComposition | undefined) => void;
    /** The board's properties, read for its handlers. */
    readonly properties: BoardProperties;
    /** The board's id, which tells its containers from another board's. */
    readonly #id: string;
    /** The drag type of the board's cards, which no other board's lists take. */
    readonly cardType: string;
    /** The drag type of the board's columns, which no other board's row takes. */
    readonly columnType: string;
    /** The ids of the shown cells. */
    readonly #shownCellIds: Accessor<ReadonlySet<string>>;
    /** The keys of each cell's cards in document order, by cell id. */
    readonly #byCell: Accessor<ReadonlyMap<string, readonly string[]>>;
    /** The cells' virtual lists by cell id. */
    readonly #windows: CollectionBuilder<BoardWindow>;
    /** The mounted composers. */
    readonly #composers: CollectionBuilder<string>;
    /** The mounted list of hidden columns, none or one. */
    readonly #hiddenLists: CollectionBuilder<object>;
    /** The hidden list's row of each hidden column, which drags aim at, none without a list. */
    readonly #hiddenRows: CollectionBuilder<BoardHiddenRow>;
    /** The column menus mounted, whose Hide needs a hidden list. */
    readonly #columnMenus: CollectionBuilder<object>;
    /** The locale the actions' titles are written in. */
    readonly #locale: ReturnType<typeof useLocale>;
    /** The page's actions, which the board handles its own among. */
    readonly #actions: ActionRegistry;
    /** The board's element. */
    #root: HTMLElement | undefined;

    /** Collect a board's cards, columns and lanes as they mount. */
    constructor(
        properties: BoardProperties,
        locale: ReturnType<typeof useLocale>,
        actions: ActionRegistry,
    ) {
        // collect cards, columns and lanes in document order, a remounted one replacing its earlier
        this.properties = properties;
        this.#locale = locale;
        this.#actions = actions;
        this.#id = createUniqueId();
        this.cardType = `${this.#id} ${CARD_TYPE}`;
        this.columnType = `${this.#id} ${COLUMN_TYPE}`;
        this.cards = new CollectionBuilder(
            (card) => card.element(),
            (card) => card.key,
        );
        this.columns = new CollectionBuilder(
            (column) => column.element(),
            (column) => column.key,
        );
        this.lanes = new CollectionBuilder(
            (lane) => lane.element(),
            (lane) => lane.key,
        );

        // index the cards by cell
        this.#byCell = createMemo(() => {
            const cells = new Map<string, string[]>();
            for (const card of this.cards.items()) {
                const keys = cells.get(card.cellId) ?? [];
                keys.push(card.key);
                cells.set(card.cellId, keys);
            }

            return cells;
        });
        this.#windows = new CollectionBuilder(undefined, (entry) => entry.cellId);
        this.#shownCellIds = createMemo(
            () => new Set(this.shownCells().map((cell) => this.cellId(cell))),
        );
        this.collection = new Collection({
            sections: () => {
                // list each cell's cards from the index, the cards found by key once
                const cards = new Map(this.cards.items().map((card) => [card.key, card]));

                return this.shownCells().map((cell) => {
                    // take a virtual list's cards, mounted or not, else the mounted cards
                    const cellId = this.cellId(cell);
                    const items =
                        this.#windows.item(cellId)?.cards() ??
                        this.keysIn(cell).map((key) =>
                            present(cards.get(key), `the board card '${key}'`),
                        );

                    return { key: cellId, label: this.labelOf(cell), items };
                });
            },
            key: (card) => card.key,
            text: (card) => card.text(),
        });

        // follow the collapsed columns and lanes, controlled or the board's
        [this.hiddenColumns, this.setHiddenColumns] = createControllableSignal<readonly string[]>({
            isControlled: () => properties.hiddenColumns !== undefined,
            value: () => properties.hiddenColumns ?? [],
            defaultValue: untrack(() => properties.defaultHiddenColumns ?? []),
            onChange: (columns) => properties.onHiddenColumnsChange?.(columns),
        });
        [this.collapsedLanes, this.setCollapsedLanes] = createControllableSignal<readonly string[]>(
            {
                isControlled: () => properties.collapsedLanes !== undefined,
                value: () => properties.collapsedLanes ?? [],
                defaultValue: untrack(() => properties.defaultCollapsedLanes ?? []),
                onChange: (lanes) => properties.onCollapsedLanesChange?.(lanes),
            },
        );

        // move one focused card across the shown cells, and select several
        this.focus = new Focus({
            delegate: new BoardDelegate(this),
            mode: "roving",
            reveal: (key) => this.#reveal(key),
        });
        this.selection = new Selection(
            merge(() => properties.selection ?? { multiple: true, behavior: "replace" }),
        );

        // open one composer at a time
        [this.composing, this.setComposing] = createSignal<BoardComposition | undefined>(undefined);
        this.#composers = new CollectionBuilder(undefined, (id) => id);

        // follow the hidden list's rows and count the column menus as they mount
        this.#hiddenLists = new CollectionBuilder();
        this.#hiddenRows = new CollectionBuilder(undefined, (row) => row.column);
        this.#columnMenus = new CollectionBuilder();
    }

    /** Read the id of the board's row of columns, unique among boards. */
    columnsId(): string {
        return `${this.#id} ${COLUMNS}`;
    }

    /** Read the cell of a sortable container id, none for another board's container. */
    cellOfId(id: string): BoardCell | undefined {
        // read the board, lane and column the id was written from
        const parsed: unknown = id.startsWith("[") ? JSON.parse(id) : undefined;
        if (!Array.isArray(parsed)) {
            return undefined;
        }
        const board: unknown = parsed[0];
        const lane: unknown = parsed[1];
        const column: unknown = parsed[2];
        if (board !== this.#id) {
            return undefined;
        }

        return typeof column === "string" && (lane === null || typeof lane === "string")
            ? { column, lane: lane ?? undefined }
            : undefined;
    }

    /** Read the group a lane's cells share, which a lifted card crosses within by keys. */
    laneGroup(lane: string | undefined): string {
        return JSON.stringify([this.#id, lane ?? null]);
    }

    /** Read the sortable container id of a cell, unique among boards. */
    cellId(cell: BoardCell): string {
        return JSON.stringify([this.#id, cell.lane ?? null, cell.column]);
    }

    /** List the board's cells, lane by lane, each lane's columns in order. */
    cells(): BoardCell[] {
        const lanes = this.lanes.items();
        const columns = this.columns.items();

        return lanes.length === 0
            ? columns.map((column) => ({ column: column.key, lane: undefined }))
            : lanes.flatMap((lane) =>
                  columns.map((column) => ({ column: column.key, lane: lane.key })),
              );
    }

    /** List the cells that show: those outside collapsed columns and lanes. */
    shownCells(): BoardCell[] {
        return this.cells().filter(
            (cell) =>
                !this.isHidden(cell.column) &&
                (cell.lane === undefined || !this.isLaneCollapsed(cell.lane)),
        );
    }

    /** List the keys of a cell's cards in order, a virtual list's out of view included. */
    keysIn(cell: BoardCell): readonly string[] {
        const id = this.cellId(cell);

        return this.#windows.item(id)?.window.keys() ?? this.#byCell().get(id) ?? [];
    }

    /** Report whether a card shows and takes the focus: one outside collapsed tracks. */
    isShown(key: string): boolean {
        const cellId = this.cellIdOf(key);

        return cellId !== undefined && this.#shownCellIds().has(cellId);
    }

    /** Read the id of a card's cell, a virtual list's card out of view included. */
    cellIdOf(key: string): string | undefined {
        // find the card among the virtual lists' cards, else among the mounted cards
        for (const each of this.#windows.items()) {
            if (each.window.positions().has(key)) {
                return each.cellId;
            }
        }

        return this.cards.item(key)?.cellId;
    }

    /** Read a card's place among its virtual list's cards and their number, none elsewhere. */
    placeOf(key: string): { readonly index: number; readonly size: number } | undefined {
        for (const each of this.#windows.items()) {
            const index = each.window.positions().get(key);
            if (index !== undefined) {
                return { index, size: each.window.positions().size };
            }
        }

        return undefined;
    }

    /** List the cards a cell's virtual list mounts out of view: the focused card. */
    persistedIn(cell: BoardCell): readonly string[] {
        const key = this.focus.current();
        const each = this.#windows.item(this.cellId(cell));

        return key !== undefined && each?.window.positions().has(key) === true ? [key] : [];
    }

    /** Add a column until it unmounts. */
    addColumn(column: BoardColumnTrack): void {
        this.columns.add(column);
    }

    /** Add a lane until it unmounts. */
    addLane(lane: BoardTrack): void {
        this.lanes.add(lane);
    }

    /** Add a card until it unmounts, a virtual list's card among its mounted ones. */
    addCard(card: BoardCard): void {
        // add a virtual list's card apart, refusing a card its list lacks
        const windowed = untrack(() => this.#windows.item(card.cellId));
        if (windowed !== undefined && untrack(() => !windowed.window.positions().has(card.key))) {
            throw new TypeError(`board card '${card.key}' is not among its virtual list's keys`);
        }
        if (windowed === undefined) {
            this.cards.add(card);
        } else {
            this.#mounted.set(card.key, card);
            onCleanup(() => {
                if (this.#mounted.get(card.key) === card) {
                    this.#mounted.delete(card.key);
                }
            });
        }

        // focus the card's element as the focus reaches it
        this.focus.bind(() => card.key, card.element);
    }

    /** Add a cell's virtual list until it unmounts, its cards out of view read by their text. */
    addWindow(cell: BoardCell, window: VirtualWindow, textOf: (id: string) => string): void {
        // stand each card in by its key and text, with its element once it mounts
        const cellId = this.cellId(cell);
        const cards = createMemo(() =>
            window.keys().map((key) => ({
                key,
                cell,
                cellId,
                text: () => textOf(key),
                element: () => this.#mounted.get(key)?.element(),
            })),
        );

        // add the list under its cell until it unmounts
        this.#windows.add({ cellId, window, cards });
    }

    /** Add a cell's composer at a position until it unmounts. */
    addComposer(cell: BoardCell, position: BoardPosition): void {
        this.#composers.add(this.composerId(cell, position));
    }

    /** Read the id of a cell's composer at a position. */
    composerId(cell: BoardCell, position: BoardPosition): string {
        return `${this.cellId(cell)} ${position}`;
    }

    /** Read the composer a column's new button opens: its first shown cell's top, else its end. */
    newComposerIn(column: string): string | undefined {
        return this.shownCells()
            .flatMap((cell) =>
                cell.column === column
                    ? [this.composerId(cell, "start"), this.composerId(cell, "end")]
                    : [],
            )
            .find((id) => this.#hasComposer(id));
    }

    /** Add the board's list of hidden columns until it unmounts. */
    addHiddenList(): void {
        this.#hiddenLists.add({});
    }

    /** Add a column menu until it unmounts, whose Hide needs a list of hidden columns. */
    addColumnMenu(): void {
        this.#columnMenus.add({});
    }

    /** Report whether a column's menu hides columns. */
    hasColumnMenu(): boolean {
        return this.#columnMenus.size() > 0;
    }

    /** Read the number of lists of hidden columns. */
    hiddenListCount(): number {
        return this.#hiddenLists.size();
    }

    /** Report whether columns hide, by a menu or by the owner, with no hidden list to go into. */
    isMissingHiddenList(): boolean {
        const isHiding = this.#columnMenus.size() > 0 || this.hiddenColumns().length > 0;

        return isHiding && this.#hiddenLists.size() === 0;
    }

    /** Read a column by its key, refusing a key of none. */
    columnOf(key: string): BoardColumnTrack {
        const column = this.columns.item(key);
        if (column === undefined) {
            throw new TypeError(`board column '${key}' is not on the board`);
        }

        return column;
    }

    /** Read a lane by its key, refusing a key of none. */
    laneOf(key: string): BoardTrack {
        const lane = this.lanes.item(key);
        if (lane === undefined) {
            throw new TypeError(`board lane '${key}' is not on the board`);
        }

        return lane;
    }

    /** Read the name announcements call a cell by: its column's, with its lane's. */
    labelOf(cell: BoardCell): string {
        const column = this.columnOf(cell.column).label();

        return cell.lane === undefined
            ? column
            : this.#locale().render(t`${column} for ${this.laneOf(cell.lane).label()}`);
    }

    /** Count the cards of a column or a lane, absent for one its owner has not counted. */
    count(within: BoardTotal): number | undefined {
        // ask the owner, whose cells may have more cards than they draw
        const { count } = this.properties;
        if (count !== undefined) {
            return count(within);
        }

        // count the cards the cells draw
        return this.cells()
            .filter((cell) =>
                "column" in within ? cell.column === within.column : cell.lane === within.lane,
            )
            .reduce((total, cell) => total + this.keysIn(cell).length, 0);
    }

    /** Report whether a column has more cards than its limit. */
    isOver(column: string): boolean {
        // report none without a limit, nor before the count
        const limit = this.columnOf(column).limit();
        const count = limit === undefined ? undefined : this.count({ column });

        return limit !== undefined && count !== undefined && count > limit;
    }

    /** Report whether a column is hidden. */
    isHidden(column: string): boolean {
        return this.hiddenColumns().includes(column);
    }

    /** Report whether a lane is collapsed. */
    isLaneCollapsed(lane: string): boolean {
        return this.collapsedLanes().includes(lane);
    }

    /** Hide a column into the hidden list, or show it. */
    toggleHidden(column: string): void {
        const hidden = this.hiddenColumns();
        this.setHiddenColumns(
            hidden.includes(column)
                ? hidden.filter((each) => each !== column)
                : [...hidden, column],
        );
    }

    /** Add a hidden column's row in the hidden list until it unmounts. */
    addHiddenRow(column: string, element: Accessor<HTMLElement | undefined>): void {
        this.#hiddenRows.add({ column, element });
    }

    /** Read the element drags aim at to land in a cell: its hidden column's row while hidden. */
    targetOf(cell: BoardCell, element: HTMLElement): HTMLElement {
        // aim at the cell itself while its column shows
        if (!this.isHidden(cell.column)) {
            return element;
        }

        return present(
            untrack(() => this.#hiddenRows.item(cell.column))?.element(),
            `the hidden list's row of column '${cell.column}'`,
        );
    }

    /** Report whether a cell accepts an item: a hidden cell in a lane only that lane's cards. */
    accepts(cell: BoardCell, key: string): boolean {
        // refuse a card the owner bars from the column
        const isCard = this.collection.has(key);
        if (isCard && !this.isAllowed(key, cell.column)) {
            return false;
        }
        // let a hidden cell in a lane take only that lane's cards, one row standing for all
        else if (this.isHidden(cell.column) && cell.lane !== undefined) {
            const from = isCard ? this.cellIdOf(key) : undefined;

            return from !== undefined && this.cellOfId(from)?.lane === cell.lane;
        }

        return true;
    }

    /** Collapse a lane, or expand it. */
    toggleLane(lane: string): void {
        const collapsed = this.collapsedLanes();
        this.setCollapsedLanes(
            collapsed.includes(lane)
                ? collapsed.filter((each) => each !== lane)
                : [...collapsed, lane],
        );
    }

    /** Select or open a pressed card: open on a plain press, select with a modifier. */
    press(key: string, gesture: InteractionEvent): void {
        // select with command, control or shift, or by any press on a board that opens nothing
        if (this.selection.isSelecting(gesture, this.properties.onAction !== undefined)) {
            this.selection.select(key, gesture, this.collection);
        }
        // open the card
        else {
            this.properties.onAction?.(key);
        }
    }

    /** Take a key on the board: select every shown card, clear, or move the focus. */
    keyDown(event: KeyboardEvent, direction: Direction): void {
        // leave keys from outside the cards, such as a menu's, and keys a card, drag or field took
        const focused = this.focus.current();
        const isFromCard =
            event.target instanceof Element &&
            event.target.closest("[data-slot=board-item]") !== null;
        if (
            !isFromCard ||
            event.defaultPrevented ||
            isTextField(event.target) ||
            this.#actions.press(event, this.root())
        ) {
            return;
        }

        // move the focus across the shown cells, extending the selection with shift
        const target = this.focus.move(event, direction);
        if (target !== undefined && focused !== undefined && event.shiftKey) {
            this.selection.extendFrom(focused, target, this.collection);
        }
    }

    /** List the cards an action takes at an element: the selection, else the card around it. */
    targets(element: Element | null): readonly string[] {
        // find the card around the element
        const around = this.#itemAt(element);
        const value = this.keyAt(element);
        const item =
            around === undefined || value === undefined || !this.collection.has(value)
                ? undefined
                : { value, element: around };

        return this.selection
            .targetsAt(element, item, this.collection)
            .filter((each) => each === value || this.isShown(each));
    }

    /** List the cards an action on a card takes: its selection's shown ones, else it. */
    targetsOf(key: string): readonly string[] {
        return this.selection
            .targets(key, this.collection)
            .filter((each) => each === key || this.isShown(each));
    }

    /** Read the board's element, absent until it mounts. */
    root(): HTMLElement | undefined {
        return this.#root;
    }

    /** Set the board's element. */
    setRoot(element: HTMLElement): void {
        this.#root = element;
    }

    /** Read the key of the card around an element, absent outside one. */
    keyAt(element: Element | null): string | undefined {
        return this.#itemAt(element)?.dataset["item"];
    }

    /** Find the card around an element, absent outside one. */
    #itemAt(element: Element | null): HTMLElement | undefined {
        return element?.closest<HTMLElement>("[data-slot=board-item]") ?? undefined;
    }

    /** List what handles the actions on the board and its cards, for its element's `ref`. */
    handleActions(direction: () => Direction): ((element: Element) => void)[] {
        // handle an action where a card is, on the selection it is in
        const onCard = <Inputs extends ActionInputs>(
            action: Action<Inputs>,
            isEnabled: (key: string) => boolean,
            run: (key: string, values: ValuesOf<Inputs>) => void,
        ) =>
            handle(action, {
                isEnabled: (element) => {
                    const key = this.keyAt(element);

                    return key !== undefined && this.collection.has(key) && isEnabled(key);
                },
                run: ({ element, values }) =>
                    run(present(this.keyAt(element), "the card an action runs on"), values),
            });
        const { properties } = this;
        const composerOf = (key: string) => this.#composerIn(this.#cardOf(key).cell);
        const sign = () => (direction() === "rtl" ? -1 : 1);
        const isMoving = () => properties.onItemMove !== undefined;
        const canRank = (key: string) =>
            isMoving() &&
            (properties.order !== "sorted" || this.#cardOf(key).cell.lane !== undefined);

        return [
            // give the cards to the actions on them
            placeItems({
                targets: (element) => this.targets(element),
                reference: (key) => properties.reference?.(key),
            }),

            // drop the selection for a menu on a card outside it
            this.selection.dropOutside((element) => this.keyAt(element)),

            // select all the shown cards, some of them, or none
            handle(selectAll, {
                run: () =>
                    this.selection.replace(this.shownCells().flatMap((cell) => this.keysIn(cell))),
            }),
            handle(clearSelection, {
                isEnabled: () => this.selection.values().length > 0,
                run: () => this.selection.clear(),
            }),
            onCard(
                toggleSelection,
                () => true,
                (key) => this.selection.toggle(key),
            ),

            // open a lone card, write one into its cell, and remove the cards
            onCard(
                openItem,
                (key) => properties.onAction !== undefined && this.targetsOf(key).length === 1,
                (key) => properties.onAction?.(key),
            ),
            onCard(
                createItem,
                (key) => properties.onCreate !== undefined && composerOf(key) !== undefined,
                (key) => {
                    this.setComposing({
                        composer: present(composerOf(key), "the composer of a card's cell"),
                        opener: { kind: "card", key, nearest: this.#survivor([key]) },
                    });
                },
            ),
            onCard(
                removeItems,
                (key) => properties.onItemRemove !== undefined && this.targetsOf(key).length > 0,
                (key) => {
                    // focus the card that stays nearest the removed ones, then remove them
                    const targets = this.targetsOf(key);
                    const next = this.#survivor(targets);
                    properties.onItemRemove?.(targets);
                    this.refocus(() => next);
                },
            ),

            // move the cards a column over, or a step up or down where they rank
            handle(moveItems, {
                isEnabled: (element) => {
                    const key = this.keyAt(element);

                    return key !== undefined && this.collection.has(key) && isMoving();
                },
                accepts: ({ direction: side }, element) => {
                    const key = this.keyAt(element);
                    const isStep = side === "up" || side === "down";

                    return !isStep || (key !== undefined && canRank(key));
                },
                run: ({ element, values }) => {
                    const key = present(this.keyAt(element), "the card it moves");
                    const side = values.direction;
                    if (side === "left" || side === "right") {
                        const by = side === "left" ? -sign() : sign();
                        this.step(key, this.targetsOf(key), by, 0);
                    } else {
                        this.rank(key, side === "up" ? -1 : 1);
                    }
                },
            }),

            // move the cards to a column that takes them all
            handle(moveItemsTo, {
                isEnabled: (element) => isMoving() && this.columnsFor(element).length > 0,
                choices: (_input, element) =>
                    this.columnsFor(element).map((column) => ({
                        value: column.key,
                        title: column.label(),
                    })),
                run: ({ element, values }) => {
                    // keep the cards in their lane
                    const key = present(this.keyAt(element), "the card an action runs on");
                    const { lane } = this.#cardOf(key).cell;
                    this.place(this.targetsOf(key), { column: values.section, lane });
                    this.refocus(() => key);
                },
            }),
        ];
    }

    /** List the other columns that take every card an action on an element's card takes. */
    columnsFor(element: Element | null): BoardColumnTrack[] {
        // take no column without a card
        const key = this.keyAt(element);
        if (key === undefined || !this.collection.has(key)) {
            return [];
        }
        const from = this.#cardOf(key).cell.column;
        const targets = this.targetsOf(key);

        return this.columns
            .items()
            .filter(
                (column) =>
                    column.key !== from &&
                    targets.every((each) => this.isAllowed(each, column.key)),
            );
    }

    /** Report whether the board lets a card into a column. */
    isAllowed(key: string, column: string): boolean {
        return this.properties.isAllowed?.(key, column) !== false;
    }

    /** Move cards a column or a lane over from a card, past hidden and refusing columns. */
    step(key: string, keys: readonly string[], columns: number, lanes: number): void {
        // read where the card stands, and the next shown column that takes a card, or lane
        const from = this.#cardOf(key).cell;
        const column =
            columns === 0
                ? from.column
                : nextShown(
                      this.columns.items().map((each) => each.key),
                      from.column,
                      columns,
                      (each) =>
                          this.isHidden(each) ||
                          !keys.some((target) => this.isAllowed(target, each)),
                  );
        const lane =
            lanes === 0 || from.lane === undefined
                ? from.lane
                : nextShown(
                      this.lanes.items().map((each) => each.key),
                      from.lane,
                      lanes,
                      (each) => this.isLaneCollapsed(each),
                  );

        // place the cards at the card's row, staying put at the board's edges
        if (column === undefined || (from.lane !== undefined && lane === undefined)) {
            return;
        }
        this.place(keys, { column, lane }, this.keysIn(from).indexOf(key));
    }

    /** Move a card and its selection past the next card of its cell, or into the lane beside it. */
    rank(key: string, step: 1 | -1): void {
        // read the cards of the cell ahead of the moving ones
        const keys = this.targetsOf(key);
        const moving = new Set(keys);
        const { cell } = this.#cardOf(key);
        const order = this.keysIn(cell);
        const first = order.findIndex((each) => moving.has(each));
        const last = order.findLastIndex((each) => moving.has(each));
        const beside = step === 1 ? order[last + 1] : order[first - 1];

        // step past the card beside, where a person orders them
        if (beside !== undefined && this.properties.order !== "sorted") {
            const others = order.filter((each) => !moving.has(each));
            this.place(keys, cell, others.indexOf(beside) + (step === 1 ? 1 : 0));
            this.refocus(() => key);
        }
        // else step into the lane beside
        else {
            this.step(key, keys, 0, step);
        }
    }

    /** Move cards into a cell before a row, at its end without one, those it lets in. */
    place(keys: readonly string[], cell: BoardCell, row?: number): void {
        // place the cards among the cell's other cards
        const moving = new Set(keys);
        const others = this.keysIn(cell).filter((key) => !moving.has(key));
        const at = row === undefined ? others.length : Math.min(row, others.length);
        this.#emit(keys, cell, others[at - 1], others[at]);
    }

    /** Hand on a drop: a column's move, cards' moves with the selection, or another view's item. */
    drop(move: SortableMove): void {
        // hand a column's move on as it is
        const cell = this.cellOfId(move.container);
        if (move.container === this.columnsId()) {
            this.properties.onColumnMove?.({
                id: move.id,
                previous: move.previous,
                next: move.next,
            });
        }
        // refuse a drop into a container of no cell, which the board's containers rule out
        else if (cell === undefined) {
            throw new TypeError(`board drop into an unknown cell '${move.container}'`);
        }
        // hand another view's item on with the cell and its neighbours
        else if (move.type !== this.cardType) {
            this.properties.onReceive?.({
                id: move.id,
                type: move.type,
                ...cell,
                previous: move.previous,
                next: move.next,
                items: move.items,
            });
        }
        // re-file sorted cards only when one changes cell, the owner placing them by its order
        else if (
            this.properties.order === "sorted" &&
            this.targetsOf(move.id).every((key) => this.#cardOf(key).cellId === move.container)
        ) {
            return;
        }
        // move the card with the selection it is in
        else {
            const keys = this.targetsOf(move.id);
            const moving = new Set(keys);
            const order = this.keysIn(cell);
            const others = order.filter((key) => !moving.has(key));
            const next = nextOutside(move.next, moving, order);
            const previous = next === undefined ? others.at(-1) : others[others.indexOf(next) - 1];
            this.#emit(keys, cell, previous, next);
        }
    }

    /** Write a new card into a cell. */
    create(cell: BoardCell, title: string, position: BoardPosition): void {
        this.properties.onCreate?.({ ...cell, title, position });
    }

    /** Read the shown card nearest removed cards: after them, before them, else the first. */
    #survivor(targets: readonly string[]): string | undefined {
        // look in the first card's cell, after it and then before it
        const [first] = targets;
        const removing = new Set(targets);
        const order = first === undefined ? [] : this.keysIn(this.#cardOf(first).cell);
        const index = first === undefined ? 0 : order.indexOf(first);
        const after = order.slice(index + 1).find((key) => !removing.has(key));
        const before = order.slice(0, index).findLast((key) => !removing.has(key));

        // fall back to the first shown card the removal leaves
        return after ?? before ?? this.collection.keys().find((key) => !removing.has(key));
    }

    /** Report whether a composer has an id. */
    #hasComposer(id: string): boolean {
        return this.#composers.item(id) !== undefined;
    }

    /** Read the composer the c key opens in a cell: its end's, else its start's. */
    #composerIn(cell: BoardCell): string | undefined {
        return [this.composerId(cell, "end"), this.composerId(cell, "start")].find((id) =>
            this.#hasComposer(id),
        );
    }

    /** Report the cards' move into a cell between two cards, those the cell lets in, in order. */
    #emit(
        keys: readonly string[],
        cell: BoardCell,
        previous: string | undefined,
        next: string | undefined,
    ): void {
        // refuse keys the board does not show, and leave out cards the column refuses
        const moving = new Set(keys);
        for (const key of keys) {
            if (!this.isShown(key)) {
                throw new TypeError(`board card '${key}' is not on the board`);
            }
        }
        const ordered = this.shownCells()
            .flatMap((each) => this.keysIn(each))
            .filter((key) => moving.has(key) && this.isAllowed(key, cell.column));

        // move the cards together, one after another
        if (ordered.length > 0) {
            this.properties.onItemMove?.({ ids: ordered, ...cell, previous, next });
        }
    }

    /** Move the focus to a card, scrolling a virtual list's card into view to mount it. */
    focusCard(key: string): void {
        this.focus.enter(key);
        this.focus.reveal(key);
        this.#cardOf(key).element()?.focus();
    }

    /** Focus the card a target reads once the owner's change has rendered, where it stands. */
    refocus(target: () => string | undefined): void {
        queueMicrotask(() => {
            // render the owner's change, then focus the card the target reads now
            flush();
            const key = target();
            if (key !== undefined && this.collection.has(key)) {
                this.focusCard(key);
            }
        });
    }

    /** Focus a composer's opening card once it closes, else the card nearest it as it opened. */
    refocusOpener(key: string, nearest: string | undefined): void {
        this.refocus(() => {
            // focus the opener where it still stands
            if (this.collection.has(key)) {
                return key;
            }
            // focus the nearest card where it still stands
            else if (nearest !== undefined && this.collection.has(nearest)) {
                return nearest;
            }
            // else focus the first card on the board
            else {
                return this.collection.keys()[0];
            }
        });
    }

    /** Bring a virtual list's card into view, which mounts it to take the focus. */
    #reveal(key: string): void {
        for (const each of this.#windows.items()) {
            if (each.window.positions().has(key)) {
                each.window.reveal(key);
            }
        }
    }

    /** Read a card by its key, refusing a key of none. */
    #cardOf(key: string): BoardCard {
        const card = this.collection.item(key);
        if (card === undefined) {
            throw new TypeError(`board card '${key}' is not on the board`);
        }

        return card;
    }
}

/** The keys that move the focus on a board: along a cell, across columns, and across lanes. */
class BoardDelegate implements KeyboardDelegate<string> {
    /** The board, whose shown cells the keys follow. */
    readonly #board: BoardState;
    /** The shown cards' keys by lane and column, read once per change to the cards. */
    readonly #grid: Accessor<readonly (readonly (readonly string[])[])[]>;

    /** Follow a board's shown cells. */
    constructor(board: BoardState) {
        // lay the shown cells out lane by lane, column by column
        this.#board = board;
        this.#grid = createMemo(() => {
            // read the shown lanes, one row without lanes, and the shown columns
            const lanes = board.lanes.items().map((lane) => lane.key);
            const rows: (string | undefined)[] =
                lanes.length === 0
                    ? [undefined]
                    : lanes.filter((lane) => !board.isLaneCollapsed(lane));
            const columns = board.columns
                .items()
                .map((column) => column.key)
                .filter((column) => !board.isHidden(column));

            return rows.map((lane) => columns.map((column) => board.keysIn({ column, lane })));
        });
    }

    /** Read the key a key press moves the focus to. */
    target(event: KeyboardEvent, from: string, direction: Direction): string | undefined {
        // find the cell and row the move starts from
        const grid = this.#grid();
        const place = placeIn(grid, from);
        if (place === undefined) {
            return undefined;
        }
        const { lane, column, row } = place;
        const keys = present(grid[lane]?.[column], "the focused card's cell");
        const forward = direction === "rtl" ? "ArrowLeft" : "ArrowRight";
        const backward = direction === "rtl" ? "ArrowRight" : "ArrowLeft";

        // step along the cell, past its ends into the same column of the lanes around it
        if (event.key === "ArrowDown") {
            return keys[row + 1] ?? nearestLane(grid, lane, column, 1)?.[0];
        }
        // step up the cell, past its start into the lane above
        else if (event.key === "ArrowUp") {
            return keys[row - 1] ?? nearestLane(grid, lane, column, -1)?.at(-1);
        }
        // jump to the cell's start
        else if (event.key === "Home") {
            return keys[0];
        }
        // jump to the cell's end
        else if (event.key === "End") {
            return keys.at(-1);
        }
        // step across to the nearest column with cards in the lane, at the same row or its last
        else if (event.key === forward || event.key === backward) {
            const cells = grid[lane] ?? [];
            const step = event.key === forward ? 1 : -1;
            let index = column + step;
            while (index >= 0 && index < cells.length && (cells[index]?.length ?? 0) === 0) {
                index += step;
            }
            const neighbour = cells[index];

            return neighbour?.[Math.min(row, neighbour.length - 1)];
        }
        // leave other keys alone
        else {
            return undefined;
        }
    }

    /** Read the first shown card. */
    first(): string | undefined {
        return this.#grid().flat(2)[0];
    }

    /** Report whether a card shows and takes the focus. */
    has(key: string): boolean {
        return this.#board.isShown(key);
    }
}

/** The nearest board, null outside one. */
const BoardContext = createContext<BoardState | null>(null);

/** The nearest column, which its header and cards read. */
const BoardColumnContext = createContext<BoardColumnTrack | null>(null);

/** The nearest lane, which its header and cells read. */
const BoardLaneContext = createContext<BoardTrack | null>(null);

/** The nearest cell, which its cards read. */
const BoardCellContext = createContext<BoardCell | null>(null);

/** Render a board of columns of cards, in lanes where it has them. */
export function Board(properties: BoardProperties): JSX.Element {
    // move one focus across the cards and run the board's keys, after the keys a drag takes
    const locale = useLocale();
    const board = new BoardState(properties, locale, useActions());
    const handlers = board.handleActions(() => locale().direction);

    // refuse a second hidden list once one replacing another has settled
    createEffect(
        () => board.hiddenListCount(),
        (count) => {
            if (count > 1) {
                throw new TypeError("a board has one BoardHiddenList, and this board has two");
            }
        },
    );

    // refuse columns that hide with no list to hide into, as menus mount and columns hide
    createEffect(
        () => board.isMissingHiddenList(),
        (isMissing) => {
            if (isMissing) {
                throw new TypeError(
                    "board columns hide into a BoardHiddenList, and the board has none",
                );
            }
        },
    );
    const keys = {
        onKeyDown: (event: KeyboardEvent) => board.keyDown(event, locale().direction),
        onFocusOut: (event: FocusEvent & { readonly currentTarget: Element }) =>
            board.focus.focusOut(event),
        onFocusIn: (event: FocusEvent) => {
            // follow the focus off the cards onto another control inside the board
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[data-slot=board-item]") === null) {
                board.focus.leave();
            }
        },
    };
    const rest = omit(
        properties,
        "scroll",
        "onItemMove",
        "onColumnMove",
        "onAction",
        "onItemRemove",
        "reference",
        "onCreate",
        "dropTypes",
        "onReceive",
        "order",
        "isAllowed",
        "selection",
        "hiddenColumns",
        "defaultHiddenColumns",
        "onHiddenColumnsChange",
        "collapsedLanes",
        "defaultCollapsedLanes",
        "onCollapsedLanesChange",
        "label",
        "children",
        "xstyle",
    );

    return (
        <BoardContext value={board}>
            <Sortable
                ref={[(element: HTMLElement) => board.setRoot(element), ...handlers]}
                data-slot="board"
                onMove={(move) => board.drop(move)}
                {...mergeProperties(keys, rest)}
                xstyle={[styles.board, properties.xstyle]}
            >
                {properties.children}
            </Sortable>
        </BoardContext>
    );
}

/** Render the note a board shows while its cards load, as a loading boundary's fallback. */
export function BoardLoading(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "board-loading", properties, styles.note, { role: "status" });
}

/** Render the row of a board's columns, which move along it by their handles. */
export function BoardColumnList(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const board = useBoard();
    const rest = omit(properties, "id", "xstyle");

    return (
        <SortableContainer
            id={board.columnsId()}
            data-slot="board-column-list"
            orientation="horizontal"
            accepts={[board.columnType]}
            {...(board.properties.label === undefined ? {} : { label: board.properties.label })}
            {...rest}
            xstyle={[styles.columns, board.lanes.size() === 0 && styles.fill, properties.xstyle]}
        />
    );
}

/** Write how many cards a column or a lane has, nothing for one not counted. */
function counted(board: BoardState, within: BoardTotal, locale: Localization): string | undefined {
    const count = board.count(within);

    return count === undefined ? undefined : locale.number(count);
}

/** Render the list of hidden columns, each a place cards drop. */
export function BoardHiddenList(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // list the hidden columns in the board's order, the list a place columns hide into
    const board = useBoard();
    board.addHiddenList();
    const rest = omit(properties, "children");
    const locale = useLocale();
    const { manager } = useSortable();
    const hidden = () => board.columns.items().filter((column) => board.isHidden(column.key));

    // mark the row a drag aims at
    const isAimed = (column: string) => {
        const target = manager.operation()?.target;
        const cell = target === undefined ? undefined : board.cellOfId(target.droppable);

        return cell?.column === column;
    };

    return (
        <Show when={hidden().length > 0}>
            {renderElement("div", "board-hidden-list", rest, [text.sm, styles.hiddenList], {
                role: "group" as const,
                get "aria-label"() {
                    return locale().render(t.context("title")`Hidden columns`);
                },
                get children() {
                    return (
                        <>
                            <span {...style.attrs(styles.hiddenTitle)}>
                                {locale().render(t.context("option")`Hidden`)}
                            </span>
                            <For each={hidden()}>
                                {(column) => {
                                    // add the row as the place drags aim at for its column, once it mounts
                                    const [row, setRow] = createSignal<HTMLElement | undefined>(
                                        undefined,
                                        {
                                            ownedWrite: true,
                                        },
                                    );
                                    board.addHiddenRow(column.key, row);

                                    return (
                                        <div
                                            data-slot="board-hidden-column"
                                            ref={setRow}
                                            data-column={column.key}
                                            data-over={isAimed(column.key) ? "" : undefined}
                                            {...style.attrs(
                                                styles.hiddenRow,
                                                isAimed(column.key) && styles.hiddenRowAimed,
                                            )}
                                        >
                                            <span {...style.attrs(styles.hiddenLabel)}>
                                                {column.label()}
                                            </span>
                                            <span {...style.attrs(styles.count)}>
                                                {counted(board, { column: column.key }, locale())}
                                            </span>
                                            <button
                                                type="button"
                                                data-slot="board-column-show"
                                                aria-label={locale().render(
                                                    t`Show ${column.label()}`,
                                                )}
                                                onClick={() => board.toggleHidden(column.key)}
                                                {...style.attrs(
                                                    state.hover,
                                                    styles.toggle,
                                                    styles.end,
                                                )}
                                            >
                                                <Icon icon="eye" />
                                            </button>
                                        </div>
                                    );
                                }}
                            </For>
                        </>
                    );
                },
            })}
        </Show>
    );
}

/** Render a column of the nearest board: its header, and its cards on a board without lanes. */
export function BoardColumn(properties: BoardColumnProperties): JSX.Element {
    // add the column to the board's order of columns
    const board = useBoard();
    const rest = omit(properties, "id", "label", "limit", "xstyle", "children");
    let element: HTMLElement | undefined;
    const column: BoardColumnTrack = {
        key: untrack(() => properties.id),
        label: () => properties.label,
        limit: () => properties.limit,
        element: () => element,
    };
    board.addColumn(column);
    const id = column.key;

    // hide the column where a column menu offers it
    const hiding = handle(hideColumn, {
        isEnabled: () => board.hasColumnMenu(),
        run: () => board.toggleHidden(id),
    });

    return (
        <BoardColumnContext value={column}>
            <BoardCellContext value={{ column: id, lane: undefined }}>
                <SortableItem
                    id={id}
                    type={board.columnType}
                    disabled={board.properties.onColumnMove === undefined}
                    label={properties.label}
                    data-slot="board-column"
                    data-hidden={board.isHidden(id) ? "" : undefined}
                    data-over={board.isOver(id) ? "" : undefined}
                    {...mergeProperties(
                        {
                            ref: (created: HTMLDivElement) => {
                                element = created;
                                hiding(created);
                            },
                        },
                        rest,
                    )}
                    xstyle={[
                        styles.column,
                        board.lanes.size() > 0 && styles.columnBare,
                        board.isHidden(id) && styles.hidden,
                        board.isOver(id) && styles.over,
                        properties.xstyle,
                    ]}
                >
                    {properties.children}
                </SortableItem>
            </BoardCellContext>
        </BoardColumnContext>
    );
}

/** Render the header of the nearest column: its title and count, then its actions at the end. */
export function BoardColumnHeader(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const rest = properties;

    return renderElement("div", "board-column-header", rest, [text.sm, styles.header]);
}

/** Render the nearest column's count of cards, against its limit where it has one. */
export function BoardColumnCount(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    // write the count, and the limit it should stay within
    const board = useBoard();
    const column = useBoardColumn();
    const locale = useLocale();
    const rest = omit(properties, "children");
    const count = () => {
        const cards = counted(board, { column: column.key }, locale());
        const limit = column.limit();

        return cards === undefined || limit === undefined
            ? cards
            : locale().render(t`${cards} of ${locale().number(limit)}`);
    };

    return renderElement(
        "span",
        "board-column-count",
        rest,
        () => [styles.count, board.isOver(column.key) && styles.countOver],
        {
            get "data-over"() {
                return board.isOver(column.key) ? "" : undefined;
            },
            get "aria-label"() {
                return board.isOver(column.key)
                    ? locale().render(t`${count()}, over the limit`)
                    : undefined;
            },
            get children() {
                return count();
            },
        },
    );
}

/** The properties of a column's menu. */
export interface BoardColumnMenuProperties {
    /** The owner's items after Hide. */
    readonly children?: JSX.Element;
}

/** Render the nearest column's menu behind a button that shows on hover: Hide, and the owner's. */
export function BoardColumnMenu(properties: BoardColumnMenuProperties): JSX.Element {
    // hide the column from its menu, which the owner adds its own items to
    const board = useBoard();
    const column = useBoardColumn();
    const locale = useLocale();
    board.addColumnMenu();

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <button
                        type="button"
                        {...attributes}
                        {...style.attrs(state.hover, styles.toggle, styles.action, styles.end)}
                    />
                )}
                aria-label={locale().render(t`${column.label()} options`)}
                data-slot="board-column-menu"
            >
                <Icon icon="ellipsis" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <MenuAction action={hideColumn} />
                {properties.children}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Render the button that opens a new card at the top of the nearest column, shown on hover. */
export function BoardColumnAdd(
    properties: SortableElementProperties<JSX.ButtonHTMLAttributes<HTMLButtonElement>>,
): JSX.Element {
    // open the column's top composer, else its end one, where the column has one
    const board = useBoard();
    const column = useBoardColumn();
    const locale = useLocale();
    const rest = omit(properties, "children");
    const composer = () => board.newComposerIn(column.key);
    let element: HTMLButtonElement | undefined;

    return (
        <Show when={composer()}>
            {(id) =>
                renderElement(
                    "button",
                    "board-column-add",
                    rest,
                    () => [state.hover, styles.toggle, styles.action],
                    mergeProperties(
                        {
                            type: "button" as const,
                            get "aria-label"() {
                                return locale().render(t`New card in ${column.label()}`);
                            },
                            get children() {
                                return contentOr(properties, () => <Icon icon="plus" />);
                            },
                        },
                        {
                            ref: (created: HTMLButtonElement) => (element = created),
                            onClick: () =>
                                board.setComposing({
                                    composer: id(),
                                    opener: {
                                        kind: "button",
                                        button: () => present(element, "the new card button"),
                                    },
                                }),
                        },
                    ),
                )
            }
        </Show>
    );
}

/** Render the grip that moves the nearest column along the row, in its header's start padding. */
export function BoardColumnHandle(properties: SortableHandleProperties): JSX.Element {
    return (
        <SortableHandle
            data-slot="board-column-handle"
            {...properties}
            xstyle={[styles.grip, transition.reveal, properties.xstyle]}
        />
    );
}

/** Render a lane of the nearest board: its header, then a cell per column. */
export function BoardLane(properties: BoardLaneProperties): JSX.Element {
    // add the lane to the board's order of lanes
    const board = useBoard();
    const rest = omit(properties, "id", "label");
    let element: HTMLElement | undefined;
    const lane: BoardTrack = {
        key: untrack(() => properties.id),
        label: () => properties.label,
        element: () => element,
    };
    board.addLane(lane);

    return (
        <BoardLaneContext value={lane}>
            {renderElement(
                "div",
                "board-lane",
                rest,
                styles.lane,
                mergeProperties(
                    {
                        role: "group" as const,
                        get "aria-label"() {
                            return properties.label;
                        },
                        get "data-collapsed"() {
                            return board.isLaneCollapsed(lane.key) ? "" : undefined;
                        },
                    },
                    { ref: (created: HTMLDivElement) => (element = created) },
                ),
            )}
        </BoardLaneContext>
    );
}

/** Render the header of the nearest lane, which stays at the board's start as it scrolls. */
export function BoardLaneHeader(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const rest = properties;

    return renderElement("div", "board-lane-header", rest, [text.sm, styles.laneHeader]);
}

/** Render the nearest lane's count of cards across its columns. */
export function BoardLaneCount(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    // count the cards in each of the lane's cells
    const board = useBoard();
    const lane = useBoardLane();
    const locale = useLocale();
    const rest = omit(properties, "children");

    return renderElement("span", "board-lane-count", rest, styles.count, {
        get children() {
            return counted(board, { lane: lane.key }, locale());
        },
    });
}

/** Render the button that collapses the nearest lane to its header, or expands it. */
export function BoardLaneCollapse(
    properties: SortableElementProperties<JSX.ButtonHTMLAttributes<HTMLButtonElement>>,
): JSX.Element {
    // toggle the nearest lane, labelled by its name
    const board = useBoard();
    const lane = useBoardLane();
    const locale = useLocale();
    const rest = omit(properties, "children");
    const isCollapsed = () => board.isLaneCollapsed(lane.key);
    const label = () => (isCollapsed() ? t`Expand ${lane.label()}` : t`Collapse ${lane.label()}`);

    return renderElement(
        "button",
        "board-lane-collapse",
        rest,
        () => [state.hover, styles.toggle],
        mergeProperties(
            {
                type: "button" as const,
                get "aria-expanded"() {
                    return isCollapsed() ? "false" : "true";
                },
                get "aria-label"() {
                    return locale().render(label());
                },
                get children() {
                    return contentOr(properties, () => (
                        <Icon icon={isCollapsed() ? "chevron-right" : "chevron-down"} />
                    ));
                },
            },
            { onClick: () => board.toggleLane(lane.key) },
        ),
    );
}

/** Render the row of the nearest lane's cells, hidden while the lane is collapsed. */
export function BoardLaneRow(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // hide the cells while the nearest lane is collapsed
    const board = useBoard();
    const lane = useBoardLane();
    const rest = properties;

    return renderElement("div", "board-lane-row", rest, () => [
        styles.laneCells,
        board.isLaneCollapsed(lane.key) && styles.hidden,
    ]);
}

/** Render a lane's cell under a column, around its cards and composer. */
export function BoardLaneCell(properties: BoardLaneCellProperties): JSX.Element {
    // read the cell under the column in the nearest lane, gone while the column is hidden
    const board = useBoard();
    const lane = useBoardLane();
    const cell: BoardCell = { column: untrack(() => properties.column), lane: lane.key };
    const rest = omit(properties, "column");

    return (
        <BoardCellContext value={cell}>
            {renderElement(
                "div",
                "board-lane-cell",
                rest,
                () => [styles.cell, board.isHidden(cell.column) && styles.hidden],
                {
                    get "data-hidden"() {
                        return board.isHidden(cell.column) ? "" : undefined;
                    },
                },
            )}
        </BoardCellContext>
    );
}

/** Render the cards of a cell, which take cards from every cell of the board. */
export function BoardColumnContent<Item>(
    properties: BoardColumnContentProperties<Item>,
): JSX.Element {
    // read the nearest cell, its column's or its lane's
    const board = useBoard();
    const cell = useBoardCell();

    // take a virtual list's window inside, with its cards' text from the owner
    const host: VirtualHost = {
        add: (window) => {
            const textOf = untrack(() => properties.textOf);
            if (textOf === undefined) {
                const column = cell.column;
                throw new TypeError(
                    cell.lane === undefined
                        ? `board column '${column}' is invalid: its virtual list needs textOf`
                        : `board column '${column}' in lane '${cell.lane}' is invalid: its virtual list needs textOf`,
                );
            }
            board.addWindow(cell, window, textOf);
        },
        persisted: () => board.persistedIn(cell),
    };

    // take cards the board allows into the column, and the types of other views it receives
    const isLaneCollapsed = () => cell.lane !== undefined && board.isLaneCollapsed(cell.lane);
    const accepts = () =>
        isLaneCollapsed()
            ? []
            : [
                  board.cardType,
                  ...(board.properties.onReceive === undefined
                      ? []
                      : (board.properties.dropTypes ?? [])),
              ];
    const isHidden = () => board.isHidden(cell.column);
    const rest = omit(
        properties,
        "id",
        "each",
        "itemKey",
        "estimateSize",
        "textOf",
        "xstyle",
        "children",
    );

    return (
        <VirtualHostContext value={host}>
            <SortableContainer
                id={board.cellId(cell)}
                label={board.labelOf(cell)}
                accepts={accepts()}
                group={board.laneGroup(cell.lane)}
                isEndOnly={isHidden()}
                allows={(item) => board.accepts(cell, item)}
                target={(element) => board.targetOf(cell, element)}
                data-slot="board-column-content"
                data-hidden={isHidden() ? "" : undefined}
                {...rest}
                xstyle={[styles.content, properties.xstyle]}
            >
                {/* The cards, gone in a hidden column, whose row in the hidden list takes drops */}
                <div
                    role="listbox"
                    aria-label={board.labelOf(cell)}
                    aria-multiselectable="true"
                    data-slot="board-cards"
                    {...style.attrs(isHidden() ? styles.hidden : styles.cards)}
                >
                    {hasItems(properties) ? (
                        <BoardCards
                            items={properties}
                            isVirtual={cell.lane === undefined}
                            scroll={board.properties.scroll ?? "self"}
                        />
                    ) : (
                        properties.children
                    )}
                </div>
            </SortableContainer>
        </VirtualHostContext>
    );
}

/** Render the items of a cell as cards: those in view of a column's, every one of a lane's. */
function BoardCards<Item>(properties: {
    /** The items. */
    readonly items: BoardItems<Item>;
    /** Whether only the cards in view are drawn. */
    readonly isVirtual: boolean;
    /** What scrolls the cards in view: their column, or the page around the board. */
    readonly scroll: Scroll;
}): JSX.Element {
    const { isVirtual, items, scroll } = untrack(() => ({ ...properties }));
    const render = (item: Item): JSX.Element => items.children(item);

    return isVirtual ? (
        <VirtualList gap={space[2]} scroll={scroll} xstyle={styles.virtual}>
            <VirtualListItems
                each={items.each}
                estimateSize={(index) => items.estimateSize?.(index) ?? CARD_HEIGHT}
                itemKey={(item) => items.itemKey(item)}
            >
                {render}
            </VirtualListItems>
        </VirtualList>
    ) : (
        <For each={items.each} keyed={(item) => items.itemKey(item)}>
            {/* Card, drawn again for a changed item as in the virtual list */}
            {(item) => (
                <Show when={item()} keyed>
                    {render}
                </Show>
            )}
        </For>
    );
}

/** Report whether a cell renders items, or the cards themselves. */
function hasItems<Item>(
    properties: BoardColumnContentProperties<Item>,
): properties is BoardItems<Item> & BoardColumnContentProperties<Item> {
    return properties.each !== undefined;
}

/** Render a cell's composer: a button that opens a field for a new card, beside the cards. */
export function BoardComposer(properties: BoardComposerProperties): JSX.Element {
    // open the composer by the button or c, one composer at a time
    const board = useBoard();
    const locale = useLocale();
    const cell = useBoardCell();
    const position = untrack(() => properties.position ?? "end");
    const id = board.composerId(cell, position);
    if (untrack(() => board.properties.onCreate) === undefined) {
        throw new TypeError("a board composer needs the board's onCreate");
    }
    board.addComposer(cell, position);
    const isOpen = () => board.composing()?.composer === id;
    const rest = omit(properties, "position", "children");
    let button: HTMLButtonElement | undefined;

    // write a card on Enter, a blank field writing none, and stay open for the next
    const submit = (field: HTMLTextAreaElement) => {
        const title = field.value.trim();
        if (title !== "") {
            board.create(cell, title, position);
        }
        field.value = "";
    };

    // write a card on Enter, and close on Escape
    const onKeyDown = (event: KeyboardEvent & { readonly currentTarget: HTMLTextAreaElement }) => {
        // write the card, Enter during an input method's composition left to the method
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            submit(event.currentTarget);
        }
        // close the composer, and give the focus back to what opened it
        else if (event.key === "Escape") {
            event.preventDefault();
            const { opener } = present(board.composing(), `the open composer '${id}'`);
            board.setComposing(undefined);

            // focus the card that opened it, else the nearest card left
            if (opener.kind === "card") {
                board.refocusOpener(opener.key, opener.nearest);
            }
            // else focus the button once the close renders
            else {
                queueMicrotask(() => {
                    flush();
                    opener.button().focus();
                });
            }
        }
    };

    return (
        <Show
            when={!board.isHidden(cell.column) && isOpen()}
            fallback={
                <Show when={!board.isHidden(cell.column) && position === "end"}>
                    {renderElement(
                        "button",
                        "board-composer-open",
                        rest,
                        () => [text.sm, state.hover, styles.add],
                        mergeProperties(
                            {
                                type: "button" as const,
                                get children() {
                                    return contentOr(properties, () => (
                                        <>
                                            <Icon icon="plus" />
                                            {locale().render(t.context("action")`New`)}
                                        </>
                                    ));
                                },
                            },
                            {
                                ref: (created: HTMLButtonElement) => (button = created),
                                onClick: () => {
                                    board.setComposing({
                                        composer: id,
                                        opener: {
                                            kind: "button",
                                            button: () => present(button, "the new card button"),
                                        },
                                    });
                                },
                            },
                        ),
                    )}
                </Show>
            }
        >
            <textarea
                data-slot="board-composer"
                aria-label={locale().render(t`New card in ${board.labelOf(cell)}`)}
                placeholder={locale().render(t.context("label")`Title`)}
                rows={1}
                ref={(created: HTMLTextAreaElement) => queueMicrotask(() => created.focus())}
                onKeyDown={onKeyDown}
                onBlur={() => (isOpen() ? board.setComposing(undefined) : undefined)}
                {...style.attrs(text.sm, [state.typed, surface.card, styles.composer])}
            />
        </Show>
    );
}

/** Render a card of the nearest cell: opened, selected, focused, lifted and given a menu. */
export function BoardItem(properties: BoardItemProperties): JSX.Element {
    // add the card to the board's focus and selection
    const board = useBoard();
    const cell = useBoardCell();
    const key = untrack(() => properties.id);
    const rest = omit(properties, "activator", "disabled", "xstyle");
    let element: HTMLElement | undefined;
    board.addCard({
        key,
        cell,
        cellId: board.cellId(cell),
        text: () => {
            // read the label
            if (properties.label !== undefined) {
                return properties.label;
            }
            // refuse a card without a label before it renders its text
            else if (element === undefined) {
                throw new TypeError(`board card '${key}' is invalid: has not rendered`);
            }
            // else read the rendered card's text
            else {
                return element.textContent.trim();
            }
        },
        element: () => element,
    });

    // open or select the card on a press, and run its keys while it has the focus
    const press = new Press({
        onPress: (event) => board.press(key, event),
        keys: ["Enter"],
        shouldCancelOnMove: true,
    });
    const isSelected = (): boolean => board.selection.isSelected(key);
    const draggable = useObjectDraggable();
    const card = {
        role: "option" as const,
        get tabindex() {
            return board.focus.isActive(key) ? 0 : -1;
        },
        get "aria-selected"() {
            return isSelected() ? "true" : "false";
        },
        get "aria-posinset"() {
            const place = board.placeOf(key);

            return place === undefined ? undefined : place.index + 1;
        },
        get "aria-setsize"() {
            return board.placeOf(key)?.size;
        },
        get "data-selected"() {
            return isSelected() ? "" : undefined;
        },
        get draggable() {
            return board.properties.reference === undefined ? undefined : draggable.draggable;
        },
        onFocus: () => board.focus.enter(key),
        ref: (created: HTMLDivElement) => (element = created),
    };

    return (
        <SortableItem
            type={board.cardType}
            disabled={properties.disabled === true || board.properties.onItemMove === undefined}
            activator={properties.activator ?? "item"}
            data-slot="board-item"
            data-item={key}
            {...mergeProperties(mergeProperties(card, press.attributes()), rest)}
            xstyle={[
                text.sm,
                state.focusInset,
                [surface.card, state.hoverFill, styles.item],
                (properties.activator ?? "item") === "item" && styles.lifting,
                isSelected() && state.selected,
                isSelected() && styles.selected,
                properties.xstyle,
            ]}
        />
    );
}

/** Render the title of a card, the words it is known by. */
export function BoardItemTitle(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return renderElement("span", "board-item-title", properties, styles.itemTitle);
}

/** Render the values under a card's title, aligned with its edges. */
export function BoardItemValues(
    properties: SortableElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement(
        "div",
        "board-item-values",
        mergeProperties({ "data-edge": "both" as const }, properties),
        [text.sm, styles.itemValues],
    );
}

/** Render the button that lifts the nearest card, for cards with controls inside them. */
export function BoardItemHandle(properties: SortableHandleProperties): JSX.Element {
    return <SortableHandle data-slot="board-item-handle" {...properties} />;
}

/** Read the nearest board, refusing a part outside one. */
export function useBoard(): BoardState {
    const board = useContext(BoardContext);
    if (board === null) {
        throw new TypeError("a board part needs a board around it");
    }

    return board;
}

/** Read the nearest column, refusing a part outside one. */
export function useBoardColumn(): BoardColumnTrack {
    const column = useContext(BoardColumnContext);
    if (column === null) {
        throw new TypeError("a board part needs a board column around it");
    }

    return column;
}

/** Read the nearest lane, refusing a part outside one. */
export function useBoardLane(): BoardTrack {
    const lane = useContext(BoardLaneContext);
    if (lane === null) {
        throw new TypeError("a board part needs a board lane around it");
    }

    return lane;
}

/** Read the nearest cell, refusing a part outside one. */
export function useBoardCell(): BoardCell {
    const cell = useContext(BoardCellContext);
    if (cell === null) {
        throw new TypeError("a board part needs a column or a lane's cell around it");
    }

    return cell;
}

/** Read the next key along a track past skipped ones, none past the track's end. */
function nextShown(
    keys: readonly string[],
    from: string,
    step: number,
    isSkipped: (key: string) => boolean,
): string | undefined {
    // walk past skipped keys in the direction of the step
    let index = keys.indexOf(from) + step;
    let key = keys[index];
    while (key !== undefined && isSkipped(key)) {
        index += step;
        key = keys[index];
    }

    return key;
}

/** Read the first card a move lands before that stays, none at the cell's end. */
function nextOutside(
    next: string | undefined,
    moving: ReadonlySet<string>,
    order: readonly string[],
): string | undefined {
    // walk past moving cards to the next card that stays
    if (next === undefined || !moving.has(next)) {
        return next;
    }

    return order.slice(order.indexOf(next) + 1).find((key) => !moving.has(key));
}

/** Find a key's lane, column and row in a grid of cells. */
function placeIn(
    grid: readonly (readonly (readonly string[])[])[],
    key: string,
): { readonly lane: number; readonly column: number; readonly row: number } | undefined {
    for (const [lane, columns] of grid.entries()) {
        for (const [column, keys] of columns.entries()) {
            const row = keys.indexOf(key);
            if (row >= 0) {
                return { lane, column, row };
            }
        }
    }

    return undefined;
}

/** Read the nearest lane's keys in a column with cards, a step up or down. */
function nearestLane(
    grid: readonly (readonly (readonly string[])[])[],
    lane: number,
    column: number,
    step: number,
): readonly string[] | undefined {
    // walk the lanes until one has cards in the column
    for (let index = lane + step; index >= 0 && index < grid.length; index += step) {
        const keys = grid[index]?.[column] ?? [];
        if (keys.length > 0) {
            return keys;
        }
    }

    return undefined;
}
