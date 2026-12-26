import { present } from "@destack/schema";
import { BrowserError } from "../error.ts";

/** The entry behind another: where a step back leads. */
export type PreviousEntry = Pick<NavigationEntry, "url" | "state">;

/** An entry of a browser's session history, as the Navigation API's `currentEntry` has it. */
export interface NavigationEntry {
    /** The entry's URL. */
    readonly url: string;
    /** The entry's key, kept across replaces, as the Navigation API's `key`. */
    readonly key: string;
    /** The entry's position in the session history, as the Navigation API's `index`. */
    readonly index: number;
    /** The state the navigation to the entry kept, as the Navigation API's `getState()`. */
    readonly state: unknown;
    /** The entry behind it, null for the first and for one other code wrote. */
    readonly previous: PreviousEntry | null;
}

/** How the current entry changed, as the Navigation API's `navigationType` without reloads. */
export type NavigationType = "push" | "replace" | "traverse";

/** A change of the current entry, as the Navigation API's `currententrychange` event has it. */
export interface NavigationChange {
    /** The new current entry. */
    readonly entry: NavigationEntry;
    /** How it became current: added, in place of the last, or stepped to. */
    readonly type: NavigationType;
}

/** How a navigation moves through history, as the Navigation API's `navigate` options do. */
export interface NavigateOptions {
    /** Add an entry, or replace the current one, adding by default. */
    readonly history?: "push" | "replace";
    /** The state the entry keeps, absent for none. */
    readonly state?: unknown;
}

/** A browser's session history, a subset of the Navigation API with the History API's `go`. */
export interface Navigation {
    /** The current entry. */
    readonly currentEntry: NavigationEntry;
    /** Go to a URL within the document, adding or replacing an entry. */
    readonly navigate: (url: string, options?: NavigateOptions) => void;
    /** Replace the current entry's state at the same URL and key, as `updateCurrentEntry`. */
    readonly updateCurrentEntry: (options: { readonly state: unknown }) => void;
    /** Load a URL as a new document, as `Location.assign`. */
    readonly assign: (url: string) => void;
    /** Load a URL as a new document in place of the current entry, as `Location.replace`. */
    readonly replace: (url: string) => void;
    /** Load the current entry again as a new document, as `Navigation.reload`. */
    readonly reload: () => void;
    /** Move through history by a number of entries at once, back for a negative one. */
    readonly go: (delta: number) => void;
    /** Whether an earlier entry of the document lies behind the current one, as `canGoBack`. */
    readonly canGoBack: boolean;
    /** Whether a later entry this document showed lies ahead, as `canGoForward`. */
    readonly canGoForward: boolean;
    /** Go back one entry, as `Navigation.back`. */
    readonly back: () => void;
    /** Call a listener on each change of the current entry until the subscription disposes. */
    readonly on: (listener: (change: NavigationChange) => void) => Disposable;
    /**
     * Take the person's way back in place of the history until disposed, as a `CloseWatcher` does.
     *
     * The latest handler goes first, and the current entry stays.
     */
    readonly onBack: (handler: () => void) => Disposable;
    /**
     * Whether a handler takes the person's way back.
     *
     * Read it as the person goes back, since `on` does not tell of its changes.
     */
    readonly hasBackHandler: boolean;
    /** Go back as the person does: by the latest handler, else one entry. */
    readonly goBack: () => void;
}

/** What the person's way back closes before the page goes back, the latest first. */
export class BackStack {
    /** The handlers, oldest first. */
    readonly #handlers: (() => void)[] = [];

    /** Whether nothing takes the way back. */
    get isEmpty(): boolean {
        return this.#handlers.length === 0;
    }

    /** Add a handler until disposed. */
    add(handler: () => void): Disposable {
        // keep each addition apart, as a handler may be added twice
        const added = () => handler();
        this.#handlers.push(added);

        return {
            [Symbol.dispose]: () => {
                const index = this.#handlers.indexOf(added);
                if (index !== -1) {
                    this.#handlers.splice(index, 1);
                }
            },
        };
    }

    /** Run the latest handler, else what goes back without one. */
    run(otherwise: () => void): void {
        const handler = this.#handlers.at(-1) ?? otherwise;
        handler();
    }
}

/** The key of a server render's one entry. */
const RENDERED_KEY = "rendered";

