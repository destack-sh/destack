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

    /** Hide what does not fit, the rest standing as it is. */
    measure(): void {
        // wait for the element
        const container = this.#element;
        if (container?.isConnected !== true) {
            return;
        }

        // measure all entries and room
        const overflow = container.parentElement;
        if (overflow === null) {
            throw new TypeError("overflow is invalid: its content stands in no element");
        }
        const axis = this.#measureAxis(overflow);
        const entries = untrack(() => this.#entries.items());
        const order = untrack(() => this.#order(entries));
        if (container.hasAttribute(FILLED)) {
            container.toggleAttribute(FILLED, false);
        }
        this.#shorten(container, "", axis);
        const whole = this.#whole(container, overflow, entries, axis);
        let room = this.#room(overflow, axis);

        // measure minimum width
        if (order.length > 0) {
            this.#draw(entries, new Set(order));
        }
        this.#shorten(container, "0", axis);
        const least = this.#length(container, overflow, axis);
        this.#shorten(container, "", axis);

        // update overflow size bounds
        const isSized = this.#size(overflow, Math.min(least, whole), whole, axis);
        if (isSized) {
            room = this.#room(overflow, axis);
        }

        // finish when every entry fits
        if (whole <= room + ROUNDING) {
            if (order.length > 0) {
                this.#draw(entries, new Set());
            }
            this.#fit = {
                length: whole,
                least: whole - ROUNDING,
                next: Infinity,
            };
            this.#setHidden([]);

            return;
        }

        // find the fewest to hide by trying, as the browser alone knows what fits
        let next = whole - ROUNDING;
        let [fewest, most] = [1, order.length];
        while (fewest < most) {
            const middle = Math.floor((fewest + most) / 2);
            this.#draw(entries, new Set(order.slice(0, middle)));
            if (this.#isFitting(container, overflow, axis, room)) {
                most = middle;
            } else {
                fewest = middle + 1;
                next = Math.min(whole, this.#length(container, overflow, axis)) - ROUNDING;
            }
        }
        const hidden = new Set(order.slice(0, fewest));

        // draw those that fit, shortening what shrinks where even the fewest do not
        this.#draw(entries, hidden);
        if (hidden.size === order.length && !this.#isFitting(container, overflow, axis, room)) {
            this.#shorten(container, "100%", axis);
            this.#fit = undefined;
        }
        // fill the row, and remember its room
        else {
            const shown = this.#length(container, overflow, axis);
            const isFilled = hidden.size > 0;
            if (container.hasAttribute(FILLED) !== isFilled) {
                container.toggleAttribute(FILLED, isFilled);
            }
            this.#fit = {
                length: isFilled ? this.#length(container, overflow, axis) : shown,
                least: shown - ROUNDING,
                next,
            };
        }

        // tell what reads the others
        this.#setHidden(entries.filter((entry) => hidden.has(entry)));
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

                // follow what is active, batching attribute bursts into one frame
                const changes = new MutationObserver(() => this.#schedule());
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
        const axis = this.#measureAxis(overflow);
        const room = this.#room(overflow, axis);
        const isSame = Math.abs(this.#length(container, overflow, axis) - fit.length) < ROUNDING;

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

    /** Show all but the hidden entries, a menu for those, and separators between. */
    #draw(
        entries: readonly OverflowEntry[],
        hidden: ReadonlySet<OverflowEntry>,
        standing?: HTMLElement,
    ): void {
        // start without anything before a separator
        let pending: HTMLElement | undefined;
        let isFirst = true;
        for (const entry of entries) {
            const element = entry.element();

            // leave out what has not mounted
            if (element === undefined) {
                continue;
            }
            // hide a separator until something shows after it
            else if (entry.kind === "separator") {
                if (element.hidden !== true) {
                    element.hidden = true;
                }
                pending = isFirst ? undefined : (pending ?? element);
            }
            // show what fits, and the first separator before it
            else {
                const isShown = entry.kind === "menu" ? hidden.size > 0 : !hidden.has(entry);
                const isHidden = !isShown && element !== standing;
                if (element.hidden !== isHidden) {
                    element.hidden = isHidden;
                }
                if (isShown && pending !== undefined && pending.hidden === true) {
                    pending.hidden = false;
                }
                pending = isShown ? undefined : pending;
                isFirst = isFirst && !isShown;
            }
        }
    }

    /** Read how long all entries are without the menu, drawing them all. */
    #whole(
        container: HTMLElement,
        overflow: HTMLElement,
        entries: readonly OverflowEntry[],
        axis: MeasureAxis,
    ): number {
        // take a menu with the focus out of the way, as hiding it drops the focus
        const menu = entries.find((entry) => entry.kind === "menu")?.element();
        const isFocused = menu?.contains(menu.ownerDocument.activeElement) === true;
        if (menu === undefined || !isFocused) {
            this.#draw(entries, new Set());

            return this.#length(container, overflow, axis);
        }
        const { position } = menu.style;
        menu.style.position = "fixed";
        this.#draw(entries, new Set(), menu);
        const whole = this.#length(container, overflow, axis);
        menu.style.position = position;

        return whole;
    }

    /** Set how wide a row is, which shortens the entries that shrink, none for its whole length. */
    #shorten(container: HTMLElement, width: string, axis: MeasureAxis): void {
        // leave a column's width to the element around it
        if (axis.isInline) {
            if (container.style.width !== width) {
                container.style.width = width;
            }
            if (container.style.minWidth !== width) {
                container.style.minWidth = width;
            }
        }
    }

    /** Report whether the entries and what stands beside them fit along the axis. */
    #isFitting(
        container: HTMLElement,
        overflow: HTMLElement,
        axis: MeasureAxis,
        room: number,
    ): boolean {
        // check each shown element against the room
        const spans = this.#spans(container, overflow, axis);

        return spans.every(({ start, end }) => start >= -ROUNDING && end <= room + ROUNDING);
    }

    /** Read how long the shown elements are, from the first start to the last end. */
    #length(container: HTMLElement, overflow: HTMLElement, axis: MeasureAxis): number {
        const spans = this.#spans(container, overflow, axis);

        return spans.length === 0
            ? 0
            : Math.max(...spans.map(({ end }) => end)) -
                  Math.min(...spans.map(({ start }) => start));
    }

    /** Read where each shown element starts and ends along the axis in the overflow. */
    #spans(
        container: HTMLElement,
        overflow: HTMLElement,
        axis: MeasureAxis,
    ): readonly { readonly start: number; readonly end: number }[] {
        return this.#visible(container, axis.isInline).map((each) => {
            const start = startWithin(each, overflow, axis.isInline) - axis.inset;

            return { start, end: start + (axis.isInline ? each.offsetWidth : each.offsetHeight) };
        });
    }

    /** Set the overflow's least and whole length, answering whether its minimum changed. */
    #size(overflow: HTMLElement, least: number, whole: number, axis: MeasureAxis): boolean {
        // count the padding on both ends into the least, as the border box takes it
        const padded = `${String(least + 2 * axis.inset)}px`;

        // size across by the whole length, no shorter than the least
        if (axis.isInline) {
            const intrinsic = `${String(whole)}px`;
            if (overflow.style.getPropertyValue("contain-intrinsic-inline-size") !== intrinsic) {
                overflow.style.setProperty("contain-intrinsic-inline-size", intrinsic);
            }
            const isChanged = overflow.style.getPropertyValue("min-inline-size") !== padded;
            if (isChanged) {
                overflow.style.setProperty("min-inline-size", padded);
            }

            return isChanged;
        }
        // size down no shorter than the least
        else {
            const isChanged = overflow.style.getPropertyValue("min-block-size") !== padded;
            if (isChanged) {
                overflow.style.setProperty("min-block-size", padded);
            }

            return isChanged;
        }
    }

    /** Read the room inside the overflow's padding along the axis. */
    #room(overflow: HTMLElement, axis: MeasureAxis): number {
        const length = axis.isInline ? overflow.clientWidth : overflow.clientHeight;

        return length - 2 * axis.inset;
    }

    /** Read the overflow's axis orientation and padding once for a measure pass. */
    #measureAxis(overflow: HTMLElement): MeasureAxis {
        // read orientation and start padding
        const isInline = untrack(this.#axis) === "horizontal";
        const computed = getComputedStyle(overflow);
        const inset = Number.parseFloat(isInline ? computed.paddingLeft : computed.paddingTop);

        return { isInline, inset };
    }

    /** List the entries and what stands beside them that take room along the axis. */
    #visible(element: HTMLElement, isInline: boolean): readonly HTMLElement[] {
        // compare by layout alone, which moves under way leave as it will be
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

/** The measurement axis and padding inset read once at the start of a measure pass. */
interface MeasureAxis {
    /** Whether the overflow lays entries out horizontally. */
    readonly isInline: boolean;
    /** The padding at each end of the overflow along the axis. */
    readonly inset: number;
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
