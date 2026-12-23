import type { IconDrawing, IconName } from "@destack/icon";
import type { ObjectReference } from "@destack/sync";
import type { Localization } from "@destack/locale";
import { isSameList, present } from "@destack/schema";
import {
    type Accessor,
    action,
    createContext,
    createEffect,
    createMemo,
    createOptimistic,
    createSignal,
    createUniqueId,
    flush,
    type JSX,
    onCleanup,
    until,
    untrack,
    useContext,
    type WindowSize,
} from "@destack/view";
import { startViewTransition } from "@destack/view/motion";
import type { DragItem, DragManager } from "../drag/index.ts";
import type { Axis } from "../position/index.ts";
import { tabbablesIn } from "../focus/index.ts";
import type { SortableMove } from "../sortable/index.ts";
import type { TabsState } from "../tabs/index.ts";
import { PANE_TYPE, PaneDrag } from "./drag.ts";
import { handlePanes } from "./handle.ts";
import {
    type PaneChange,
    type PaneLeaf,
    type PaneEdge,
    type PaneItem,
    PaneLayout,
    type PaneNode,
    type PanePlace,
    type PanePlacement,
} from "@destack/view/frame/pane";

/** The elements a change of the layout morphs: the panes, their tabs and what the tabs show. */
const MORPHED = "[data-slot=pane], [data-slot=tabs-item], [data-slot=pane-host]";

/** The size of a window of an item whose pane has none, about a small laptop's page. */
const WINDOW = { width: 1024, height: 720 };

/** The least lengths of a pane along each axis, in pixels: two fit no phone side by side. */
export const LEAST: Readonly<Record<Axis, number>> = { horizontal: 200, vertical: 120 };

/** The size of a group, in pixels. */
interface PaneSize {
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
}

/** A window of its own. */
export interface PaneWindow {
    /** A window. */
    readonly kind: "window";
    /** The distance from the screen's left, where the browser places it without. */
    readonly left?: number;
    /** The distance from the screen's top, where the browser places it without. */
    readonly top?: number;
}

/** What a person moves: something open, or a whole pane. */
export interface PaneMove {
    /** The id of the item or of the pane, or of something from elsewhere. */
    readonly id: string;
    /** The type of what moves, such as `tab`, `pane`, or another part's type. */
    readonly type: string;
    /** Where it goes. */
    readonly place: PanePlace | PaneWindow;
    /** Whether it stays where it was, too. */
    readonly isCopied: boolean;
    /** What it brings from outside the page, such as files, nothing of a tab or a pane. */
    readonly items: readonly DragItem[];
}

/** The verbs of moves. */
export const PaneMove = {
    /** Read the change a move makes: open what comes from another part, close what goes away. */
    change(layout: PaneLayout, move: PaneMove): PaneChange | undefined {
        // refuse what only the owner opens, and move a pane
        if (move.items.length > 0) {
            throw new RangeError(`pane move of ${move.type} is invalid: its owner opens it`);
        } else if (move.place.kind === "window") {
            return move.isCopied
                ? undefined
                : move.type === PANE_TYPE
                  ? { verb: "remove", pane: move.id }
                  : { verb: "close", item: move.id };
        } else if (move.type === PANE_TYPE) {
            return { verb: "dock", pane: move.id, place: move.place };
        }
        const pane = PaneLayout.paneOf(layout, move.id);
        const item = pane?.items.find(({ id }) => id === move.id);

        // open a copy under an id of its own, else move it, or open it
        return move.isCopied && item !== undefined
            ? {
                  verb: "open",
                  item: { id: PaneLayout.freeItem(layout, item.value), value: item.value },
                  place: move.place,
              }
            : { verb: "open", item: move.id, place: move.place };
    },

    /** Make a move in a layout. */
    apply(layout: PaneLayout, move: PaneMove): PaneLayout {
        const change = PaneMove.change(layout, move);

        return change === undefined ? layout : PaneLayout.apply(layout, change);
    },
};

/** The room around a pane's body within the pane, in pixels. */
export interface PaneInset {
    /** The room before it along the text. */
    readonly start: number;
    /** The room after it. */
    readonly end: number;
    /** The room above it. */
    readonly top: number;
    /** The room below it. */
    readonly bottom: number;
}

/** A layout asked of the owner. */
interface PaneRequest {
    /** The layout after the change. */
    readonly next: PaneLayout;
}

