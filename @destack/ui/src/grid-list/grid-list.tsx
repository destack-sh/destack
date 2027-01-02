import { state } from "@destack/theme/state";
import type { Direction } from "@destack/locale";
import type { Action, ActionInputs } from "@destack/object";
import { nth, present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { color, radius, shadow, size, space, stroke, swatch } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    type ActionRegistry,
    createComponent,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    flush,
    For,
    handle,
    isTextField,
    type JSX,
    merge,
    omit,
    onSettled,
    untrack,
    Show,
    useActions,
    useContext,
    useLocale,
} from "@destack/view";
import { useAnchorReveal } from "../scroll-area/anchor.ts";
import { followOffset, type Scroll, ScrollerContext } from "../scroll-area/scroller.ts";
import { cellMarker } from "./marker.stylex.ts";
import { createElementSize } from "@destack/view/primitives/resize-observer";
import { Hover, type InteractionEvent, Press } from "../interaction/index.ts";
import { placeItems } from "../action/place.ts";
import { createScrollLine, scrollLine } from "../position/index.ts";
import { indentAt } from "../disclosure/index.ts";
import { Loader } from "../loader/index.ts";
import {
    clearSelection,
    indentItems,
    moveItems,
    nextItem,
    openItem,
    outdentItems,
    previousItem,
    selectAll,
    toggleSelection,
} from "../action/action.ts";
import type { AutocompleteState } from "../autocomplete/index.ts";
import {
    Collection,
    CollectionBuilder,
    type CollectionOptions,
    type CollectionSection,
} from "../collection/index.ts";
import { Focus, GridDelegate, type GridLine, type GridRow } from "../focus/index.ts";
import type { RowLayout } from "../gallery/layout.ts";
import { Selection, type SelectionProperties } from "../selection/index.ts";
import {
    dropStyle,
    Sortable,
    SortableContainer,
    SortableItem,
    type SortableMove,
    useSortable,
} from "../sortable/index.ts";
import { type VirtualHost, VirtualHostContext } from "../virtual-list/index.ts";
import { type VirtualRange, Virtualizer } from "../virtualizer/index.ts";
import { DragAnnouncer, Draggable, useDragManager } from "../drag/index.ts";
import { TreeDroppable, type TreeMove, TreeProjection, type TreeRow } from "../tree/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
} from "../render/index.ts";
import { surfaces } from "@destack/theme/surface.stylex";

/** The height a row is estimated at before it is measured, in pixels. */
const ROW_HEIGHT = 36;

/** The rows a grid list renders before its viewport is measured. */
const UNMEASURED_ROWS = 24;

/** The grid list of the nearest grid list as its parts read it, null outside one. */
const GridListContext = createContext<Pick<
    GridListState<never>,
    "focus" | "observe" | "sections" | "enterSection" | "isEmpty" | "isFitted" | "isFocusedOnHover"
> | null>(null);

/** The overlays that keep the focus while they are open. */
const OVERLAY = ":popover-open, dialog[open]";

