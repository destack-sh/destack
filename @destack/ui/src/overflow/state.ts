import { isSameList } from "@destack/schema";
import type { Environment } from "@destack/environment";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    flush,
    type JSX,
    untrack,
    useContext,
} from "@destack/view";
import { CollectionBuilder } from "../collection/index.ts";
import type { Axis } from "../position/index.ts";

/** What a person presses or types in, in an item. */
const TARGET = "input, textarea, button, a[href], [role=button], [role=tab], [role=menuitem]";

/** What a press focuses first, as it opens something or takes text. */
const FOCUSED = "[aria-haspopup], [role=tab], input, textarea";

/** What stays shown: what is selected, the current page, and what has something open. */
const ACTIVE =
    "[aria-selected=true], [aria-current]:not([aria-current=false]), [aria-expanded=true]";

/** The attributes that say so. */
const ACTIVE_ATTRIBUTES = ["aria-selected", "aria-current", "aria-expanded"];

/** The attribute of the content while some entries hide. */
const FILLED = "data-filled";

/** The pixels by which browsers round a length. */
const ROUNDING = 1;

/** The overflows of each document that wait to measure. */
const DOCUMENTS = new WeakMap<Document, OverflowQueue>();

/** What an entry is: something that may hide, the menu of what hides, or a mark between two. */
export type OverflowKind = "item" | "menu" | "separator";

/** What sets an entry of an overflow apart. */
export interface OverflowEntryOptions {
    /** What it is. */
    readonly kind: OverflowKind;
    /** Read its element, none before it mounts. */
    readonly element: () => HTMLElement | undefined;
    /** Read the order in which it hides, the lowest first, none for zero. */
    readonly priority?: () => number | undefined;
    /** Read what the menu calls it, none for the words of its element. */
    readonly label?: () => string | undefined;
    /** Render its icon in the menu, a copy of its element's by default. */
    readonly icon?: () => JSX.Element;
    /** Render the items of its own menu, none for an entry a press runs. */
    readonly menu?: () => JSX.Element;
}

/** Something that shows or hides in an overflow. */
export class OverflowEntry {
    /** What it is, a menu where it has the menu in it. */
    kind: OverflowKind;
    /** What sets it apart. */
    readonly #options: OverflowEntryOptions;
    /** The overflow it stands in. */
    readonly #overflow: OverflowState;

    /** Create an entry of an overflow. */
    constructor(overflow: OverflowState, options: OverflowEntryOptions) {
        this.kind = options.kind;
        this.#options = options;
        this.#overflow = overflow;
    }

    /** Read its element, none before it mounts. */
    element(): HTMLElement | undefined {
        return this.#options.element();
    }

    /** Render the items of its own menu, none for an entry a press runs. */
    get menu(): (() => JSX.Element) | undefined {
        return this.#options.menu;
    }

    /** Read the order in which it hides, the lowest first. */
    priority(): number {
        return this.#options.priority?.() ?? 0;
    }

    /** Report whether it does not fit. */
    isHidden(): boolean {
        return this.#overflow.hidden().includes(this);
    }

    /** Read what a person presses in it, none where it only shows something. */
    target(): HTMLElement | undefined {
        const element = this.element();

        return element?.matches(TARGET) === true
            ? element
            : (element?.querySelector<HTMLElement>(TARGET) ?? undefined);
    }

    /** Read the name of the action a press runs, none for what runs no action. */
    action(): string | undefined {
        return this.target()?.dataset["action"];
    }

    /** Read what it is called, by its owner or by its element. */
    label(): string {
        const named = this.target() ?? this.element();

        return (
            this.#options.label?.() ??
            named?.getAttribute("aria-label") ??
            named?.getAttribute("placeholder") ??
            named?.textContent?.trim() ??
            ""
        );
    }

    /** Render its icon, a copy of the one its element starts with by default, null for none. */
    icon(): JSX.Element {
        // take the owner's icon
        if (this.#options.icon !== undefined) {
            return this.#options.icon();
        }

        // copy the element's
        const icon = (this.target() ?? this.element())?.querySelector("[data-slot=icon]");

        return icon?.cloneNode(true) ?? null;
    }