/** An item that was closed, and where it stood. */
export interface PaneClosed {
    /** The item. */
    readonly item: PaneItem;
    /** The id of its pane. */
    readonly pane: string;
    /** Its place among the items. */
    readonly index: number;
}

/** What a group of panes is given. */
export interface PaneGroupOptions {
    /** Where each pane is, and what it has open. */
    readonly layout: PaneLayout;
    /** Save a change of the layout, giving the write the layout shows until it settles. */
    readonly onLayoutChange?: (change: PaneChange) => unknown;
    /** What an item is called, its value by default. */
    readonly label?: (item: PaneItem) => JSX.Element;
    /** The icon an item shows before its label, none by default. */
    readonly icon?: (item: PaneItem) => IconDrawing | IconName;
    /** Read the address an item opens at in a window of its own, none without one. */
    readonly href?: (item: PaneItem) => string;
    /** Move an item to another window. */
    readonly onDetach?: (item: PaneItem, place: PaneWindow) => unknown;
    /** Handle a move in place of making it, its promise settled once rendered. */
    readonly onMove?: (move: PaneMove) => unknown;
    /** Read the object an item stands for, which actions on its type take, absent for none. */
    readonly reference?: (item: string) => ObjectReference | undefined;
}

/** A pane in its group. */
export interface PaneEntry {
    /** The id. */
    readonly id: string;
    /** Read its element, none before it mounts. */
    readonly element: () => HTMLElement | undefined;
    /** Read the element its contents cover, none for a pane without. */
    readonly body: () => HTMLElement | undefined;
    /** Read its least length along an axis, in pixels. */
    readonly least: (axis: Axis) => number;
    /** Read the types it takes. */
    readonly accepts: () => readonly string[] | undefined;
    /** Its tabs, which read and change the layout. */
    readonly tabs: TabsState;
}