/** The styles of a grid list's parts. */
const styles = style.create({
    viewport: {
        position: "relative",
        height: `calc(8 * ${size[2]})`,
        overflowY: "auto",
        overscrollBehavior: "contain",
    },
    // grow with the rows, which the page around them scrolls
    flow: {
        position: "relative",
    },
    list: {
        position: "relative",
        outlineStyle: "none",
        // leave the reader's place to the virtualizer
        overflowAnchor: "none",
    },
    // draw the line a dragged row of a tree lands on, indented to its depth
    drop: (top: number, inset: string) => ({
        position: "absolute",
        top: `${String(top)}px`,
        insetInlineStart: `calc(${space.rowInset} + ${inset})`,
        insetInlineEnd: 0,
        height: stroke.ring,
        marginBlockStart: `calc(${stroke.ring} / -2)`,
        backgroundColor: swatch.accentMark,
        pointerEvents: "none",
    }),
    row: {
        display: "flex",
        height: size[2],
    },
    // raise the copy of a row a drag lifts
    lifted: {
        borderRadius: radius[2],
        backgroundColor: { default: null, ":is([data-slot=drag-preview] > *)": color.popover },
        boxShadow: { default: null, ":is([data-slot=drag-preview] > *)": shadow.overlay },
    },
    pointed: {
        backgroundColor: color.hover,
    },
    header: {
        display: "flex",
        alignItems: "flex-end",
        height: size[2],
        paddingInline: space[1],
        color: color.mutedForeground,
    },
    cell: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: radius[2],
        backgroundColor: {
            default: null,
            ":is([data-menu-open])": color.hover,
            ":is([data-drop-over])": color.hover,
        },
        cursor: "default",
    },
    square: {
        width: size[2],
        height: size[2],
    },
    fitted: {
        minWidth: 0,
    },
    selected: {
        borderColor: swatch.accentMark,
    },
    note: {
        color: color.mutedForeground,
    },
    // fill the viewport, the loader centring its spinner
    loading: {
        position: "absolute",
        inset: 0,
        display: "grid",
        color: color.mutedForeground,
    },
    sections: {
        display: "flex",
        justifyContent: "space-between",
        paddingBlockStart: space[1],
        borderTopWidth: stroke.border,
        borderTopStyle: "solid",
        borderTopColor: color.border,
    },
    section: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size[1],
        height: size[1],
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[2],
        color: color.mutedForeground,
    },
    // keep a heading over the rows of its section as they scroll under it
    sticky: {
        position: "sticky",
        insetBlockStart: 0,
        zIndex: 1,
    },
    // cover the rows that scroll under a heading that sticks
    covering: {
        backgroundColor: surfaces.ground,
    },
    // end a heading over rows in a line
    stuck: {
        boxShadow: `0 ${stroke.border} 0 ${color.border}`,
    },
    spacer: (height: string) => ({ height }),
    // leave the room of the rows out of view before it, where an element would move among rows
    after: (height: string) => ({ marginBlockStart: height }),
    sized: (columns: string, height: string, gap: number) => ({
        display: "grid",
        gridTemplateColumns: columns,
        gridTemplateRows: height,
        columnGap: `${String(gap)}px`,
        paddingBlockEnd: `${String(gap)}px`,
        height: "auto",
    }),
    fit: (columns: number, gap: number) => ({
        display: "grid",
        gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))`,
        columnGap: `${String(gap)}px`,
        paddingBlockEnd: `${String(gap)}px`,
        height: "auto",
    }),
});

/** The items, layout, focus and window of a grid list. */
export class GridListState<Item> {
    /** The id of the grid element. */
    readonly id: string;
    /** The items by section. */
    readonly collection: Collection<Item>;
    /** The rows of the items and the keys that move through them. */
    readonly delegate: GridDelegate<Item>;
    /** The focused item. */
    readonly focus: Focus<string>;
    /** The selected items, undefined on a grid list that selects nothing. */
    readonly selection: Selection | undefined;
    /** The cells in each row. */
    readonly columns: Accessor<number>;
    /** The room between cells and between rows, in pixels. */
    readonly gap: number;
    /** Whether the cells share a row's width, as on a grid list without a set column count. */
    readonly isFitted: boolean;
    /** The items as a tree's rows, undefined for flat items. */
    readonly projection: TreeProjection | undefined;
    /** The gaps a dragged row of a tree lands in, undefined for flat items or items that stay. */
    readonly droppable: TreeDroppable | undefined;
    /** The drop line of a tree's gap: its top and its inset, undefined outside a drag. */
    readonly line: Accessor<GridListLine | undefined>;
    /** Whether the grid list announces its own drags, outside a provider that announces them. */
    readonly isAnnouncing: boolean;
    /** The direction of the person's language, which mirrors the keys that nest. */
    readonly #direction: Accessor<Direction>;
    /** The distance from the start of the scrolled content to the rows, in pixels. */
    readonly #margin: Accessor<number>;
    /** A tree's rows between the sections' headings, undefined while the items show flat. */
    readonly #tree: Accessor<readonly TreeRow[] | undefined>;
    /** The options the grid list was created with. */
    readonly #options: GridListOptions<Item>;
    /** The element that scrolls the rows, undefined without a viewport. */
    readonly #viewport: Accessor<HTMLElement | undefined>;
    /** Replace the element that scrolls the rows. */
    readonly #setViewport: (viewport: HTMLElement | undefined) => void;
    /** Replace the rows' element in a page that scrolls them, none with a viewport of their own. */
    readonly #setFlow: (flow: HTMLElement | undefined) => void;
    /** Replace the distance from the page's start to the rows, for rows a page scrolls. */
    readonly #setMargin: (margin: number) => void;
    /** Whether a viewport will scroll the rows, so the first render shows a few rows alone. */
    #isObserved = false;
    /** Replace the grid element, which a grid list without a viewport measures. */
    readonly #setElement: (element: HTMLElement | undefined) => void;
    /** The rows in or near the viewport, each measured as it renders. */
    readonly #virtualizer: Virtualizer;
    /** The height a sticking heading takes from the rows, in pixels: measured, else estimated. */
    readonly #pinned: Accessor<number>;
    /** The rows' keys, places and sections, read once per change to the rows. */
    readonly #rows: Accessor<GridListRowIndex>;
    /** The lists a drag moves the rows in, one at most. */
    readonly #hosts = new CollectionBuilder<VirtualHost>();
    /** The grid list's element. */
    #root: HTMLElement | undefined;

    /** Lay the sections of items out in rows of a column count. */
    constructor(options: GridListOptions<Item>) {
        // lay the items out and follow the viewport that scrolls them
        const [viewport, setViewport] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const [flow, setFlow] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const [margin, setMargin] = createSignal(0, { ownedWrite: true });
        this.id = createUniqueId();
        this.collection = new Collection(options);
        this.#options = options;
        this.#viewport = viewport;
        this.#setViewport = setViewport;
        this.#setFlow = setFlow;
        this.#setMargin = setMargin;
        this.#margin = margin;
        this.#setElement = setElement;

        // take the given columns, else fit as many cells of the least width as fit the width
        const measured = createElementSize(() => flow() ?? viewport() ?? element());
        const gap = options.layout?.gap ?? options.gap ?? 0;
        const least = options.minItemWidth;
        this.gap = gap;
        this.isFitted = options.columns === undefined;
        this.columns =
            options.columns ??
            (() =>
                least === undefined
                    ? 1
                    : Math.min(
                          options.maxColumns ?? Number.POSITIVE_INFINITY,
                          Math.max(1, Math.floor(((measured.width ?? 0) + gap) / (least + gap))),
                      ));
        const { layout } = options;
        const width = (): number => measured.width ?? 0;
        this.delegate = new GridDelegate(
            this.collection,
            this.columns,
            layout === undefined ? undefined : (items) => this.#break(items, layout, width()),
            options.hasEmptySections,
        );
        this.#rows = createMemo(() => this.#index());

        // select nothing, one item or several
        this.selection =
            options.selection === undefined ? undefined : new Selection(options.selection);

        // focus the items themselves, or virtually under a search field, bringing each row into view
        this.focus = new Focus<string>({
            delegate: this.delegate,
            mode: options.autocomplete === undefined ? "roving" : "virtual",
            reveal: (key) => this.#reveal(key),
            onReset: () => this.#virtualizer.scrollToOffset(0),
        });
        options.autocomplete?.connect({
            id: this.id,
            focus: this.focus,
            isVertical: false,
            act: (key) => this.act(key),
        });

        // render the rows in view, the focused one, and those a list around asks for
        const rowHeight = options.rowHeight ?? ROW_HEIGHT;
        const persisted = createMemo((previous: readonly number[] | undefined) => {
            // mount the focused item and those a drag holds
            const { places } = this.#rows();
            const focused = this.focus.isFocused() ? this.focus.active() : undefined;
            const keys = [focused, ...(this.#hosts.items()[0]?.persisted() ?? [])];
            const next = keys.flatMap((key) => (key === undefined ? [] : (places.get(key) ?? [])));

            return previous !== undefined && previous.join() === next.join() ? previous : next;
        });

        // change the estimate only when a variable-height layout's kept row changes size
        const fixedHeight = () => rowHeight;
        const estimateSize: Accessor<(index: number) => number> =
            layout === undefined
                ? () => fixedHeight
                : (() => {
                      const sizes = createMemo(
                          (previous: ReadonlyMap<string | number, number> | undefined) => {
                              // measure each row of cells with a size
                              const { keys } = this.#rows();
                              const next = new Map(
                                  this.delegate
                                      .rows()
                                      .flatMap((row, index) =>
                                          row.kind === "cells" && row.size !== undefined
                                              ? [[keys[index] ?? index, row.size.height] as const]
                                              : [],
                                      ),
                              );

                              // keep the earlier sizes while no kept row changes size
                              const isSame =
                                  previous !== undefined &&
                                  [...next].every(
                                      ([key, height]) => (previous.get(key) ?? height) === height,
                                  );

                              return isSame ? previous : next;
                          },
                      );

                      return createMemo(() => {
                          // take the height of a row of cells with a size, else the estimate
                          sizes();

                          return (index: number) => {
                              const row = untrack(() => this.delegate.rows())[index];

                              return row?.kind === "cells" && row.size !== undefined
                                  ? row.size.height + gap
                                  : rowHeight;
                          };
                      });
                  })();
        this.#virtualizer = new Virtualizer({
            count: () => this.delegate.rows().length,
            estimateSize,
            itemKey: () => {
                const { keys } = this.#rows();

                return (index) => keys[index] ?? index;
            },
            persisted,
            rangeExtractor: (range) => this.#extract(range),
            scrollElement: viewport,
            scrollMargin: margin,
            initialRect: { width: 0, height: UNMEASURED_ROWS * rowHeight },
            initialOffset: options.initialOffset ?? 0,
        });

        // keep a row scrolled to out from under the heading that sticks over it
        this.#pinned = createMemo(() => {
            if (!this.isSticky()) {
                return 0;
            }

            // take the first heading's measured height, the same for every heading
            const index = this.delegate.rows().findIndex((row) => row.kind === "heading");
            const height = index === -1 ? undefined : this.#virtualizer.sizeOf(index);

            return height ?? rowHeight;
        });
        createEffect(this.#pinned, (room) => {
            this.#virtualizer.setScrollPaddingStart(room);
        });

        // nest a tree's rows by drags and keys
        const { tree } = options;
        const locale = useLocale();
        const drags =
            tree === undefined || options.onMove === undefined ? undefined : useDragManager();
        this.#direction = () => locale().direction;
        this.#tree = createMemo(() => {
            // lay the tree's rows out under each heading
            const items = tree?.rows();
            if (items === undefined) {
                return undefined;
            }
            const rows = new Map(items.map((row) => [row.key, row]));

            return this.delegate.rows().flatMap((row): TreeRow[] => {
                // break at a heading
                if (row.kind === "heading") {
                    return [{ kind: "heading", key: this.rowKey(row) }];
                }
                const item = rows.get(nth(row.keys, 0));

                return item === undefined ? [] : [item];
            });
        });
        this.projection =
            tree === undefined
                ? undefined
                : new TreeProjection(
                      () => this.#tree() ?? [],
                      "tree",
                      (key) => this.selection?.targets(key, this.collection) ?? [key],
                  );
        this.isAnnouncing = drags?.isShared === false;
        this.droppable =
            tree === undefined || this.projection === undefined || drags === undefined
                ? undefined
                : new TreeDroppable(
                      {
                          id: this.id,
                          type: this.id,
                          projection: this.projection,
                          element: viewport,
                          indent: tree.indent,
                          gapAt: (offset) => this.#gapAt(this.#tree() ?? [], offset),
                          label: (key) => this.collection.text(key),
                          onMove: (move) => this.#nest(move),
                      },
                      drags.manager,
                      locale,
                  );

        // move the drop line only when the gap changes
        this.line = createMemo(() => this.#line(), {
            equals: (one, other) => one?.top === other?.top && one?.inset === other?.inset,
        });
    }

    /** Report whether the list draws no rows: no items, and no headings of folded sections. */
    isEmpty(): boolean {
        // count headings too, as a folded section draws its heading without its items
        return this.#rows().keys.length === 0;
    }

    /** The focused item, undefined while the grid list has none. */
    active(): Item | undefined {
        const key = this.focus.active();

        return key === undefined ? undefined : this.collection.item(key);
    }

    /** Run the action of a key's item, as a press or Enter does. */
    act(key: string): void {
        const item = this.collection.item(key);
        if (item !== undefined && !this.collection.isDisabled(key)) {
            this.#options.onAction?.(item);
        }
    }

    /** Select or open a pressed item: open on a plain press, select with a modifier. */
    press(key: string, gesture: InteractionEvent): void {
        // select with command, control or shift, or by any press on a grid list that opens nothing
        const hasAction = this.#options.onAction !== undefined;
        if (this.selection?.isSelecting(gesture, hasAction) === true) {
            this.selection.select(key, gesture, this.collection);
        }
        // open the item
        else {
            this.act(key);
        }
    }

    /** Take a key: run an action on the items, toggle with Space, open with Enter, or move. */
    keyDown(event: KeyboardEvent, direction: Direction, actions: ActionRegistry): void {
        // leave keys an item or a field in it took, and keys bound to actions on the items
        const focused = this.focus.current();
        const isRoving = this.focus.mode === "roving";
        const selection = isRoving ? this.selection : undefined;
        const isTaken = event.defaultPrevented || (isRoving && isTextField(event.target));
        const isOnItem =
            event.target instanceof Element && event.target === this.#elementOf(focused);
        if (isTaken || (isRoving && actions.press(event, this.#root))) {
            return;
        }
        // leave Space to an action something around the grid list binds it to
        else if (isRoving && event.key === " " && actions.press(event)) {
            return;
        }
        // toggle the focused item's selection with Space
        else if (
            selection !== undefined &&
            event.key === " " &&
            isOnItem &&
            focused !== undefined
        ) {
            event.preventDefault();
            selection.toggle(focused);
        }
        // move the focus through the rows, extending the selection with shift, or open with Enter
        else {
            const target = this.#step(this.focus.move(event, direction));
            const isExtending = event.shiftKey && selection?.isMultiple() === true;
            if (target !== undefined && focused !== undefined && isExtending) {
                selection.extendFrom(focused, target, this.collection);
            } else if (
                target === undefined &&
                event.key === "Enter" &&
                focused !== undefined &&
                (isOnItem || !isRoving)
            ) {
                event.preventDefault();
                this.act(focused);
            }
        }
    }

    /** List what handles the actions on the items, for the grid list's `ref`. */
    handlers(): ((element: Element) => void)[] {
        // handle no keys a search field takes
        if (this.focus.mode === "virtual") {
            return [];
        }

        // handle an action where an item is
        const { selection } = this;
        const onItem = <Inputs extends ActionInputs>(
            action: Action<Inputs>,
            isEnabled: (key: string) => boolean,
            run: (key: string) => void,
        ) =>
            handle(action, {
                isEnabled: (element) => {
                    const key = this.keyAt(element);

                    return key !== undefined && this.collection.has(key) && isEnabled(key);
                },
                run: ({ element }) => run(present(this.keyAt(element), "the item it runs on")),
            });
        const canStep = () => this.#options.onMove !== undefined;

        return [
            // give the items to the actions on them
            placeItems({
                targets: (element) => this.targets(element),
                reference: (key) => this.#options.reference?.(key),
            }),

            // drop the selection for a menu on an item outside it
            ...(selection === undefined
                ? []
                : [selection.dropOutside((element) => this.keyAt(element))]),

            // open the item, and move through the items
            onItem(
                openItem,
                (key) => this.#options.onAction !== undefined && !this.collection.isDisabled(key),
                (key) => this.act(key),
            ),
            onItem(
                nextItem,
                () => this.#isRows(),
                (key) => this.#focusBeside(key, 1),
            ),
            onItem(
                previousItem,
                () => this.#isRows(),
                (key) => this.#focusBeside(key, -1),
            ),

            // select the item, every item, or none
            onItem(
                toggleSelection,
                () => selection !== undefined,
                (key) => selection?.toggle(key),
            ),
            handle(selectAll, {
                isEnabled: () => selection?.isMultiple() === true,
                run: () => selection?.selectAll(this.collection),
            }),
            handle(clearSelection, {
                isEnabled: () => (selection?.values().length ?? 0) > 0,
                run: () => selection?.clear(),
            }),

            // move the item and its selection
            handle(moveItems, {
                isEnabled: (element) => {
                    const key = this.keyAt(element);

                    return key !== undefined && this.collection.has(key) && canStep();
                },
                accepts: ({ direction }, element) => {
                    // step a flat list's items
                    const key = this.keyAt(element);
                    if (key === undefined || direction === undefined) {
                        return false;
                    } else if (this.projection === undefined || !this.isTree()) {
                        return (
                            (direction === "up" || direction === "down") &&
                            this.#stepped(key, direction === "up" ? -1 : 1) !== undefined
                        );
                    } else {
                        const move = this.projection.move(key, direction, this.#direction());

                        return move !== undefined && this.isAllowed([key], this.#sectionOf(move));
                    }
                },
                run: ({ element, values }) => {
                    // nest a tree's row
                    const key = present(this.keyAt(element), "the item it moves");
                    if (this.projection !== undefined && this.isTree()) {
                        const move = this.projection.move(key, values.direction, this.#direction());
                        this.#nest(present(move, "the place it moves to"));
                    } else {
                        this.step(key, values.direction === "up" ? -1 : 1);
                    }
                },
            }),

            // indent and outdent in a tree
            handle(indentItems, this.#indent(1)),
            handle(outdentItems, this.#indent(-1)),
        ];
    }

    /** Handle indenting or outdenting an item in a tree. */
    #indent(direction: 1 | -1) {
        // nest the item at the element, by the tree's projection
        const nested = (element: Element | null) => {
            const key = this.keyAt(element);

            return key === undefined || this.projection === undefined || !this.isTree()
                ? undefined
                : this.projection.nest(key, direction);
        };

        return {
            isEnabled: (element: Element | null) => nested(element) !== undefined,
            run: ({ element }: { readonly element: Element | null }) =>
                this.#nest(present(nested(element), "the place it nests to")),
        };
    }

    /** Read the key of the item around an element, undefined outside one. */
    keyAt(element: Element | null): string | undefined {
        const cell = element?.closest<HTMLElement>("[role=gridcell][data-item]") ?? null;

        return cell?.dataset["item"];
    }

    /** List the items an action takes at an element: the selection, else the item around it. */
    targets(element: Element | null): readonly string[] {
        // find the item around the element
        const value = this.keyAt(element);
        const around = this.#elementOf(value);
        const item =
            value === undefined || around === undefined || !this.collection.has(value)
                ? undefined
                : { value, element: around };

        return (
            this.selection?.targetsAt(element, item, this.collection) ??
            (item === undefined ? [] : [item.value])
        );
    }

    /** Report whether drags and keys move the items. */
    isMovable(): boolean {
        return this.#options.onMove !== undefined;
    }

    /** Report whether the items show as a tree. */
    isTree(): boolean {
        return this.#tree() !== undefined;
    }

    /** Report whether the items move as a flat sortable list. */
    isSortable(): boolean {
        return this.isMovable() && !this.isTree();
    }

    /** Place the drop line at the gap, undefined outside a drag. */
    #line(): GridListLine | undefined {
        // read the gap and the rows around it
        const gap = this.droppable?.gap();
        const tree = this.#options.tree;
        if (gap === undefined || tree === undefined) {
            return undefined;
        }
        const rows = this.#tree() ?? [];
        const { places } = this.#rows();
        const items = this.#virtualizer.items();
        const item = (key: string) => items.find((each) => each.index === places.get(key));

        // sit on the top of the row after the gap, else the bottom of the row before
        const next = rows[gap.index];
        const previous = rows[gap.index - 1];
        const edge =
            next !== undefined
                ? item(next.key)?.start
                : previous === undefined
                  ? this.#margin()
                  : item(previous.key)?.end;

        return edge === undefined
            ? undefined
            : { top: edge - this.#margin(), inset: indentAt(gap.depth, tree.indent) };
    }

    /** Read the gap of a tree nearest an offset into the scrolled rows: before the row below it. */
    #gapAt(rows: readonly TreeRow[], offset: number): number {
        // find the row at the offset, past it beyond its middle
        const { places } = this.#rows();
        const item = this.#virtualizer.itemAt(offset);
        const place =
            item === undefined
                ? 0
                : offset > item.start + item.size / 2
                  ? item.index + 1
                  : item.index;

        // take the first row of the tree at or past that place
        const index = rows.findIndex(
            (row) => present(places.get(row.key), "the place of a tree's row") >= place,
        );

        return index === -1 ? rows.length : index;
    }

    /** Move a tree's row, with the selection it is in, under its new parent between siblings. */
    #nest(move: TreeMove): void {
        // move them into the row's section, where the section takes them
        const section = this.#sectionOf(move);
        const ids = present(this.projection, "the tree it moves in").moving(move.key);
        if (!this.isAllowed(ids, section)) {
            return;
        }
        this.#options.onMove?.({
            ids,
            section,
            previous: move.previous ?? undefined,
            next: move.next ?? undefined,
            parent: move.parent,
        });
        this.refocus(move.key);
    }

    /** Read the section a tree's row lands in: the heading's above, else its own. */
    #sectionOf(move: TreeMove): string {
        const heading = this.delegate
            .rows()
            .find((row) => row.kind === "heading" && this.rowKey(row) === move.heading);

        return present(
            heading?.key ?? this.#rows().sections.get(move.key),
            "the section a tree's row lands in",
        );
    }

    /** Report whether a row's heading stays in view over the rows of its section. */
    isSticky(): boolean {
        return this.#options.hasStickyHeadings === true;
    }

    /** Report whether an item takes the focus as the pointer moves onto it. */
    isFocusedOnHover(): boolean {
        return this.#options.shouldFocusOnHover === true;
    }

    /** Read the key of a row, which a drag knows it by: its heading's, else its first item's. */
    rowKey(row: GridRow): string {
        return row.kind === "heading" ? `${this.id} ${row.key}` : (row.keys[0] ?? row.key);
    }

    /** Report whether a row scrolled past the start of the viewport, where a heading sticks. */
    isPast(index: number): boolean {
        const offset = this.#virtualizer.scrollOffset() ?? 0;

        return offset > (this.#virtualizer.offsetOf(index, "start") ?? 0) + this.#pinned();
    }

    /** Hand a list around the rows' window until the rows unmount. */
    join(host: VirtualHost): void {
        this.#hosts.add(host);
        host.add({
            keys: () => this.#rows().keys,
            positions: () => this.#rows().places,
            reveal: (key) => {
                const index = this.#rows().places.get(key);
                if (index === undefined) {
                    throw new RangeError(`grid list reveal of a missing row '${key}'`);
                }
                this.#virtualizer.scrollToIndex(index);
            },
            scroller: this.#viewport,
        });
    }

    /** Hand on a drop: each item moved, with the selection it is in. */
    drop(move: SortableMove): void {
        // find the section it lands in: the row before's, else the first
        const { sections, order } = this.#rows();
        const section =
            move.previous === undefined ? order[0] : (sections.get(move.previous) ?? order[0]);
        if (section === undefined) {
            throw new TypeError("grid list drop into a grid list without sections");
        }

        // place it between the items of that section it lands between
        const keys = this.#itemsIn(section);
        const previous = keys.includes(move.previous ?? "") ? move.previous : undefined;
        this.place(
            this.selection?.targets(move.id, this.collection) ?? [move.id],
            section,
            previous,
        );
    }

    /** Move items into a section after one of its items, to its start without one. */
    place(keys: readonly string[], section: string, after?: string): void {
        // leave sorted items of the section alone, their owner placing them by its order
        const moving = new Set(keys);
        const { sections } = this.#rows();
        const isSorted = this.#options.order === "sorted";
        if (isSorted && keys.every((key) => sections.get(key) === section)) {
            return;
        }

        // leave items a section refuses where they are
        if (!this.isAllowed(keys, section)) {
            return;
        }

        // place them after the nearest item before that stays
        const items = this.#itemsIn(section);
        const at = after === undefined ? -1 : items.indexOf(after);
        const next = items.slice(at + 1).find((key) => !moving.has(key));
        const previous = items.slice(0, at + 1).findLast((key) => !moving.has(key));
        this.#options.onMove?.({ ids: keys, section, previous, next, parent: undefined });
    }

    /** Move an item and the selection it is in past the next item, or into the next section. */
    step(key: string, step: 1 | -1): void {
        // place the items where the step takes them, staying at the list's ends
        const target = this.#stepped(key, step);
        if (target !== undefined) {
            this.place(target.keys, target.section, target.after);
        }
        this.refocus(key);
    }

    /** Read where a step takes an item and its selection, none at an end or a refused section. */
    #stepped(
        key: string,
        step: 1 | -1,
    ):
        | {
              readonly keys: readonly string[];
              readonly section: string;
              readonly after: string | undefined;
          }
        | undefined {
        // read where the items stand
        const { sections, order } = this.#rows();
        const keys = this.selection?.targets(key, this.collection) ?? [key];
        const moving = new Set(keys);
        const section = present(sections.get(key), "the section of a grid list's item");
        const items = this.#itemsIn(section);
        const edge = step === 1 ? items.findLastIndex((each) => moving.has(each)) : -1;
        const ahead =
            step === 1
                ? items.slice(edge + 1)
                : items.slice(
                      0,
                      items.findIndex((each) => moving.has(each)),
                  );
        const beside = step === 1 ? ahead[0] : ahead.at(-1);
        const next = order[order.indexOf(section) + step];

        // step past the item beside, where a person orders them
        if (beside !== undefined && this.#options.order !== "sorted") {
            return { keys, section, after: step === 1 ? beside : ahead.at(-2) };
        }
        // else step into the next section, at its near end, where the items may go
        else if (next !== undefined && this.isAllowed(keys, next)) {
            const after = step === 1 ? undefined : this.#itemsIn(next).at(-1);

            return { keys, section: next, after };
        }
        // stay at an end
        else {
            return undefined;
        }
    }

    /** Report whether items may move into a section, every section by default. */
    isAllowed(keys: readonly string[], section: string): boolean {
        return keys.every((key) => this.#options.isAllowed?.(key, section) !== false);
    }

    /** Read the keys of the rows in order, which a change moves. */
    order(): readonly string[] {
        return this.#rows().keys;
    }

    /** Give the focused item the focus back where moving its row in the document dropped it. */
    keepFocus(): void {
        const key = this.focus.current();
        const isDropped = document.activeElement === document.body;
        if (this.focus.mode === "roving" && this.focus.isFocused() && isDropped) {
            this.#elementOf(key)?.focus({ preventScroll: true });
        }
    }

    /** Focus the list from outside it: its current item, else the edge the step comes from. */
    enter(step: 1 | -1): void {
        // take the current item, else the first going down and the last going up
        const current = this.focus.current();
        const edge = step === 1 ? 0 : this.collection.size() - 1;
        const key =
            current !== undefined && this.collection.has(current)
                ? current
                : this.collection.at(edge);
        if (key !== undefined) {
            this.focus.enter(key);
            this.focus.reveal(key);
        }
    }

    /** List the keys and headings of the sections, in order. */
    sections(): readonly Pick<CollectionSection<Item>, "key" | "label">[] {
        return this.collection.sections();
    }

    /** Focus the first item of a section, such as from a bar of the sections. */
    enterSection(key: string): void {
        const section = this.collection.sections().find((each) => each.key === key);
        const [first] = section?.items ?? [];
        if (first !== undefined) {
            this.refocus(this.collection.keyOf(first));
        }
    }

    /** Focus an item once its owner's change has rendered. */
    refocus(key: string): void {
        queueMicrotask(() => {
            flush();
            if (this.collection.has(key)) {
                this.focus.enter(key);
                this.focus.reveal(key);
                this.#elementOf(key)?.focus({ preventScroll: true });
            }
        });
    }

    /** Count the cells of the longest row. */
    columnCount(): number {
        return this.#options.layout === undefined
            ? this.columns()
            : this.delegate
                  .rows()
                  .reduce(
                      (most, row) => Math.max(most, row.kind === "cells" ? row.keys.length : 0),
                      1,
                  );
    }

    /** The grid list's element, absent before it renders. */
    get element(): HTMLElement | undefined {
        return this.#root;
    }

    /** Follow the grid element, which a grid list without a viewport measures. */
    attach(element: HTMLElement | undefined): void {
        this.#root = element;
        this.#setElement(element);
    }

    /** The rows the viewport shows with some to spare by their places, every row without one. */
    shown(): readonly number[] {
        // show the rows in view, a first few at the start until a viewport that will come is measured
        const items = this.#virtualizer.items();
        const count = this.delegate.rows().length;
        if (this.#isPlaced() && items.length > 0) {
            return items.map((item) => item.index).filter((index) => index < count);
        }
        const length = this.#isObserved ? Math.min(count, UNMEASURED_ROWS) : count;

        return Array.from({ length }, (_row, index) => index);
    }

    /** The first of the rows in view, after the persisted ones before them. */
    start(): number {
        return this.#isPlaced() ? this.#virtualizer.runStart() : 0;
    }

    /** The height in pixels of the rows before and after the window, which spacers stand in for. */
    spacers(): { readonly before: number; readonly after: number } {
        return this.#isPlaced() ? this.#virtualizer.spacers() : { before: 0, after: 0 };
    }

    /** Report whether the viewport mounted, or will start past the first row. */
    #isPlaced(): boolean {
        const isPast = this.#isObserved && (this.#options.initialOffset ?? 0) > 0;

        return this.#viewport() !== undefined || isPast;
    }

    /** Measure a row's element whenever it mounts, and stop as it unmounts. */
    measure(element: Accessor<Element | undefined>): void {
        this.#virtualizer.measure(element);
    }

    /** Follow the rows' element once it mounts, scrolled by itself or by the page's scroller. */
    observe(
        element: () => HTMLElement | undefined,
        scroller: Accessor<HTMLElement | undefined> | null,
    ): void {
        this.#isObserved = true;
        onSettled(() => {
            // take the mounted viewport, letting it go as it unmounts
            const viewport = element();
            if (viewport === undefined) {
                return undefined;
            }

            // scroll the rows in the viewport
            const page = scroller?.();
            if (page === undefined) {
                this.#setViewport(viewport);

                return () => this.#setViewport(undefined);
            }

            // scroll the rows with the page around them, following where they start in it
            const stop = followOffset(viewport, page, this.#setMargin);
            this.#setViewport(page);
            this.#setFlow(viewport);

            return () => {
                // let the page go as the rows unmount
                stop();
                this.#setFlow(undefined);
                this.#setViewport(undefined);
            };
        });
    }

    /** Break a section's items into rows of their keys as a layout breaks them. */
    #break(items: readonly Item[], layout: RowLayout, width: number): readonly GridLine[] {
        // stand one in a row until the grid list is measured
        const keys = items.map((item) => this.collection.keyOf(item));
        const ratios = items.map((item) => this.#options.ratio?.(item) ?? 1);
        if (width === 0) {
            return keys.map((key) => ({ keys: [key], size: undefined }));
        }

        return layout.rows(ratios, width).map(({ start, end, height }) => ({
            keys: keys.slice(start, end),
            size: {
                height,
                widths: ratios.slice(start, end).map((ratio) => ratio * height),
                gap: layout.gap,
            },
        }));
    }

    /** Scroll an item's row to the viewport's start, which mounts it, nothing for a missing one. */
    show(key: string): void {
        // find where the row starts
        const viewport = this.#viewport();
        const place = this.delegate.place(key);
        const offset =
            place === undefined ? undefined : this.#virtualizer.offsetOf(place.row, "start");

        // scroll at once
        if (viewport !== undefined && offset !== undefined) {
            viewport.scrollTop = offset;
        }
    }

    /** Scroll a key's row into the viewport. */
    #reveal(key: string): void {
        const place = this.delegate.place(key);
        if (this.#viewport() !== undefined && place !== undefined) {
            this.#virtualizer.scrollToIndex(place.row);
        }
    }

    /** Focus the item beside one, where a key steps through the items. */
    #focusBeside(key: string, step: 1 | -1): void {
        const index = this.collection.index(key);
        const target = index === undefined ? undefined : this.collection.at(index + step);
        if (target !== undefined) {
            this.focus.enter(target);
            this.focus.reveal(target);
            this.#step(target);
        }
    }

    /** Tell the owner of the item a key press moves the focus to, returning its key. */
    #step(key: string | undefined): string | undefined {
        const item = key === undefined ? undefined : this.collection.item(key);
        if (item !== undefined) {
            this.#options.onStep?.(item);
        }

        return key;
    }

    /** Report whether each item has a row of its own. */
    #isRows(): boolean {
        return this.columns() === 1;
    }

    /** Find the mounted element of an item, undefined for one not mounted. */
    #elementOf(key: string | undefined): HTMLElement | undefined {
        const found =
            key === undefined
                ? undefined
                : this.#root?.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"]`);

        return found ?? undefined;
    }

    /** List the items of a section in order. */
    #itemsIn(section: string): readonly string[] {
        const found = this.collection.sections().find((each) => each.key === section);

        return (found?.items ?? []).map((item) => this.collection.keyOf(item));
    }

    /** Index the rows by key: their places, and the section each stands in. */
    #index(): GridListRowIndex {
        // key and place each row
        const rows = this.delegate.rows();
        const keys = rows.map((row) => this.rowKey(row));
        const places = new Map(keys.map((key, index) => [key, index] as const));

        // find the section of each heading and item
        const sections = new Map<string, string>();
        const order = this.collection.sections().map((section) => section.key);
        for (const section of this.collection.sections()) {
            sections.set(`${this.id} ${section.key}`, section.key);
            for (const item of section.items) {
                sections.set(this.collection.keyOf(item), section.key);
            }
        }

        return { keys, places, sections, order };
    }

    /** List the rows to render for a visible range, with the heading that sticks over it. */
    #extract({ startIndex, endIndex, overscan, count }: VirtualRange): number[] {
        // take the rows in view with some to spare
        const start = Math.max(0, startIndex - overscan);
        const end = Math.min(count - 1, endIndex + overscan);
        const shown = Array.from({ length: Math.max(0, end - start + 1) }, (_row, i) => start + i);
        if (!this.isSticky()) {
            return shown;
        }

        // add the heading of the first one in view
        const rows = untrack(() => this.delegate.rows());
        const heading = rows.findLastIndex(
            (row, index) => index <= startIndex && row.kind === "heading",
        );

        return heading === -1 || heading >= start ? shown : [heading, ...shown];
    }
}

