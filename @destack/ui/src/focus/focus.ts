import type { Direction } from "@destack/locale";
import {
    type Accessor,
    createEffect,
    createMemo,
    createProjection,
    createSignal,
    createUniqueId,
    latest,
    untrack,
    useEnvironment,
} from "@destack/view";
import { requestFrame } from "@destack/view/primitives/raf";

/** The elements the Tab key stops at, before leaving out the ones inert or hidden. */
const TABBABLE = [
    "a[href]",
    "button:not(:disabled)",
    "input:not(:disabled)",
    "select:not(:disabled)",
    "textarea:not(:disabled)",
    "summary",
    "[contenteditable]:not([contenteditable='false'])",
    "[tabindex]:not([tabindex='-1'])",
].join(", ");

/** What takes the focus, by a key or by a press. */
const FOCUSABLE = [TABBABLE, "[tabindex]"].join(", ");

/** How a collection's keys lay out for the keyboard. */
export interface KeyboardDelegate<Key> {
    /** Read the key a key press moves the focus to from a key. */
    target(event: KeyboardEvent, from: Key, direction: Direction): Key | undefined;
    /** Read the first key that takes the focus, undefined while none does. */
    readonly first: () => Key | undefined;
    /** Report whether a key takes the focus. */
    has(key: Key): boolean;
    /** Read the keys in order, whose focus moves on to the next one as one is removed. */
    readonly keys?: () => readonly Key[];
}

/** Whether the focused key has the DOM focus as a roving tab stop. */
export type FocusMode = "roving" | "virtual";

/** The layout, mode and starting key of a collection's focus. */
export interface FocusOptions<Key> {
    /** The layout the keys move through. */
    readonly delegate: KeyboardDelegate<Key>;
    /** Whether the focused key has the DOM focus or stays virtual. */
    readonly mode: FocusMode;
    /** The key with the focus until one is focused, the delegate's first by default. */
    readonly initial?: () => Key | undefined;
    /** The focused key its owner sets, which makes the focus controlled while it returns a key. */
    readonly controlled?: () => Key | undefined;
    /** Handle a key taking the focus. */
    readonly onChange?: (key: Key) => void;
    /** Bring a key's item into view after the keys move the focus, its element by id by default. */
    readonly reveal?: (key: Key) => void;
    /** Write a key as text, unique among the keys, its string form by default. */
    readonly keyText?: (key: Key) => string;
}

/** Whether the focus is on the initial key, one that is shown, or one the person focused. */
type FocusState<Key> =
    | { readonly kind: "initial" }
    | { readonly kind: "shown"; readonly key: Key }
    | { readonly kind: "focused"; readonly key: Key };

/** The keys of a collection in order, and the one of them with the focus. */
interface FocusPlace<Key> {
    /** The keys in order, none where the layout has no order. */
    readonly keys: readonly Key[];
    /** The focused key, absent in an empty collection. */
    readonly active: Key | undefined;
    /** The first key, absent unless the focus is on a shown one. */
    readonly first: Key | undefined;
}

/** The one focused key of a collection, moved by a keyboard delegate. */
export class Focus<Key> {
    /** The prefix of each item's id in virtual focus. */
    readonly prefix: string;
    /** Whether the focused key has the DOM focus or stays virtual. */
    readonly mode: FocusMode;
    /** The focused key, the initial or first one until one is focused. */
    readonly active: Accessor<Key | undefined>;
    /** Whether the DOM focus rests inside the collection. */
    readonly isFocused: Accessor<boolean>;
    /** The keys and the focused one, which a removed key moves on from. */
    readonly #place: Accessor<FocusPlace<Key>>;
    /** The options the focus follows. */
    readonly #options: FocusOptions<Key>;
    /** The focused key of each item, by its key's text. */
    readonly #actives: Readonly<Record<string, boolean>>;
    /** The focused key, or the initial one until one is focused. */
    readonly #focused: Accessor<FocusState<Key>>;
    /** Replace the focused key. */
    readonly #setFocused: (key: FocusState<Key>) => void;
    /** Replace whether the DOM focus rests inside the collection. */
    readonly #setFocusedWithin: (isFocused: boolean) => void;