    /** Report whether it takes no press. */
    isDisabled(): boolean {
        return this.target()?.matches(":disabled, [aria-disabled=true]") !== false;
    }

    /** Report whether it is pressed or checked, undefined for what is neither. */
    isChecked(): boolean | undefined {
        const target = this.target();
        const state = target?.getAttribute("aria-pressed") ?? target?.getAttribute("aria-checked");

        return state === null || state === undefined ? undefined : state === "true";
    }

    /** Report whether it stays shown: it is selected, current or open, or it has the focus. */
    isActive(): boolean {
        const element = this.element();

        return (
            element !== undefined &&
            (element.matches(ACTIVE) ||
                element.querySelector(ACTIVE) !== null ||
                element.contains(element.ownerDocument.activeElement))
        );
    }

    /** Press it while it shows, as what it opens stands beside it. */
    press(): void {
        // show it, with the focus where it opens something or takes text
        const target = this.target();
        this.#overflow.show(this);
        if (target?.matches(FOCUSED) === true) {
            target.focus();
        }
        target?.click();

        // hide it again before the browser draws it, unless it is active now
        this.#overflow.measure();
    }
}

/** The overflow around an element, none outside one. */
export const OverflowContext = createContext<OverflowState | null>(null);

/** What the overflow beside an element hides, for a menu listing it, none without one. */
export const OverflowHiddenContext = createContext<Accessor<readonly OverflowEntry[]> | null>(null);

/** The entry around an element, whose own parts then join no more. */
export const OverflowEntryContext = createContext<OverflowEntry | null>(null);

/** Read the nearest overflow, refusing elements outside one. */
export function useOverflow(): OverflowState {
    const overflow = useContext(OverflowContext);
    if (overflow === null) {
        throw new TypeError("overflow elements need an overflow around them");
    }

    return overflow;
}

/** Join the overflow around an element until it unmounts, none outside one or in an entry. */
export function useOverflowEntry(options: OverflowEntryOptions): OverflowEntry | undefined {
    const overflow = useContext(OverflowContext);
    const around = useContext(OverflowEntryContext);

    return overflow === null || around !== null ? undefined : overflow.add(options);
}

/** Where an element and its margins stand along the axis of its overflow, in pixels. */
interface OverflowSpan {
    /** The element. */
    readonly element: HTMLElement;
    /** Where it starts. */
    readonly start: number;
    /** Where it ends. */
    readonly end: number;
}

/** How long the entries of an overflow are, each shown at its whole length. */
interface OverflowLengths {
    /** The length from the first start to the last end. */
    readonly whole: number;
    /** What the row shortens by without an entry: its length and the gap beside it. */
    readonly entries: ReadonlyMap<OverflowEntry, number>;
}

/** The room in which the same entries fit. */
interface OverflowFit {
    /** How long the shown elements are. */
    readonly length: number;
    /** The least room that shows them. */
    readonly least: number;
    /** The room from which one more fits, infinite with everything shown. */
    readonly next: number;
}

/** What fits along an axis, and what hides. */
export class OverflowState {
    /** The entries that do not fit, in the order of their elements. */
    readonly hidden: Accessor<readonly OverflowEntry[]>;
    /** The entries in the order of their elements. */
    readonly #entries: CollectionBuilder<OverflowEntry>;
    /** Read the axis they line up along. */
    readonly #axis: () => Axis;
    /** The display whose next frame a change of an entry waits for. */
    readonly #environment: Environment<"display">;
    /** Replace the entries that do not fit. */
    readonly #setHidden: (hidden: readonly OverflowEntry[]) => void;
    /** The element they line up in. */
    #element: HTMLElement | undefined;
    /** The room its last measure is right for, none where entries shrink to it. */
    #fit: OverflowFit | undefined;
    /** Whether a frame is on its way. */
    #isScheduled = false;