/** The rows of a grid list by key. */
interface GridListRowIndex {
    /** The rows' keys in order. */
    readonly keys: readonly string[];
    /** Each row's place among them, by key. */
    readonly places: ReadonlyMap<string, number>;
    /** The key of the section each heading and item stands in, by the heading's or item's key. */
    readonly sections: ReadonlyMap<string, string>;
    /** The sections' keys in order. */
    readonly order: readonly string[];
}

/** How a grid list orders the items of a section: by hand, or by an order its owner applies. */
export type GridListOrder = "manual" | "sorted";

/** A move a person made: the items, the section they land in and the items they land between. */
export interface GridListMove {
    /** The keys of the moved items, in their order. */
    readonly ids: readonly string[];
    /** The key of the section they land in. */
    readonly section: string;
    /** The key of the item before them in the section, undefined at its start. */
    readonly previous: string | undefined;
    /** The key of the item after them in the section, undefined at its end. */
    readonly next: string | undefined;
    /** The key of the item they land under, null at a tree's top, undefined to stay as they are. */
    readonly parent: string | null | undefined;
}

/** A grid list's items as a tree's rows, which drags and keys nest. */
export interface GridListTree {
    /** The items shown as a tree's rows, in order, undefined while they show flat. */
    readonly rows: Accessor<readonly TreeRow[] | undefined>;
    /** The width a level indents by, as a CSS length. */
    readonly indent: string;
}