    /** Start on the initial key, outside the DOM focus. */
    constructor(options: FocusOptions<Key>) {
        // follow the focused key and whether the collection has the DOM focus
        const [focused, setFocused] = createSignal<FocusState<Key>>(
            { kind: "initial" },
            {
                equals: (one, other) =>
                    one.kind !== "initial" && other.kind === one.kind
                        ? this.#text(one.key) === this.#text(other.key)
                        : one.kind === other.kind,
            },
        );
        const [isFocused, setFocusedWithin] = createSignal(false, { name: "focus within" });
        this.prefix = createUniqueId();
        this.mode = options.mode;
        this.isFocused = isFocused;
        this.#options = options;
        this.#setFocused = setFocused;
        this.#setFocusedWithin = setFocusedWithin;
        this.#focused = focused;

        // resolve the controlled, focused or initial key to one the layout takes, else its first,
        //  following the keys only for a focused key to move on from, so mounts leave the default alone
        this.#place = createMemo<FocusPlace<Key>>(
            (before) => ({
                keys: focused().kind === "focused" ? (options.delegate.keys?.() ?? []) : [],
                active: this.#resolve(focused(), before),
                first: focused().kind === "shown" ? options.delegate.first() : undefined,
            }),
            { equals: (one, other) => this.#isSamePlace(one, other), name: "focus place" },
        );
        this.active = createMemo(() => this.#place().active, { name: "focus active" });

        // stay on a virtually focused key once a frame shows it
        if (options.mode === "virtual") {
            const environment = useEnvironment();
            createEffect(
                this.#place,
                ({ active, first }) => {
                    // leave a focused key
                    if (active === undefined || untrack(focused).kind === "focused") {
                        return;
                    }

                    // bring it back into view
                    if (first !== undefined && this.#text(first) !== this.#text(active)) {
                        this.reveal(active);
                    }

                    return requestFrame(
                        () =>
                            setFocused((own) =>
                                own.kind === "focused" ? own : { kind: "shown", key: active },
                            ),
                        environment.display,
                    );
                },
                { name: "focus shown" },
            );
        }

        // mark the focused key alone, so a move reruns only the items it leaves and lands on
        this.#actives = createProjection<Record<string, boolean>>((draft) => {
            const key = this.active();
            for (const name of Object.keys(draft)) {
                delete draft[name];
            }
            if (key !== undefined) {
                draft[this.#text(key)] = true;
            }
        }, {});
    }

    /** Read the focused key as last written. */
    current(): Key | undefined {
        return this.#resolve(latest(this.#focused), untrack(this.#place));
    }

    /** Report whether a key is the focused one. */
    isActive(key: Key): boolean {
        return this.#actives[this.#text(key)] === true;
    }

    /** Report whether two places have the same keys in order and the same focused key. */
    #isSamePlace(one: FocusPlace<Key>, other: FocusPlace<Key>): boolean {
        const text = (key: Key | undefined) => (key === undefined ? undefined : this.#text(key));
        const isSameKeys =
            one.keys.length === other.keys.length &&
            one.keys.every((key, index) => text(key) === text(other.keys[index]));

        return (
            isSameKeys &&
            text(one.active) === text(other.active) &&
            text(one.first) === text(other.first)
        );
    }