/** The panes of a group and what a person does with them. */
export class PaneGroupState {
    /** What the ids of its tabs and contents start with. */
    readonly prefix: string;
    /** The drags that move its tabs and panes. */
    readonly manager: DragManager;
    /** The drags of its tabs and panes, and where they land. */
    readonly drag: PaneDrag;
    /** Read the panes' places, in the order they are read. */
    readonly placements: Accessor<readonly PanePlacement[]>;
    /** Read the lines between panes. */
    readonly edges: Accessor<readonly PaneEdge[]>;
    /** Read the items whose contents are drawn, in an order that never changes. */
    readonly drawn: Accessor<readonly string[]>;
    /** Read whether only the active pane shows, as they do not fit beside each other. */
    readonly isSingle: Accessor<boolean>;
    /** The room around each pane's body. */
    readonly insets: Accessor<ReadonlyMap<string, PaneInset>>;
    /** What it is given. */
    readonly options: PaneGroupOptions;
    /** The items closed here in order, which open again last first. */
    readonly closed: Accessor<readonly PaneClosed[]>;
    /** Replace the closed items. */
    readonly #setClosed: (change: (closed: readonly PaneClosed[]) => readonly PaneClosed[]) => void;
    /** The panes as they mount. */
    readonly #entries = new Map<string, PaneEntry>();
    /** Replace the room around a pane's body. */
    readonly #setInsets: (
        change: (insets: ReadonlyMap<string, PaneInset>) => ReadonlyMap<string, PaneInset>,
    ) => void;
    /** Read the owner's layout, or the one asked of it until the owner's write settles. */
    readonly #shown: Accessor<PaneLayout>;
    /** Show a layout until the owner's write of it settles. */
    readonly #show: (next: PaneLayout, settled: Promise<unknown>) => Promise<void>;
    /** The last request, at once for the next one, as signals show writes after a flush. */
    #latest: PaneRequest | undefined;
    /** The element of the group. */
    #element: HTMLElement | undefined;

    /** Create the panes of a group. */
    constructor(options: PaneGroupOptions, manager: DragManager) {
        // read the layout, each content drawn from when it is first selected
        this.options = options;
        this.manager = manager;
        this.prefix = createUniqueId();
        const [owned, setOwned] = createOptimistic(() => options.layout);
        this.#shown = owned;
        this.#show = action(function* (next: PaneLayout, settled: Promise<unknown>) {
            // show the layout until the owner's write settles
            setOwned(next);
            yield settled;
        });
        // show one pane where they do not fit, none before they are laid out
        const [size, setSize] = createSignal<PaneSize | undefined>(undefined, {
            ownedWrite: true,
            equals: (one, other) => one?.width === other?.width && one?.height === other?.height,
        });
        this.isSingle = createMemo(() => {
            // fit them all before they are laid out, and where two panes fit side by side
            const width = size()?.width;
            const { root, floats } = this.layout();
            const panes = PaneLayout.panes(this.layout());
            const least = Math.max(...panes.map((pane) => this.leastOf(pane, "horizontal")));
            if (width === undefined || panes.length < 2 || width >= 2 * least) {
                return false;
            }

            return (
                floats.length > 0 ||
                (root !== undefined && this.leastOf(root, "horizontal") > width)
            );
        });
        createEffect(
            () => undefined,
            () => {
                // follow the size of the group
                const element = this.#element;
                if (element === undefined) {
                    return undefined;
                }
                // follow the group's size from ResizeObserver
                const resizes = new ResizeObserver((entries) => {
                    const rect = entries.at(-1)?.contentRect;
                    if (rect !== undefined) {
                        setSize(
                            rect.width > 0 && rect.height > 0
                                ? { width: rect.width, height: rect.height }
                                : undefined,
                        );
                    }
                });
                resizes.observe(element);

                return () => resizes.disconnect();
            },
        );
        const shown = (): PaneLayout => {
            const layout = this.layout();

            return this.isSingle() && layout.active !== undefined
                ? PaneLayout.maximize(layout, layout.active)
                : layout;
        };
        this.placements = createMemo(() => PaneLayout.placements(shown()));
        this.edges = createMemo(() => PaneLayout.edges(shown()), { equals: isSameEdges });
        this.drawn = createMemo<readonly string[]>(
            (before) => {
                const open = new Set(
                    PaneLayout.panes(this.layout()).flatMap(({ recent }) => recent),
                );
                const standing = (before ?? []).filter((id) => open.has(id));

                return [...standing, ...[...open].filter((id) => !standing.includes(id))];
            },
            { equals: isSameList },
        );
        const [insets, setInsets] = createSignal<ReadonlyMap<string, PaneInset>>(new Map(), {
            ownedWrite: true,
        });
        const [closed, setClosed] = createSignal<readonly PaneClosed[]>([], { ownedWrite: true });
        this.closed = closed;
        this.#setClosed = (change) => void setClosed(change);
        this.insets = insets;
        this.#setInsets = (change) => void setInsets(change);
        this.drag = new PaneDrag(this);
    }

    /** List what handles the actions on its panes, for its element's `ref`. */
    handlers(
        locale: Accessor<Localization>,
        windowSize: Accessor<WindowSize>,
    ): ((element: Element) => void)[] {
        return handlePanes(this, locale, windowSize);
    }

    /** Read the layout: the owner's, or the one asked of it until the owner's write settles. */
    layout(): PaneLayout {
        return this.#shown();
    }

    /** Report whether a person changes nothing here, as nothing handles a change. */
    isLocked(): boolean {
        return this.options.onLayoutChange === undefined && this.options.onMove === undefined;
    }

    /** Change the layout, shown at once while the owner saves the change. */
    change(change: PaneChange): void {
        // apply it to the last request until its write settles, else to the owner's layout
        const before = this.#latest?.next ?? untrack(() => this.options.layout);
        const next = PaneLayout.apply(before, change);

        // ask the owner, showing the layout until its write settles
        if (next !== before) {
            const request = { next };
            this.#latest = request;
            const settled = Promise.resolve(this.options.onLayoutChange?.(change));
            flush();
            this.#show(next, settled)
                .catch(reportError)
                .finally(() => {
                    // forget a request once it settles, unless another followed
                    if (this.#latest === request) {
                        this.#latest = undefined;
                    }
                });
        }
    }

    /** Activate a pane if it is not active. */
    activate(pane: string): void {
        const layout = untrack(this.layout.bind(this));
        if (layout.active !== pane && PaneLayout.pane(layout, pane) !== undefined) {
            this.change({ verb: "activate", pane });
        }
    }

    /** Activate the focused pane after the current effect. */
    follow(pane: string): void {
        queueMicrotask(() => this.activate(pane));
    }

    /**
     * Run a change as a view transition, each pane, tab and content morphing to its new place.
     *
     * A drop's aim grows into the pane the dropped tab is in, and its preview into the tab.
     */
    animate(change: () => unknown): void {
        const root = present(this.#element, "a group of panes");
        const elements = [...root.querySelectorAll<HTMLElement>(MORPHED)];
        startViewTransition(root, change, elements).catch(reportError);
    }

    /** Select an item, the focus going with it where its pane takes another's place. */
    select(item: string): void {
        // follow a tab that another list draws from now on
        const pane = untrack(() => PaneLayout.paneOf(this.layout(), item))?.id;
        const isTaken = untrack(() => this.isSingle() && this.layout().active !== pane);
        this.change({ verb: "select", item });
        if (isTaken && pane !== undefined) {
            this.focus(pane);
        }
    }

    /** Make a move, or hand it on, settled once an owner making it renders it. */
    async move(move: PaneMove): Promise<void> {
        // hand it to the owner, else make it once its window opened
        const before = this.#latest;
        let settled: unknown;
        if (this.options.onMove !== undefined) {
            settled = this.options.onMove(move);
        }
        // let the owner move the item
        else if (
            move.place.kind === "window" &&
            !move.isCopied &&
            this.options.onDetach !== undefined
        ) {
            const item = present(
                untrack(() => this.item(move.id)),
                `the item '${move.id}'`,
            );
            settled = this.options.onDetach(item, move.place);
        }
        // make its change, a copy to a window changing nothing
        else if (move.place.kind !== "window" || this.#open(move.id, move.place)) {
            const change = untrack(() => PaneMove.change(this.layout(), move));
            if (change !== undefined) {
                // leave the tab's list, which would focus the next tab as this one goes
                const from = untrack(() => PaneLayout.paneOf(this.layout(), move.id));
                this.#entries.get(from?.id ?? "")?.tabs.list.focus.leave();
                this.change(change);
            }
        }

        // focus the tab where it landed, once drawn and a menu it came from gave the focus back
        const next = this.#latest === before ? undefined : this.#latest?.next;
        if (next !== undefined && move.type !== PANE_TYPE) {
            const landed = PaneLayout.selected(PaneLayout.active(next))?.id;
            const isDrawn = () => {
                const pane = PaneLayout.pane(this.layout(), next.active);

                return pane !== undefined && PaneLayout.selected(pane)?.id === landed;
            };
            until(isDrawn)
                .then(() => this.manager.environment.display.frame())
                .then(() => this.focus(next.active))
                .catch(reportError);
        }
        await settled;
    }

    /** Report whether an item opens in a window of its own. */
    canOpen(item: string): boolean {
        const { href, onDetach } = this.options;

        return (href !== undefined || onDetach !== undefined) && this.item(item) !== undefined;
    }

    /** Open an item in a window of its own, and report whether the browser did. */
    #open(id: string, place: PaneWindow): boolean {
        // open it where it was dropped, the size of its pane
        const item = untrack(() => this.item(id));
        const view = this.#element?.ownerDocument.defaultView;
        const href = item === undefined ? undefined : this.options.href?.(item);
        if (href === undefined || view === undefined || view === null) {
            return false;
        }
        const pane = untrack(() => PaneLayout.paneOf(this.layout(), id));
        const box = this.#entries
            .get(pane?.id ?? "")
            ?.element()
            ?.getBoundingClientRect();
        const features = [
            `width=${String(Math.round(box?.width ?? WINDOW.width))}`,
            `height=${String(Math.round(box?.height ?? WINDOW.height))}`,
            ...(place.left === undefined ? [] : [`left=${String(Math.round(place.left))}`]),
            ...(place.top === undefined ? [] : [`top=${String(Math.round(place.top))}`]),
        ];

        return view.open(href, "_blank", features.join(",")) !== null;
    }

    /** Make a move of a list of tabs, settled once rendered. */
    async moveTab(move: SortableMove): Promise<void> {
        // find the place among the pane's other items
        const pane = untrack(() => PaneLayout.pane(this.layout(), move.container));
        const others = pane?.items.filter(({ id }) => id !== move.id) ?? [];
        const at = others.findIndex(({ id }) => id === move.next);
        await this.move({
            id: move.id,
            type: move.type,
            place: {
                kind: "item",
                pane: move.container,
                index: at === -1 ? others.length : at,
            },
            isCopied: this.manager.current()?.effect === "copy" && move.items.length === 0,
            items: move.items,
        });
    }

    /** Close an item, remembered to open again. */
    close(item: string): void {
        // remember where it stood
        const pane = untrack(() => PaneLayout.paneOf(this.layout(), item));
        const at = pane?.items.findIndex(({ id }) => id === item) ?? -1;
        const closed = pane?.items[at];
        if (pane !== undefined && closed !== undefined) {
            this.#setClosed((all) => [...all, { item: closed, pane: pane.id, index: at }]);
            this.change({ verb: "close", item });
        }
    }

    /** Close a pane with every item in it, each remembered to open again. */
    remove(pane: string): void {
        // remember them in order
        const items = untrack(() => PaneLayout.pane(this.layout(), pane))?.items ?? [];
        this.#setClosed((all) => [...all, ...items.map((item, index) => ({ item, pane, index }))]);
        this.change({ verb: "remove", pane });
    }

    /** Cover the others with a pane, or uncover them. */
    toggleMaximized(pane: string): void {
        const isMaximized = untrack(() => this.layout().maximized === pane);
        this.change(isMaximized ? { verb: "restore" } : { verb: "maximize", pane });
    }

    /** Open the item closed last again where it stood, or in the active pane. */
    reopen(): void {
        // take the last one
        const closed = untrack(this.closed);
        const last = closed.at(-1);
        if (last === undefined) {
            return;
        }
        this.#setClosed((all) => all.slice(0, -1));
        this.change({
            verb: "open",
            item: last.item,
            place: { kind: "item", pane: last.pane, index: last.index },
        });
    }

    /** Move the focus to a pane: its selected tab, else what takes the focus in it first. */
    focus(pane: string): void {
        // wait until it shows
        this.manager.environment.display
            .frame()
            .then(() => {
                // find what takes the focus: the tab, else the content, else the pane
                const entry = this.#entries.get(pane);
                const selected = untrack(() => {
                    const current = PaneLayout.pane(this.layout(), pane);

                    return current === undefined ? undefined : PaneLayout.selected(current);
                });
                const root = this.#element?.ownerDocument;
                // take the pane's own tab, as the pane it left may still draw one
                const tab =
                    selected === undefined
                        ? null
                        : entry
                              ?.element()
                              ?.querySelector<HTMLElement>(
                                  `#${CSS.escape(this.tabId(selected.id))}`,
                              );
                const content =
                    selected === undefined
                        ? null
                        : root?.getElementById(this.contentId(selected.id));
                const element = entry?.element();
                const first = [content, element].flatMap((each) =>
                    each === null || each === undefined ? [] : tabbablesIn(each),
                )[0];
                (tab ?? first)?.focus();
            })
            .catch(reportError);
    }

    /** Read the id of the pane an element is in, or shows in, the active one elsewhere. */
    paneAt(element: Element | null): string | undefined {
        // pass over the panes of a group inside one of these
        for (let each = element?.closest("[data-pane]"); each;) {
            const id = each.getAttribute("data-pane") ?? "";
            if (PaneLayout.pane(this.layout(), id) !== undefined) {
                return id;
            }
            each = each.parentElement?.closest("[data-pane]");
        }

        return this.layout().active;
    }

    /** Take the element of the group. */
    attach(element: HTMLElement): void {
        this.#element = element;
    }

    /** Read the element of the group. */
    element(): HTMLElement | undefined {
        return this.#element;
    }

    /** Read a pane that is mounted. */
    entry(pane: string): PaneEntry | undefined {
        return this.#entries.get(pane);
    }

    /** Read the box of a pane, undefined while another covers it. */
    placement(pane: string): PanePlacement | undefined {
        return this.placements().find((each) => each.pane.id === pane);
    }

    /** Read an item by its id. */
    item(id: string): PaneItem | undefined {
        return PaneLayout.paneOf(this.layout(), id)?.items.find((item) => item.id === id);
    }

    /** Read the id of an item's content. */
    contentId(item: string): string {
        return `${this.prefix}-panel-${encodeURIComponent(item)}`;
    }

    /** Read the id of an item's tab. */
    tabId(item: string): string {
        return `${this.prefix}-tab-${encodeURIComponent(item)}`;
    }

    /** Set the room around a pane's body. */
    inset(pane: string, inset: PaneInset | undefined): void {
        this.#setInsets((insets) => {
            // leave the same room as it is
            const before = insets.get(pane);
            const isSame =
                before?.start === inset?.start &&
                before?.end === inset?.end &&
                before?.top === inset?.top &&
                before?.bottom === inset?.bottom;
            if (isSame) {
                return insets;
            }
            const next = new Map(insets);
            if (inset === undefined) {
                next.delete(pane);
            } else {
                next.set(pane, inset);
            }

            return next;
        });
    }

    /** Add a pane until it unmounts, taking drops on its sides and its middle. */
    add(entry: PaneEntry): void {
        // keep it until it unmounts
        this.#entries.set(entry.id, entry);
        onCleanup(() => {
            if (this.#entries.get(entry.id) === entry) {
                this.#entries.delete(entry.id);
            }
        });
        this.drag.add(entry);
    }

    /** Move the line between two parts to a share of their box, each at its least or more. */
    resize(edge: PaneEdge, share: number): void {
        // read the split and the room both parts have
        const split = untrack(() => PaneLayout.node(this.layout(), edge));
        const bounds = this.#element?.getBoundingClientRect();
        if (split?.kind !== "split" || bounds === undefined) {
            return;
        }
        const isInline = edge.direction === "horizontal";
        const room = isInline ? bounds.width * edge.box.width : bounds.height * edge.box.height;
        const [before, after] = split.children.slice(edge.index, edge.index + 2);
        if (before === undefined || after === undefined || room === 0) {
            return;
        }

        // keep both at their least lengths
        const least = this.leastOf(before, edge.direction) / room;
        const most = 1 - this.leastOf(after, edge.direction) / room;
        const kept = least > most ? edge.share : Math.min(Math.max(share, least), most);
        const both = (split.sizes[edge.index] ?? 0) + (split.sizes[edge.index + 1] ?? 0);
        const sizes = split.sizes.toSpliced(edge.index, 2, both * kept, both * (1 - kept));

        // change the split's sizes
        this.change({ verb: "resize", at: { float: edge.float, path: edge.path }, sizes });
    }

    /** Read the least length of a node along an axis, in pixels. */
    leastOf(node: PaneNode, direction: PaneEdge["direction"]): number {
        // read a pane's own, or its parts' together
        if (node.kind === "leaf") {
            return this.#entries.get(node.id)?.least(direction) ?? LEAST[direction];
        }
        const parts = node.children.map((child) => this.leastOf(child, direction));

        return node.direction === direction
            ? parts.reduce((sum, part) => sum + part, 0)
            : Math.max(...parts);
    }
}