/** What the browser's session history keeps in each entry's state. */
interface StampedState {
    /** The entry's key. */
    readonly key: string;
    /** The entry's position. */
    readonly index: number;
    /** The state the navigation kept. */
    readonly state: unknown;
    /** The entry behind it. */
    readonly previous: PreviousEntry | null;
}

/** The browser's session history through the History API, which every browser has. */
class BrowserNavigation implements Navigation {
    /** The listeners of entry changes. */
    readonly #listeners = new Set<(change: NavigationChange) => void>();
    /** What takes the person's way back. */
    readonly #backs = new BackStack();
    /** The position of the last entry this document added or left. */
    #last = 0;
    /** The position of the entry the document shows. */
    #index = 0;
    /** The step under way: the document's own, or one that undoes the person's, null for none. */
    #step: "own" | "undo" | null = null;
    /** The listener of the browser's steps, absent while nothing follows them. */
    #listening: AbortController | undefined;

    /** The current entry. */
    get currentEntry(): NavigationEntry {
        // stamp an entry other code wrote, so its key stays
        BrowserNavigation.#stamp();

        return { url: location.href, ...BrowserNavigation.#read() };
    }

    /** Go to a URL, adding or replacing an entry. */
    navigate(url: string, options: NavigateOptions = {}): void {
        // move through history keeping the entry's position and state, then tell the listeners
        const current = BrowserNavigation.#read();
        if (options.history === "replace") {
            history.replaceState({ ...current, state: options.state }, "", url);
        } else {
            const pushed: StampedState = {
                key: crypto.randomUUID(),
                index: current.index + 1,
                state: options.state,
                previous: { url: location.href, state: current.state },
            };
            history.pushState(pushed, "", url);
            this.#last = pushed.index;
            this.#index = pushed.index;
        }
        this.#emit(options.history ?? "push");
    }

    /** Replace the current entry's state at the same URL, key and position. */
    updateCurrentEntry(options: { readonly state: unknown }): void {
        history.replaceState({ ...BrowserNavigation.#read(), state: options.state }, "");
        this.#emit("replace");
    }

    /** Load a URL as a new document. */
    assign(url: string): void {
        location.assign(url);
    }

    /** Load a URL as a new document in place of the current entry. */
    replace(url: string): void {
        location.replace(url);
    }

    /** Load the current entry again as a new document. */
    reload(): void {
        location.reload();
    }

    /** Move through history by a number of entries at once. */
    go(delta: number): void {
        // note the step where the browser has an entry to go to, as it tells of no other
        const { index } = BrowserNavigation.#read();
        this.#last = Math.max(this.#last, index);
        const target = index + delta;
        if (delta !== 0 && target >= 0 && target <= this.#last) {
            this.#step = "own";
        }
        history.go(delta);
    }

    /** Whether an earlier entry of the document lies behind the current one. */
    get canGoBack(): boolean {
        return BrowserNavigation.#read().index > 0;
    }

    /** Whether a later entry this document showed lies ahead of the current one. */
    get canGoForward(): boolean {
        return BrowserNavigation.#read().index < this.#last;
    }

    /** Go back one entry. */
    back(): void {
        this.go(-1);
    }

    /** Call a listener on each change of the current entry until the subscription disposes. */
    on(listener: (change: NavigationChange) => void): Disposable {
        this.#listeners.add(listener);
        this.#listen();

        return {
            [Symbol.dispose]: () => {
                this.#listeners.delete(listener);
                this.#listen();
            },
        };
    }

    /** Take the person's way back in place of the history until disposed. */
    onBack(handler: () => void): Disposable {
        const added = this.#backs.add(handler);
        this.#listen();

        return {
            [Symbol.dispose]: () => {
                added[Symbol.dispose]();
                this.#listen();
            },
        };
    }

    /** Whether a handler takes the person's way back. */
    get hasBackHandler(): boolean {
        return !this.#backs.isEmpty;
    }

    /** Go back as the person does: by the latest handler, else one entry. */
    goBack(): void {
        this.#backs.run(() => this.back());
    }

    /** Listen to the browser's steps while something follows them. */
    #listen(): void {
        // start from the entry the document shows
        const isFollowed = this.#listeners.size > 0 || !this.#backs.isEmpty;
        if (isFollowed && this.#listening === undefined) {
            BrowserNavigation.#stamp();
            this.#index = BrowserNavigation.#read().index;
            this.#listening = new AbortController();
            const { signal } = this.#listening;
            addEventListener("popstate", () => this.#follow(), { signal });
        }
        // stop with the last follower
        else if (!isFollowed) {
            this.#listening?.abort();
            this.#listening = undefined;
            this.#step = null;
        }
    }

    /** Follow a step of the browser, which the History API tells of only once it is done. */
    #follow(): void {
        // read where it went, stamping an entry other code wrote
        BrowserNavigation.#stamp();
        const { index } = BrowserNavigation.#read();
        const step = this.#step;
        this.#step = null;

        // hand the person's way back to its handler, once the browser is where it was
        if (step === "undo") {
            this.#backs.run(() => {});
        }
        // undo the person's step back that a handler takes
        else if (step === null && index < this.#index && !this.#backs.isEmpty) {
            this.#step = "undo";
            history.go(this.#index - index);
        }
        // tell the listeners of any other step
        else {
            this.#index = index;
            this.#emit("traverse");
        }
    }

    /** Tell each listener the current entry and how it became current. */
    #emit(type: NavigationType): void {
        const change = { entry: this.currentEntry, type };
        for (const listener of this.#listeners) {
            listener(change);
        }
    }

    /** Read the current entry's position and state, an unstamped entry at the history's end. */
    static #read(): StampedState {
        const current: unknown = history.state;

        return BrowserNavigation.#isStamped(current)
            ? current
            : {
                  key: crypto.randomUUID(),
                  index: history.length - 1,
                  state: current,
                  previous: null,
              };
    }

    /** Stamp an entry other code wrote with its position, as solid-router stamps its depth. */
    static #stamp(): void {
        if (!BrowserNavigation.#isStamped(history.state)) {
            history.replaceState(BrowserNavigation.#read(), "");
        }
    }

    /** Report whether a history state is one this navigation stamped. */
    static #isStamped(state: unknown): state is StampedState {
        return (
            typeof state === "object" &&
            state !== null &&
            "key" in state &&
            typeof state.key === "string" &&
            "index" in state &&
            typeof state.index === "number" &&
            "state" in state &&
            "previous" in state
        );
    }
}