    /** Focus a key without moving the DOM focus there unless the collection has it. */
    focus(key: Key): void {
        // tell the owner of the first key a person focuses, and of any key other than the one shown
        const current = untrack(() => this.current());
        const isFirst = untrack(this.#focused).kind !== "focused";
        const isChanged =
            isFirst || current === undefined || this.#text(current) !== this.#text(key);
        this.#setFocused({ kind: "focused", key });
        if (isChanged) {
            this.#options.onChange?.(key);
        }
    }

    /** Focus a key the DOM focus enters or a person moves to, as opening a menu does. */
    enter(key: Key): void {
        this.focus(key);
        this.#setFocusedWithin(true);
    }

    /** Forget the focused key, returning to the initial or first one, as a new search does. */
    reset(): void {
        this.#setFocused({ kind: "initial" });
    }

    /** Move the focus on a key press the layout takes. */
    move(event: KeyboardEvent, direction: Direction): Key | undefined {
        // read the key the press lands on from the focused one
        const from = this.current();
        const target =
            from === undefined ? undefined : this.#options.delegate.target(event, from, direction);
        if (target === undefined) {
            return undefined;
        }

        // focus it and bring it into view
        event.preventDefault();
        this.focus(target);
        this.reveal(target);

        return target;
    }

    /** Bring a key's item into view. */
    reveal(key: Key): void {
        if (this.#options.reveal !== undefined) {
            this.#options.reveal(key);
        } else if (this.mode === "virtual") {
            document.getElementById(this.id(key))?.scrollIntoView({ block: "nearest" });
        }
    }

    /** Leave the collection's items, as the DOM focus moving elsewhere or closing a menu does. */
    leave(): void {
        this.#setFocusedWithin(false);
    }

    /** Follow the DOM focus leaving the collection's element for one outside it. */
    focusOut(event: FocusEvent & { readonly currentTarget: Element }): void {
        const { currentTarget, relatedTarget, target } = event;

        // leave for an element outside at once
        if (relatedTarget instanceof Node && !currentTarget.contains(relatedTarget)) {
            this.#setFocusedWithin(false);
        }
        // check a focus that goes nowhere after the removals of this task
        else if (!(relatedTarget instanceof Node)) {
            queueMicrotask(() => {
                // leave unless the browser removed the item
                if (!(target instanceof Node) || target.isConnected) {
                    this.#setFocusedWithin(false);
                }
            });
        }
    }

    /** Give an item's element the DOM focus whenever its key is focused. */
    bind(key: () => Key, element: () => HTMLElement | undefined): void {
        // follow the collection's focus only from the active key, which alone can take it
        createEffect(
            () => this.mode === "roving" && this.isActive(key()) && this.isFocused(),
            (isTaking) => {
                // focus the element unless it has the focus or the collection lost it
                untrack(() => {
                    const target = element();
                    const isFocusing = isTaking && latest(this.isFocused);
                    if (isFocusing && target !== undefined && target !== document.activeElement) {
                        // leave the scrolling to an owner that reveals items itself
                        target.focus({ preventScroll: this.#options.reveal !== undefined });
                    }
                });
            },
            { name: "focus take" },
        );
    }

    /** Build the id of a key's item, which `aria-activedescendant` names in virtual focus. */
    id(key: Key): string {
        return `${this.prefix}-${encodeURIComponent(this.#text(key))}`;
    }

    /** Build the id of the focused key's item, undefined while none is focused. */
    descendant(): string | undefined {
        const key = this.active();

        return key === undefined ? undefined : this.id(key);
    }

    /** Write a key as text. */
    #text(key: Key): string {
        return this.#options.keyText?.(key) ?? String(key);
    }

    /** Resolve the controlled, focused or initial key to one the layout takes, else its first. */
    #resolve(own: FocusState<Key>, before: FocusPlace<Key> | undefined): Key | undefined {
        // take the owner's key, else the focused or initial one, while the layout takes it
        const delegate = this.#options.delegate;
        const controlled = this.#options.controlled?.();
        const isShown = own.kind === "shown" && delegate.has(own.key);
        const key =
            controlled ?? (own.kind === "focused" || isShown ? own.key : this.#options.initial?.());

        // use it while the layout takes it
        if (key !== undefined && delegate.has(key)) {
            return key;
        }

        // move on from a removed key the person had focused to the one after it, else before it
        if (controlled === undefined && own.kind === "focused") {
            const current = delegate.keys?.();
            const remaining = current === undefined ? undefined : new Set(current);
            const isRemoved = remaining !== undefined && !remaining.has(own.key);
            const keys = before?.keys ?? [];
            const at = before?.active === undefined ? -1 : keys.indexOf(before.active);
            const near =
                isRemoved && at >= 0 ? [...keys.slice(at), ...keys.slice(0, at).toReversed()] : [];

            return (
                (remaining === undefined ? undefined : near.find((each) => remaining.has(each))) ??
                delegate.first()
            );
        }

        return delegate.first();
    }
}

/** List the shown elements in a root the Tab key stops at, in document order. */
export function tabbablesIn(root: ParentNode): HTMLElement[] {
    return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
        (element) =>
            tabOrder(element) >= 0 &&
            element.closest("[inert], [hidden]") === null &&
            element.checkVisibility({ visibilityProperty: true }),
    );
}

/** Read an element's place in the Tab order, 0 for an editing host whose tabIndex reads -1. */
function tabOrder(element: HTMLElement): number {
    return element.isContentEditable && !element.hasAttribute("tabindex") ? 0 : element.tabIndex;
}

/** Find the nearest element around one that takes the focus, inside a root, else the root. */
export function focusableAround(target: EventTarget | null, root: HTMLElement): HTMLElement {
    const found = target instanceof Element ? target.closest<HTMLElement>(FOCUSABLE) : null;

    return found !== null && root.contains(found) ? found : root;
}

/** Report whether a key types a letter that moves the focus by typeahead. */
export function isTypeaheadKey(event: KeyboardEvent): boolean {
    return (
        event.key.length === 1 &&
        event.key !== " " &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
    );
}