/** The line a dragged row of a tree lands on. */
export interface GridListLine {
    /** The pixels from the top of the rows. */
    readonly top: number;
    /** The indent of the depth the row lands at, as a CSS length. */
    readonly inset: string;
}

/** The items, layout and action of a grid list. */
export interface GridListOptions<Item> extends CollectionOptions<Item> {
    /** The cells in each row, as many as fit by their least width when absent, else one. */
    readonly columns?: Accessor<number>;
    /** The layout that breaks the items into rows by their ratios, in place of columns. */
    readonly layout?: RowLayout;
    /** Read an item's ratio of width to height for a layout, square by default. */
    readonly ratio?: (item: Item) => number;
    /** The least width of a cell in pixels, which sets how many fit a row. */
    readonly minItemWidth?: number;
    /** The most cells in a row that fits its cells. */
    readonly maxColumns?: number;
    /** The room between cells and between rows, in pixels. */
    readonly gap?: number;
    /** The height a row is estimated at before it is measured, in pixels, 36 by default. */
    readonly rowHeight?: number;
    /** Where the rows are scrolled to at first, in pixels, the start by default. */
    readonly initialOffset?: number;
    /** The search field that drives the focus, which the items take themselves without one. */
    readonly autocomplete?: AutocompleteState | undefined;
    /** The selection, absent on a grid list that selects nothing. */
    readonly selection?: SelectionProperties | undefined;
    /** Read the object an item stands for, which actions on its type take, absent for none. */
    readonly reference?: ((key: string) => ObjectReference | undefined) | undefined;
    /** Handle a key press moving the focus to another item. */
    readonly onStep?: ((item: Item) => void) | undefined;
    /** Handle an item being opened with a press or Enter. */
    readonly onAction?: ((item: Item) => void) | undefined;
    /** Handle the items a drag or keys move together, absent to leave the items in place. */
    readonly onMove?: ((move: GridListMove) => void) | undefined;
    /** Report whether an item may move into a section, every section by default. */
    readonly isAllowed?: ((item: string, section: string) => boolean) | undefined;
    /** The items as a tree's rows, which a drag nests, absent for flat items. */
    readonly tree?: GridListTree | undefined;
    /** How the sections order their items, by hand by default. */
    readonly order?: GridListOrder | undefined;
    /** Whether sections without items show their headings, as collapsed ones do. */
    readonly hasEmptySections?: boolean;
    /** Whether a heading stays in view while the rows of its section scroll under it. */
    readonly hasStickyHeadings?: boolean;
    /** Whether an item takes the focus as the pointer moves onto it, so keys act on it. */
    readonly shouldFocusOnHover?: boolean;
}