/** The browser's session history, read through the Navigation interface. */
const systemNavigation: Navigation = new BrowserNavigation();

/** A session history kept in memory from a first URL, such as a node's or a preview's. */
export class MemoryNavigation implements Navigation {
    /** The entries' URLs, keys and states, oldest first. */
    readonly #entries: { readonly url: string; readonly key: string; readonly state: unknown }[];
    /** The position of the current entry. */
    #index = 0;
    /** The keys given so far, each entry's the count at its creation. */
    #keys = 0;
    /** The changes told so far, which a change told meanwhile overtakes. */
    #changes = 0;
    /** The listeners of entry changes. */
    readonly #listeners = new Set<(change: NavigationChange) => void>();
    /** What takes the person's way back. */
    readonly #backs = new BackStack();
    /** The URLs loaded as new documents, oldest first. */
    readonly #loads: string[] = [];
    /** The listeners of loads of new documents. */
    readonly #loaders = new Set<(url: string) => void>();

    /** Start a history at a URL. */
    constructor(url: string) {
        this.#entries = [{ url, key: this.#key(), state: undefined }];
    }

    /** The current entry. */
    get currentEntry(): NavigationEntry {
        // read the entry and the one behind it
        const entry = present(this.#entries[this.#index], "the current history entry");
        const before = this.#entries[this.#index - 1];
        const previous = before === undefined ? null : { url: before.url, state: before.state };

        return { ...entry, index: this.#index, previous };
    }

    /** Go to a URL of the current origin, adding or replacing an entry. */
    navigate(url: string, options: NavigateOptions = {}): void {
        // refuse another origin, as the browser's history does
        const current = new URL(this.currentEntry.url);
        const resolved = new URL(url, current);
        if (resolved.origin !== current.origin) {
            throw new DOMException(
                `cannot navigate to '${resolved.href}': it is outside '${current.origin}'`,
                "SecurityError",
            );
        }

        // go there
        this.#enter(resolved.href, options);
    }

    /** Make a URL the current entry, adding or replacing an entry. */
    #enter(url: string, options: NavigateOptions = {}): void {
        // resolve the URL against the current entry, then replace it keeping its key, or add one
        const resolved = new URL(url, this.currentEntry.url).href;
        if (options.history === "replace") {
            const { key } = this.currentEntry;
            this.#entries[this.#index] = { url: resolved, key, state: options.state };
        }
        // drop the entries ahead
        else {
            this.#index += 1;
            const entry = { url: resolved, key: this.#key(), state: options.state };
            this.#entries.splice(this.#index, Infinity, entry);
        }
        this.#emit(options.history ?? "push");
    }

    /** Replace the current entry's state at the same URL and key. */
    updateCurrentEntry(options: { readonly state: unknown }): void {
        const entry = present(this.#entries[this.#index], "the current history entry");
        this.#entries[this.#index] = { ...entry, state: options.state };
        this.#emit("replace");
    }

    /** Load a URL as a new document: a new entry, recorded among the loads. */
    assign(url: string): void {
        this.#enter(url);
        this.#load();
    }

    /** Load a URL as a new document in place of the current entry, recorded among the loads. */
    replace(url: string): void {
        this.#enter(url, { history: "replace" });
        this.#load();
    }

    /** Load the current entry again as a new document, recorded among the loads. */
    reload(): void {
        this.#load();
    }

    /** The URLs loaded as new documents, oldest first. */
    get loads(): readonly string[] {
        return this.#loads;
    }

    /** Move through the entries by a number at once, within the first and the last. */
    go(delta: number): void {
        // move once to the clamped entry, telling the listeners of a move
        const index = Math.min(Math.max(this.#index + delta, 0), this.#entries.length - 1);
        if (index !== this.#index) {
            this.#index = index;
            this.#emit("traverse");
        }
    }

    /** Whether an earlier entry lies behind the current one. */
    get canGoBack(): boolean {
        return this.#index > 0;
    }

    /** Whether a later entry lies ahead of the current one. */
    get canGoForward(): boolean {
        return this.#index < this.#entries.length - 1;
    }

    /** Go back one entry. */
    back(): void {
        this.go(-1);
    }

    /** Call a listener on each change of the current entry until the subscription disposes. */
    on(listener: (change: NavigationChange) => void): Disposable {
        this.#listeners.add(listener);

        return { [Symbol.dispose]: () => this.#listeners.delete(listener) };
    }

    /** Take the person's way back in place of the history until disposed. */
    onBack(handler: () => void): Disposable {
        return this.#backs.add(handler);
    }

    /** Whether a handler takes the person's way back. */
    get hasBackHandler(): boolean {
        return !this.#backs.isEmpty;
    }

    /** Go back as the person does: by the latest handler, else one entry. */
    goBack(): void {
        this.#backs.run(() => this.back());
    }

    /** Call a listener on each load of a new document until the subscription disposes. */
    onLoad(listener: (url: string) => void): Disposable {
        this.#loaders.add(listener);

        return { [Symbol.dispose]: () => this.#loaders.delete(listener) };
    }

    /** Give a new entry its key, counting up so a simulation replays it. */
    #key(): string {
        this.#keys += 1;

        return String(this.#keys);
    }

    /** Record a load of the current entry, and tell its listeners. */
    #load(): void {
        const { url } = this.currentEntry;
        this.#loads.push(url);
        for (const listener of this.#loaders) {
            listener(url);
        }
    }

    /** Tell each listener the current entry, stopping once a listener's move told a newer one. */
    #emit(type: NavigationType): void {
        // number this change, then tell each listener until a newer change overtakes it
        this.#changes += 1;
        const number = this.#changes;
        const change = { entry: this.currentEntry, type };
        for (const listener of this.#listeners) {
            if (this.#changes !== number) {
                return;
            }
            listener(change);
        }
    }
}

/** Session histories: the browser's, and a server render's. */
export const Navigation = {
    /** The browser's session history. */
    system: systemNavigation,

    /** Read the URL a server render renders, refusing every move, as a render has no history. */
    rendered(url: string): Navigation {
        const refuse = (): never => {
            throw BrowserError.of(
                "CAPABILITY_BLOCKED",
                `cannot navigate from '${url}': server render`,
            );
        };

        return {
            currentEntry: { url, key: RENDERED_KEY, index: 0, state: undefined, previous: null },
            navigate: refuse,
            updateCurrentEntry: refuse,
            assign: refuse,
            replace: refuse,
            reload: refuse,
            go: refuse,
            canGoBack: false,
            canGoForward: false,
            back: refuse,
            on: () => ({ [Symbol.dispose]: () => {} }),
            onBack: () => ({ [Symbol.dispose]: () => {} }),
            hasBackHandler: false,
            goBack: refuse,
        };
    },
};