    /** Start with everything shown. */
    constructor(axis: () => Axis, environment: Environment<"display">) {
        // show everything until measured
        const [hidden, setHidden] = createSignal<readonly OverflowEntry[]>([], {
            ownedWrite: true,
            equals: isSameList,
        });
        this.hidden = hidden;
        this.#setHidden = setHidden;
        this.#axis = axis;
        this.#environment = environment;
        this.#entries = new CollectionBuilder((entry) => entry.element());
        this.#follow();
    }

    /** Add an entry until the component adding it unmounts. */
    add(options: OverflowEntryOptions): OverflowEntry {
        const entry = new OverflowEntry(this, options);
        this.#entries.add(entry);

        return entry;
    }

    /** Take the element they line up in. */
    attach(element: HTMLElement): void {
        this.#element = element;
    }

    /** Show an entry until the next measure, at once. */
    show(entry: OverflowEntry): void {
        // show its element, and tell what reads it
        const element = entry.element();
        if (element !== undefined) {
            element.hidden = false;
        }
        this.#setHidden(untrack(this.hidden).filter((each) => each !== entry));
        flush();
    }

    /** Hide what does not fit before the browser draws it, measured with the page's others. */
    measure(): void {
        if (this.#element !== undefined) {
            OverflowQueue.of(this.#element.ownerDocument).add(this);
        }
    }

    /** Hide what does not fit, pausing between writes and reads, so overflows share each layout. */
    *fit(): Generator<undefined, void> {
        // wait for the element
        const container = this.#element;
        if (container?.isConnected !== true) {
            return;
        }
        const overflow = container.parentElement;
        if (overflow === null) {
            throw new TypeError("overflow is invalid: its content stands in no element");
        }

        // show every entry, a menu with the focus aside, as hiding it drops the focus
        const entries = untrack(() => this.#entries.items());
        const order = untrack(() => this.#order(entries));
        const menu = entries.find((entry) => entry.kind === "menu");
        const menuElement = menu?.element();
        const isFocused = menuElement?.contains(menuElement.ownerDocument.activeElement) === true;
        const position = menuElement?.style.position ?? "";
        if (menuElement !== undefined && isFocused) {
            menuElement.style.position = "fixed";
        }
        container.toggleAttribute(FILLED, false);
        this.#shorten(container, "");
        const every = this.#shown(entries, new Set());
        this.#draw(entries, menu !== undefined && isFocused ? new Set([...every, menu]) : every);
        yield;
        const lengths = this.#lengths(container, overflow, entries);
        yield;

        // show those that never hide, as short as they go
        if (menuElement !== undefined && isFocused) {
            menuElement.style.position = position;
        }
        this.#draw(entries, this.#shown(entries, new Set(order)));
        this.#shorten(container, "0");
        yield;
        const least = this.#length(container, overflow);
        const menuLength = menuElement === undefined ? 0 : this.#menuLength(menuElement);
        yield;

        // set the overflow's whole and least length, as a menu may outgrow what it stands for
        this.#shorten(container, "");
        this.#size(overflow, Math.min(least, lengths.whole), lengths.whole);
        yield;
        const room = this.#room(overflow);
        yield;

        // hide the fewest that leave the others room
        const lengthWithout = (count: number): number => {
            const shown = this.#shown(entries, new Set(order.slice(0, count)));
            const hidden = [...lengths.entries].filter(([entry]) => !shown.has(entry));

            return hidden.reduce(
                (length, [, entryLength]) => length - entryLength,
                lengths.whole + (menu !== undefined && shown.has(menu) ? menuLength : 0),
            );
        };
        let count = 0;
        while (count < order.length && lengthWithout(count) > room + ROUNDING) {
            count++;
        }

        // hide one more where the browser fits fewer
        let isFitting = false;
        for (;;) {
            this.#draw(entries, this.#shown(entries, new Set(order.slice(0, count))));
            yield;
            isFitting = this.#isFitting(container, overflow);
            yield;
            if (isFitting || count >= order.length) {
                break;
            }
            count++;
        }

        // tell what reads the others
        const hidden = new Set(order.slice(0, count));
        this.#setHidden(entries.filter((entry) => hidden.has(entry)));

        // shorten what shrinks where even the fewest do not fit
        if (!isFitting) {
            this.#shorten(container, "100%");
            this.#fit = undefined;
        }
        // fill the row, and remember its room
        else {
            const shown = Math.min(lengths.whole, lengthWithout(count));
            const next = count === 0 ? Infinity : Math.min(lengths.whole, lengthWithout(count - 1));
            container.toggleAttribute(FILLED, count > 0);
            yield;
            this.#fit = {
                length: this.#length(container, overflow),
                least: shown - ROUNDING,
                next: next - ROUNDING,
            };
        }
    }

    /** Measure again as the room, the entries, their size or what is active changes. */
    #follow(): void {
        createEffect(
            () => this.#entries.items().flatMap((entry) => entry.element() ?? []),
            (elements) => {
                // hide what does not fit before the browser draws it
                const container = this.#element;
                if (container === undefined) {
                    return undefined;
                }
                this.measure();

                // measure with the next frame where other entries fit
                const resizes = new ResizeObserver(() => {
                    if (!this.#isFitted()) {
                        this.#schedule();
                    }
                });
                [container, container.parentElement, ...elements].forEach(
                    (element) => element !== null && resizes.observe(element),
                );

                // follow what is active
                const changes = new MutationObserver(() => this.measure());
                changes.observe(container, {
                    subtree: true,
                    attributeFilter: ACTIVE_ATTRIBUTES,
                });
                const listening = new AbortController();
                container.addEventListener("focusout", () => this.#schedule(), {
                    signal: listening.signal,
                });

                return () => {
                    resizes.disconnect();
                    changes.disconnect();
                    listening.abort();
                };
            },
        );
    }