/** The properties of an element of a grid list, the native element's attributes included. */
export type GridListElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** The properties of a section heading of a grid list, the native element's attributes included. */
export interface GridListGroupHeaderProperties extends GridListElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> {
    /** The section's name. */
    readonly label: string;
    /** The section's key. */
    readonly section: string;
    /** Whether it stays in view while the rows of its section scroll under it. */
    readonly isSticky: boolean;
}

/** The properties of a row of a grid list, the native element's attributes included. */
export type GridListRowProperties = GridListElementProperties<JSX.HTMLAttributes<HTMLDivElement>>;

/** The properties of a cell's element of a grid list, the native element's attributes included. */
export interface GridListCellFrameProperties extends GridListElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> {
    /** Whether the cell is the focused one, which Enter opens. */
    readonly isActive: boolean;
    /** Whether the cell's item is selected. */
    readonly isSelected: boolean;
}

/** The properties a grid list renders a cell with, the native element's attributes included. */
export interface GridListCellProperties<Item> extends GridListCellFrameProperties {
    /** The item the cell offers. */
    readonly item: Item;
}

/** The properties of a grid list, the native element's attributes included. */
export interface GridListProperties<Item> extends GridListElementProperties<
    Omit<JSX.HTMLAttributes<HTMLDivElement>, "children">