/** The group of panes around an element, null outside one. */
export const PaneGroupContext = createContext<PaneGroupState | null>(null);

/** A pane as its parts read it. */
export interface PaneState {
    /** Read the pane. */
    readonly pane: Accessor<PaneLeaf>;
    /** The group. */
    readonly group: PaneGroupState;
    /** Take the element its contents cover. */
    readonly setBody: (element: HTMLElement | undefined) => void;
    /** Read that element. */
    readonly body: () => HTMLElement | undefined;
    /** Its tabs, which read and change the layout. */
    readonly tabs: TabsState;
}

/** The pane around an element, null outside one. */
export const PaneContext = createContext<PaneState | null>(null);

/** Report whether two lists of edges lie in the same places. */
function isSameEdges(one: readonly PaneEdge[], other: readonly PaneEdge[]): boolean {
    return (
        one.length === other.length &&
        one.every((edge, index) => {
            // compare where each edge lies and what it splits
            const each = other[index];

            return (
                each !== undefined &&
                edge.float === each.float &&
                edge.index === each.index &&
                edge.direction === each.direction &&
                edge.share === each.share &&
                isSameList(edge.path, each.path) &&
                edge.box.start === each.box.start &&
                edge.box.top === each.box.top &&
                edge.box.width === each.box.width &&
                edge.box.height === each.box.height
            );
        })
    );
}

/** Read the nearest group of panes, refusing elements outside one. */
export function usePaneGroup(): PaneGroupState {
    const state = useContext(PaneGroupContext);
    if (state === null) {
        throw new TypeError("pane elements need a pane group around them");
    }

    return state;
}

/** Read the nearest pane, refusing elements outside one. */
export function usePane(): PaneState {
    const state = useContext(PaneContext);
    if (state === null) {
        throw new TypeError("a pane's elements need a pane around them");
    }

    return state;
}