    /** Report whether the last measure is right for the room and the entries' length. */
    #isFitted(): boolean {
        // measure where nothing did, or where entries shrink
        const container = this.#element;
        const overflow = container?.parentElement;
        const fit = this.#fit;
        if (container === undefined || !overflow || fit === undefined) {
            return false;
        }

        // compare the entries' length, then the room
        const room = this.#room(overflow);
        const isSame = Math.abs(this.#length(container, overflow) - fit.length) < ROUNDING;

        return isSame && room >= fit.least && room < fit.next;
    }

    /** Measure with the next frame, once. */
    #schedule(): void {
        if (!this.#isScheduled) {
            this.#isScheduled = true;
            this.#environment.display
                .frame()
                .then(() => {
                    this.#isScheduled = false;
                    this.measure();
                })
                .catch(reportError);
        }
    }

    /** List what may hide: by priority, then onward from the menu, then back from it. */
    #order(entries: readonly OverflowEntry[]): readonly OverflowEntry[] {
        // start at the menu, else at the end
        const menu = entries.findIndex((entry) => entry.kind === "menu");
        const place = menu === -1 ? entries.length : menu;
        const candidates = [...entries.slice(place), ...entries.slice(0, place).toReversed()];

        return candidates
            .filter(
                (entry) =>
                    entry.kind === "item" && entry.priority() < Infinity && !entry.isActive(),
            )
            .toSorted((one, other) => one.priority() - other.priority());
    }

    /** List all but the hidden entries, a menu for those, and separators between. */
    #shown(
        entries: readonly OverflowEntry[],
        hidden: ReadonlySet<OverflowEntry>,
    ): ReadonlySet<OverflowEntry> {
        // start without anything before a separator
        const shown = new Set<OverflowEntry>();
        let pending: OverflowEntry | undefined;
        for (const entry of entries) {
            // leave out what has not mounted
            if (entry.element() === undefined) {
                continue;
            }
            // leave out a separator until something shows after it
            else if (entry.kind === "separator") {
                pending = shown.size === 0 ? undefined : (pending ?? entry);
            }
            // show what fits, and the first separator before it
            else if (entry.kind === "menu" ? hidden.size > 0 : !hidden.has(entry)) {
                if (pending !== undefined) {
                    shown.add(pending);
                }
                shown.add(entry);
                pending = undefined;
            }
        }

        return shown;
    }

    /** Show some entries and hide the others. */
    #draw(entries: readonly OverflowEntry[], shown: ReadonlySet<OverflowEntry>): void {
        for (const entry of entries) {
            const element = entry.element();
            if (element !== undefined) {
                element.hidden = !shown.has(entry);
            }
        }
    }

    /** Read how long the row is, and what it shortens by without each entry but the menu. */
    #lengths(
        container: HTMLElement,
        overflow: HTMLElement,
        entries: readonly OverflowEntry[],
    ): OverflowLengths {
        // line up what stands in the row, the menu aside
        const byElement = new Map(entries.map((entry) => [entry.element(), entry]));
        const spans = this.#spans(container, overflow)
            .map((span) => ({ ...span, entry: byElement.get(span.element) }))
            .filter(({ entry }) => entry?.kind !== "menu")
            .toSorted((one, other) => one.start - other.start);
        const [first] = spans;

        // count the gap before each entry, or after the first
        const shortened = spans.flatMap(({ entry, start, end }, index) => {
            const [before, after] = [spans[index - 1], spans[index + 1]];
            const gap = before === undefined ? (after?.start ?? end) - end : start - before.end;

            return entry === undefined ? [] : [[entry, end - start + gap] as const];
        });

        return {
            whole: first === undefined ? 0 : lengthOf(spans),
            entries: new Map(shortened),
        };
    }

    /** Read how much a shown menu lengthens the row: its length, margins and the gap beside it. */
    #menuLength(menu: HTMLElement): number {
        // read the gap of the row it stands in
        const isInline = untrack(this.#axis) === "horizontal";
        const around = menu.parentElement;
        const computed = around === null ? undefined : getComputedStyle(around);
        const gap = pixelsOf((isInline ? computed?.columnGap : computed?.rowGap) ?? "");
        const margins = marginsOf(menu, isInline);
        const length = isInline ? menu.offsetWidth : menu.offsetHeight;

        return margins.start + length + margins.end + gap;
    }

    /** Set how wide a row is, which shortens the entries that shrink, none for its whole length. */
    #shorten(container: HTMLElement, width: string): void {
        // leave a column's width to the element around it
        if (untrack(this.#axis) === "horizontal") {
            container.style.width = width;
            container.style.minWidth = width;
        }
    }

    /** Report whether the entries and what stands beside them fit along the axis. */
    #isFitting(container: HTMLElement, overflow: HTMLElement): boolean {
        // check each shown element against the room
        const room = this.#room(overflow);
        const spans = this.#spans(container, overflow);

        return spans.every(({ start, end }) => start >= -ROUNDING && end <= room + ROUNDING);
    }

    /** Read how long the shown elements are, from the first start to the last end. */
    #length(container: HTMLElement, overflow: HTMLElement): number {
        return lengthOf(this.#spans(container, overflow));
    }

    /** Read where each shown element starts and ends along the axis in the overflow. */
    #spans(container: HTMLElement, overflow: HTMLElement): readonly OverflowSpan[] {
        const isInline = untrack(this.#axis) === "horizontal";
        const inset = this.#inset(overflow);

        return this.#visible(container).map((each) => {
            // widen the element by its margins
            const start = startWithin(each, overflow, isInline) - inset;
            const end = start + (isInline ? each.offsetWidth : each.offsetHeight);
            const margins = marginsOf(each, isInline);

            return { element: each, start: start - margins.start, end: end + margins.end };
        });
    }

    /** Set the overflow's least and whole length along the axis. */
    #size(overflow: HTMLElement, least: number, whole: number): void {
        const isInline = untrack(this.#axis) === "horizontal";

        // count the padding on both ends into the least, as the border box takes it
        const padded = least + 2 * this.#inset(overflow);

        // size across by the whole length, no shorter than the least
        if (isInline) {
            overflow.style.setProperty("contain-intrinsic-inline-size", `${String(whole)}px`);
            overflow.style.setProperty("min-inline-size", `${String(padded)}px`);
        }
        // size down no shorter than the least
        else {
            overflow.style.setProperty("min-block-size", `${String(padded)}px`);
        }
    }

    /** Read the room inside the overflow's padding along the axis. */
    #room(overflow: HTMLElement): number {
        const isInline = untrack(this.#axis) === "horizontal";
        const length = isInline ? overflow.clientWidth : overflow.clientHeight;

        return length - 2 * this.#inset(overflow);
    }

    /** Read the overflow's padding at the start of the axis, the same at its end. */
    #inset(overflow: HTMLElement): number {
        const isInline = untrack(this.#axis) === "horizontal";
        const computed = getComputedStyle(overflow);

        return Number.parseFloat(isInline ? computed.paddingLeft : computed.paddingTop);
    }

    /** List the entries and what stands beside them that take room along the axis. */
    #visible(element: HTMLElement): readonly HTMLElement[] {
        // compare by layout alone, which moves under way leave as it will be
        const isInline = untrack(this.#axis) === "horizontal";
        const own = untrack(() => this.#entries.items()).flatMap((entry) => entry.element() ?? []);
        const ownElements = new Set<Element>(own);

        // include sibling elements that sit in the flow, excluding own entries and overlays
        const beside = [...element.children].flatMap((each) =>
            each instanceof HTMLElement &&
            !ownElements.has(each) &&
            !each.matches("[popover]") &&
            getComputedStyle(each).position !== "fixed"
                ? [each]
                : [],
        );

        return [...own, ...beside].filter(
            (each) => (isInline ? each.offsetWidth : each.offsetHeight) > 0,
        );
    }
}