> {
    /** The grid list state its owner created. */
    readonly state: GridListState<Item>;
    /** Label an item as assistive technology reads it. */
    readonly label: (item: Item) => string;
    /** Render a section's heading, the grid list's default when absent. */
    readonly groupHeader?: (properties: GridListGroupHeaderProperties) => JSX.Element;
    /** Render a cell, the item's label in the grid list's default cell when absent. */
    readonly children?: (properties: GridListCellProperties<Item>) => JSX.Element;
}

/** The attributes a grid list gives a heading row. */
interface GridListHeadingAttributes extends Pick<JSX.HTMLAttributes<HTMLDivElement>, "ref"> {
    /** The heading's data attributes, such as its index. */
    readonly [data: `data-${string}`]: string | number | undefined;
    /** The section's name. */
    readonly label: string;
    /** The section's key. */
    readonly section: string;
    /** Whether it stays in view while the rows of its section scroll under it. */
    readonly isSticky: boolean;
    /** The styles of the heading's place: where it sticks, and where a drag lands beside it. */
    readonly xstyle: style.Styles;
    /** The row role. */
    readonly role: "row";
    /** The row's place among every row, from 1. */
    readonly "aria-rowindex": string;
    /** The row's place among every row, from 0, which its measuring reads. */
    readonly "data-index": string;
}

/** Read the grid list of the nearest grid list, refusing parts outside one. */
export function useGridList(): Pick<
    GridListState<never>,
    "focus" | "observe" | "sections" | "enterSection" | "isEmpty" | "isFitted" | "isFocusedOnHover"
> {
    const grid = useContext(GridListContext);
    if (grid === null) {
        throw new TypeError("a grid list part needs a grid list around it");
    }

    return grid;
}

/** Provide a grid list's state to its parts, such as its viewport and notes. */
export function GridListProvider<Item>(properties: {
    readonly state: GridListState<Item>;
    readonly children?: JSX.Element;
}): JSX.Element {
    return <GridListContext value={properties.state}>{properties.children}</GridListContext>;
}

/** Render a grid of items by section, and render only the rows in view. */
export function GridList<Item>(properties: GridListProperties<Item>): JSX.Element {
    // read the grid list and the parts to render with
    const grid = properties.state;
    const locale = useLocale();
    const actions = useActions();
    const isVirtual = grid.focus.mode === "virtual";
    const rest = omit(properties, "state", "label", "groupHeader", "children");
    const attributes = {
        id: grid.id,
        role: "grid" as const,
        get tabindex() {
            return isVirtual ? 0 : undefined;
        },
        get "aria-rowcount"() {
            return grid.delegate.rows().length;
        },
        get "aria-colcount"() {
            return grid.columnCount();
        },
        get "aria-activedescendant"() {
            return isVirtual ? grid.focus.descendant() : undefined;
        },
        get "aria-multiselectable"() {
            return grid.selection?.isMultiple() === true ? ("true" as const) : undefined;
        },
        ref: [(element: HTMLElement) => grid.attach(element), ...grid.handlers()],
        onKeyDown: (event: KeyboardEvent) => grid.keyDown(event, locale().direction, actions),
        onFocusOut: (event: FocusEvent & { readonly currentTarget: Element }) =>
            grid.focus.focusOut(event),
    };

    // keep the focus on a row a change moves
    createEffect(
        () => grid.order(),
        () => untrack(() => grid.keepFocus()),
    );

    // render the rows as they are
    const rows = {
        get children() {
            return (
                <GridListContext value={grid}>
                    <GridListRows {...properties} />
                </GridListContext>
            );
        },
    };
    const plain = () =>
        renderElement("div", "grid-list", rest, styles.list, merge(attributes, rows));

    // else in a sortable list
    return (
        <Show when={grid.isSortable()} fallback={plain()}>
            <GridListContext value={grid}>
                <Sortable
                    data-slot="grid-list"
                    onMove={(move) => grid.drop(move)}
                    {...mergeProperties(attributes, rest)}
                    xstyle={[styles.list, rest.xstyle]}
                >
                    <SortableContainer id={grid.id} accepts={[grid.id]}>
                        <GridListRows {...properties} />
                    </SortableContainer>
                </Sortable>
            </GridListContext>
        </Show>
    );
}