/** The overflows of a document that measure together, sharing each layout. */
class OverflowQueue {
    /** The overflows that wait. */
    readonly #waiting = new Set<OverflowState>();

    /** Read the queue of a document. */
    static of(document: Document): OverflowQueue {
        // reuse the document's queue
        const known = DOCUMENTS.get(document);
        if (known !== undefined) {
            return known;
        }

        // start the document's queue
        const queue = new OverflowQueue();
        DOCUMENTS.set(document, queue);

        return queue;
    }

    /** Measure an overflow with the others added until the running task ends. */
    add(overflow: OverflowState): void {
        if (this.#waiting.size === 0) {
            queueMicrotask(() => this.#measure());
        }
        this.#waiting.add(overflow);
    }

    /** Measure those that wait, all writing before all read. */
    #measure(): void {
        let fits = [...this.#waiting].map((overflow) => overflow.fit());
        this.#waiting.clear();
        while (fits.length > 0) {
            fits = fits.filter((fit) => fit.next().done !== true);
        }
    }
}

/** Read how long some elements are, from the first start to the last end. */
function lengthOf(spans: readonly OverflowSpan[]): number {
    return spans.length === 0
        ? 0
        : Math.max(...spans.map(({ end }) => end)) - Math.min(...spans.map(({ start }) => start));
}

/** Read the margins at both ends of an element along an axis. */
function marginsOf(
    element: HTMLElement,
    isInline: boolean,
): { readonly start: number; readonly end: number } {
    const computed = getComputedStyle(element);

    return {
        start: pixelsOf(isInline ? computed.marginLeft : computed.marginTop),
        end: pixelsOf(isInline ? computed.marginRight : computed.marginBottom),
    };
}

/** Read a computed length in pixels, zero for a keyword such as "normal". */
function pixelsOf(value: string): number {
    const pixels = Number.parseFloat(value);

    return Number.isNaN(pixels) ? 0 : pixels;
}

/** Read how far an element stands from the start of another along an axis, by layout alone. */
function startWithin(element: HTMLElement, around: HTMLElement, isInline: boolean): number {
    // add up the offsets to what both are placed in
    const offset = (each: HTMLElement): number => (isInline ? each.offsetLeft : each.offsetTop);
    let start = 0;
    let each: Element | null = element;
    while (each instanceof HTMLElement && each !== around && around.contains(each)) {
        start += offset(each);
        each = each.offsetParent;
    }

    return each === around ? start : start - offset(around);
}