/** The properties of a grid list's viewport. */
export type GridListViewportProperties = GridListElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> & {
    /** What scrolls the rows: the viewport itself, by default, or the page around it. */
    readonly scroll?: Scroll;
};

/** Render the element that scrolls the nearest grid list, or that a page around it scrolls. */
export function GridListViewport(properties: GridListViewportProperties): JSX.Element {
    // measure the viewport once it mounts so the list renders the rows in view
    const grid = useGridList();
    const scroll = untrack(() => properties.scroll) ?? "self";
    const scroller = useContext(ScrollerContext);
    if (scroll === "page" && scroller === null) {
        throw new TypeError("a grid list a page scrolls needs a scroller around it");
    }
    let element: HTMLDivElement | undefined;
    grid.observe(() => element, scroll === "page" ? scroller : null);

    return renderElement(
        "div",
        "grid-list-viewport",
        omit(properties, "scroll"),
        scroll === "self" ? [styles.viewport, scrollLine.start] : styles.flow,
        {
            ref:
                scroll === "self"
                    ? [(viewport) => (element = viewport), createScrollLine()]
                    : (viewport) => (element = viewport),
        },
    );
}

/** Render a section's heading in a grid list. */
export function GridListGroupHeader(properties: GridListGroupHeaderProperties): JSX.Element {
    const rest = omit(properties, "label", "section", "isSticky", "children");
    const look = (): style.Styles => [
        text.xs,
        styles.header,
        properties.isSticky && styles.covering,
    ];

    return renderElement("div", "grid-list-group-header", rest, look, {
        get children() {
            return contentOr(properties, () => <span role="columnheader">{properties.label}</span>);
        },
    });
}

/** Render a row of a grid list. */
export function GridListRow(properties: GridListRowProperties): JSX.Element {
    return renderElement("div", "grid-list-row", properties, [styles.row, transition.hover]);
}

/** Render a cell's element of a grid list, marked while focused. */
export function GridListCell(properties: GridListCellFrameProperties): JSX.Element {
    // fill the active cell unless its focus ring shows it
    const grid = useGridList();
    const { isFitted, focus } = grid;
    const isFilled = !isFitted || focus.mode === "virtual";
    const rest = omit(properties, "isActive", "isSelected");

    return renderElement(
        "div",
        "grid-list-cell",
        rest,
        () => [
            cellMarker,
            styles.cell,
            isFitted ? [state.focusInset, styles.fitted] : styles.square,
            properties.isActive && grid.isFocusedOnHover() && focus.isFocused() && styles.pointed,
            properties.isActive && isFilled && state.selected,
            properties.isSelected && state.selected,
            properties.isSelected && styles.selected,
            properties["aria-disabled"] === "true" && state.inert,
        ],
        {
            get "data-highlighted"() {
                return properties.isActive ? "" : undefined;
            },
            get "data-selected"() {
                return properties.isSelected ? "" : undefined;
            },
            get "data-disabled"() {
                return properties["aria-disabled"] === "true" ? "" : undefined;
            },
        },
    );
}

/** Render the loader a grid list shows once its items take a while to load. */
export function GridListLoading(
    properties: Omit<GridListElementProperties<JSX.HTMLAttributes<HTMLDivElement>>, "children">,
): JSX.Element {
    return renderElement("div", "grid-list-loading", properties, styles.loading, {
        get children() {
            return <Loader />;
        },
    });
}

/** Render what the nearest grid list shows when it has no items. */
export function GridListEmpty(
    properties: GridListElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const grid = useGridList();

    return (
        <Show when={grid.isEmpty()}>
            {renderElement("div", "grid-list-empty", properties, styles.note)}
        </Show>
    );
}

/** Render a button for each section of the nearest grid list with a heading, which moves to it. */
export function GridListSections(
    properties: GridListElementProperties<Omit<JSX.HTMLAttributes<HTMLDivElement>, "children">> & {
        /** Render the content of a section's button, such as its icon, by the section's key. */
        readonly children: (key: string) => JSX.Element;
    },
): JSX.Element {
    // list the sections with a heading
    const grid = useGridList();
    const sections = createMemo(() =>
        grid.sections().filter((section) => section.label !== undefined),
    );
    const rest = omit(properties, "children");

    // hide the bar while no section has a heading, as on a search
    return (
        <Show when={sections().length > 0}>
            {renderElement("div", "grid-list-sections", rest, styles.sections, {
                role: "toolbar",
                get children() {
                    return (
                        <For each={sections()}>
                            {(section) => (
                                <button
                                    type="button"
                                    title={section.label}
                                    aria-label={section.label}
                                    {...style.attrs(state.hover, styles.section)}
                                    onClick={() => grid.enterSection(section.key)}
                                >
                                    {properties.children(section.key)}
                                </button>
                            )}
                        </For>
                    );
                },
            })}
        </Show>
    );
}

/** Render the rows of a grid list in view, with room for those out of view around them. */
function GridListRows<Item>(properties: GridListProperties<Item>): JSX.Element {
    // hand the rows to the list a drag moves them in
    const grid = properties.state;
    const host = useContext(VirtualHostContext);
    if (host !== null && untrack(() => grid.isSortable())) {
        grid.join(host);
    }

    // show a row out of view that the page scrolls to
    useAnchorReveal((key) => grid.show(key));

    // key the rows to render, each at the place it has now
    const shown = () => {
        const rows = grid.delegate.rows();

        return grid.shown().flatMap((index) => {
            const row = rows[index];

            return row === undefined ? [] : [{ key: grid.rowKey(row), index }];
        });
    };

    return (
        <>
            <For each={shown()} keyed={(entry) => entry.key}>
                {(entry) => <GridListRowView properties={properties} index={() => entry().index} />}
            </For>
            <Show when={grid.spacers().after > 0}>
                <div
                    aria-hidden="true"
                    {...style.attrs(styles.spacer(`${String(grid.spacers().after)}px`))}
                />
            </Show>

            {/* Line a dragged row of a tree lands on */}
            <Show when={grid.line()}>
                {(at) => (
                    <div
                        data-slot="grid-list-drop"
                        aria-hidden="true"
                        {...style.attrs(styles.drop(at().top, at().inset))}
                    />
                )}
            </Show>

            {/* Announcements of a tree's drags */}
            <Show when={grid.isAnnouncing && grid.droppable}>
                {(droppable) => <DragAnnouncer manager={droppable().manager} />}
            </Show>
        </>
    );
}

/** Render a row of a grid list at its place among every row, the ones out of view included. */
function GridListRowView<Item>(view: {
    /** The grid list's properties. */
    readonly properties: GridListProperties<Item>;
    /** The row's place among every row. */
    readonly index: Accessor<number>;
}): JSX.Element {
    // read the row, the last one it had while it leaves
    const { properties, index } = view;
    const grid = properties.state;
    const row = createMemo<GridRow>(
        (before) => grid.delegate.rows()[index()] ?? present(before, "a grid list's row"),
    );

    // size each cell of a row a layout broke, else share the row
    const look = (): style.Styles => [fit(), roomBefore(grid, index())];
    const fit = (): style.Styles => {
        const current = row();
        if (current.kind === "cells" && current.size !== undefined) {
            const columns = current.size.widths.map((each) => `${String(each)}px`).join(" ");

            return styles.sized(columns, `${String(current.size.height)}px`, grid.gap);
        }

        return grid.isFitted && styles.fit(grid.columns(), grid.gap);
    };

    // render a heading
    const first = untrack(row);
    if (first.kind === "heading") {
        return <GridListHeading properties={properties} row={row} index={index} />;
    }

    // else a row of cells, which a drag lifts
    const attributes = merge(rowAttributes(grid, index), { "data-anchor": grid.rowKey(first) });
    const lifted = liftedAttributes(grid, grid.rowKey(first), attributes);
    const keys = (): readonly string[] => {
        const current = row();

        return current.kind === "cells" ? current.keys : [];
    };
    const cells = (): JSX.Element => (
        <For each={keys()}>{(key, column) => renderCell(properties, key, column)}</For>
    );

    return (
        <Show
            when={grid.isSortable()}
            fallback={
                <GridListRow {...lifted} xstyle={look()}>
                    {cells()}
                </GridListRow>
            }
        >
            <SortableItem
                id={grid.rowKey(first)}
                type={grid.id}
                activator="item"
                sensors={["pointer"]}
                data-slot="grid-list-row"
                {...attributes}
                xstyle={[styles.row, styles.lifted, look()]}
            >
                {cells()}
            </SortableItem>
        </Show>
    );
}

/** Let a pointer drag move a tree's row, its attributes plain for other rows. */
function liftedAttributes<Item>(
    grid: GridListState<Item>,
    key: string,
    attributes: ReturnType<typeof rowAttributes>,
) {
    // leave a row outside a tree as it is
    const { droppable } = grid;
    if (droppable === undefined || !untrack(() => grid.isTree())) {
        return attributes;
    }

    // drag the row by its key
    let element: HTMLElement | undefined;
    const draggable = new Draggable(
        {
            id: JSON.stringify([grid.id, key]),
            item: key,
            type: grid.id,
            kind: "move",
            label: () => grid.collection.text(key),
            element: () => element,
            home: () => droppable.home(key),
        },
        droppable.manager,
    );

    // leave the keys to the actions, which move the row by item.move
    return merge(attributes, draggable.pointerAttributes(), {
        ref: (mounted: HTMLElement) => {
            element = mounted;
            attributes.ref(mounted);
        },
    });
}

/** Leave the room of the rows out of view before the first in view. */
function roomBefore<Item>(grid: GridListState<Item>, index: number): style.Styles {
    const { before } = grid.spacers();

    return index === grid.start() && before > 0 && styles.after(`${String(before)}px`);
}

/** Number a row from 1 for assistive technology and from 0 for its measuring. */
function rowAttributes<Item>(grid: GridListState<Item>, index: Accessor<number>) {
    // measure the row's element once it is in the document
    const [element, setElement] = createSignal<Element | undefined>(undefined, {
        ownedWrite: true,
    });
    grid.measure(element);

    return {
        role: "row" as const,
        get "aria-rowindex"() {
            return String(index() + 1);
        },
        get "data-index"() {
            return String(index());
        },
        ref: (mounted: Element) => void setElement(mounted),
    };
}

/** Render a section's heading, which a drag lands beside and which may stay in view. */
function GridListHeading<Item>(view: {
    /** The grid list's properties. */
    readonly properties: GridListProperties<Item>;
    /** The row. */
    readonly row: Accessor<GridRow>;
    /** The row's place among every row. */
    readonly index: Accessor<number>;
}): JSX.Element {
    // let a drag land beside it, apart from where it sticks over other rows
    const { properties, row, index } = view;
    const grid = properties.state;
    const shared = rowAttributes(grid, index);

    // join the sortable list once
    const sortable = untrack(() => grid.isSortable()) ? useSortable() : undefined;
    const key = grid.rowKey(untrack(row));
    let element: HTMLElement | undefined;
    sortable?.addItem({
        id: key,
        accepts: [],
        label: () => {
            const current = row();

            return current.kind === "heading" ? current.label : key;
        },
        container: grid.id,
        element: () =>
            grid.isSticky() && untrack(() => grid.isPast(index())) ? undefined : element,
    });
    const isStuck = createMemo(() => grid.isSticky() && grid.isPast(index()));
    const heading: GridListHeadingAttributes = merge(shared, {
        get label() {
            const current = row();

            return current.kind === "heading" ? current.label : "";
        },
        get section() {
            return row().key;
        },
        isSticky: grid.isSticky(),
        get xstyle(): style.Styles {
            return [
                grid.isSticky() && styles.sticky,
                isStuck() && styles.stuck,
                dropStyle(sortable?.dropOf(key), true),
                roomBefore(grid, index()),
            ];
        },
        ref: (created: HTMLElement) => {
            element = created;
            shared.ref(created);
        },
    });

    return createComponent(properties.groupHeader ?? GridListGroupHeader, heading);
}

/** Render a cell of a grid list with its id, place and focus, and its pointer handlers. */
function renderCell<Item>(
    properties: GridListProperties<Item>,
    key: string,
    column: Accessor<number>,
): JSX.Element {
    // read the cell's item, the last one it had while it leaves, refusing a key of none
    const grid = properties.state;
    const item = createMemo<Item>((before) => {
        const found = grid.collection.item(key) ?? before;
        if (found === undefined) {
            throw new TypeError(`a grid list has no item '${key}'`);
        }

        return found;
    });
    const isVirtual = grid.focus.mode === "virtual";
    const isSelected = () =>
        grid.selection === undefined
            ? isVirtual && grid.focus.isActive(key)
            : grid.selection.isSelected(key);
    const shared = {
        id: grid.focus.id(key),
        role: "gridcell" as const,
        "data-item": key,
        get "aria-colindex"() {
            return String(column() + 1);
        },
        get "aria-selected"() {
            // say nothing about selection on a grid list that selects nothing
            if (grid.selection === undefined && !isVirtual) {
                return undefined;
            }

            return isSelected() ? ("true" as const) : ("false" as const);
        },
        get "aria-label"() {
            return properties.label(item());
        },
        get "aria-disabled"() {
            return grid.collection.isDisabled(key) ? ("true" as const) : undefined;
        },
        get isActive() {
            return grid.focus.isActive(key);
        },
        get isSelected() {
            return grid.selection?.isSelected(key) === true;
        },
    };

    // focus a cell under a search field as the pointer moves onto it, and open it on a click
    if (isVirtual) {
        const hover = new Hover({ onHoverStart: () => grid.focus.focus(key) }).attributes();
        const pointed = {
            get "data-hovered"() {
                return hover["data-hovered"];
            },
            onPointerEnter: hover.onPointerEnter,
            onPointerLeave: hover.onPointerLeave,
            onClick: () => grid.act(key),
        };

        return renderItem(properties, merge(shared, pointed), item);
    }

    // give a cell without a search field a tab stop, and open or select it on a press
    let element: HTMLElement | undefined;
    grid.focus.bind(
        () => key,
        () => element,
    );
    const press = new Press({
        onPressStart: (event) => {
            // let a drag lift the row around the cell
            if (grid.isMovable()) {
                event.continuePropagation();
            }
        },
        onPress: (event) => grid.press(key, event),
        keys: ["Enter"],
        isDisabled: () => grid.collection.isDisabled(key),
        shouldCancelOnMove: grid.isMovable(),
    });
    const focused = {
        get tabindex() {
            return grid.focus.isActive(key) ? 0 : -1;
        },
        onFocus: () => grid.focus.enter(key),
        onPointerMove: (event: PointerEvent & { readonly currentTarget: Element }) => {
            // take the focus as a mouse moves onto it, but from a field or an overlay it is not in
            const held = document.activeElement;
            const overlay = held?.closest(OVERLAY) ?? null;
            const isOwn = element?.contains(held) === true;
            const isCovered = overlay !== null && !overlay.contains(event.currentTarget);
            const isFree = !isTextField(held) && !isCovered;
            const isHovering = event.pointerType === "mouse" && event.buttons === 0;
            if (grid.isFocusedOnHover() && isHovering && isFree && !isOwn) {
                element?.focus({ preventScroll: true, focusVisible: false });
            }
        },
        ref: (created: HTMLElement) => (element = created),
    };

    return renderItem(
        properties,
        merge(shared, mergeProperties(focused, press.attributes())),
        item,
    );
}

/** Render a cell with the caller's function, else the item's label in the default cell. */
function renderItem<Item>(
    properties: GridListProperties<Item>,
    attributes: GridListCellFrameProperties,
    item: Accessor<Item>,
): JSX.Element {
    const cell = properties.children;
    if (cell === undefined) {
        return <GridListCell {...attributes}>{properties.label(item())}</GridListCell>;
    }

    return createComponent(
        cell,
        merge(attributes, {
            get item() {
                return item();
            },
        }),
    );
}
