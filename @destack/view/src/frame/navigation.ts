import type {
    NavigateOptions,
    Navigation,
    NavigationChange,
    NavigationEntry,
} from "@destack/environment/browser";
import type { ViewPath } from "@destack/package/manifest";
import { canonicalize } from "@destack/schema";
import { LocationState } from "../location/location.ts";
import { ViewHost } from "../page/context.ts";
import type { FrameEntry } from "./method.ts";

/** What a framed app asks of the shell that keeps its entries: to move, or to step through them. */
export interface FrameNavigationShell {
    /** Ask to move to a path below the view, adding or replacing an entry. */
    readonly navigate: (
        path: ViewPath,
        history: "push" | "replace",
        state: LocationState | null,
    ) => void;
    /** Ask to step through the entries by a number at once, back for a negative one. */
    readonly traverse: (delta: number) => void;
}

/** A framed app's session history, whose entries its shell keeps and sends. */
export class FrameNavigation implements Navigation {
    /** The view's root, below which each entry's path sits: its base, then its name. */
    readonly #root: URL;
    /** The base the view's page serves below, where a main view's paths also sit. */
    readonly #base: string;
    /** The parameters the host gave the page's address, which every entry keeps. */
    readonly #parameters: readonly [string, string][];
    /** The shell keeping the entries. */
    readonly #shell: FrameNavigationShell;
    /** The page's own navigation, which loads documents. */
    readonly #page: Navigation;
    /** The listeners of entry changes. */
    readonly #listeners = new Set<(change: NavigationChange) => void>();
    /** The current entry, as the shell last sent it. */
    #entry: NavigationEntry;

    /** Start at the page's first address, below a view's base and name, kept by a shell. */
    constructor(
        url: string,
        view: { readonly base: string; readonly name: string },
        shell: FrameNavigationShell,
        page: Navigation,
    ) {
        // take the root on the page's origin, and the host's parameters of the first address
        const first = new URL(url);
        this.#root = new URL(`${view.base}/${view.name}`, first.origin);
        this.#base = view.base;
        this.#parameters = ViewHost.parameters(first);
        this.#shell = shell;
        this.#page = page;

        // start at the page's own entry until the shell sends the tab's
        this.#entry = { url: first.href, key: page.currentEntry.key, index: 0, state: undefined };
    }

    /** The current entry. */
    get currentEntry(): NavigationEntry {
        return this.#entry;
    }

    /** Whether an earlier entry lies behind the current one. */
    get canGoBack(): boolean {
        return this.#entry.index > 0;
    }

    /** Ask the shell to move to a URL below the view, adding an entry unless asked to replace. */
    navigate(url: string, options: NavigateOptions = {}): void {
        const state = options.state === undefined ? null : LocationState.parse(options.state);
        this.#shell.navigate(this.#path(url), options.history ?? "push", state);
    }

    /** Ask the shell to replace the current entry's state at the same path and key. */
    updateCurrentEntry(options: { readonly state: unknown }): void {
        const state = LocationState.parse(options.state);
        this.#shell.navigate(this.#path(this.#entry.url), "replace", state);
    }

    /** Load a URL as a new document, through the page's own navigation. */
    assign(url: string): void {
        this.#page.assign(url);
    }

    /** Load a URL as a new document in place of the current one. */
    replace(url: string): void {
        this.#page.replace(url);
    }

    /** Load the page again as a new document. */
    reload(): void {
        this.#page.reload();
    }

    /** Ask the shell to step through the entries by a number at once. */
    go(delta: number): void {
        this.#shell.traverse(delta);
    }

    /** Ask the shell to step back one entry. */
    back(): void {
        this.go(-1);
    }

    /** Call a listener on each entry the shell sends until the subscription disposes. */
    on(listener: (change: NavigationChange) => void): Disposable {
        this.#listeners.add(listener);

        return { [Symbol.dispose]: () => this.#listeners.delete(listener) };
    }

    /** Show the entry the shell sent. */
    show(entry: FrameEntry): void {
        // write the entry's address below the root, keeping the host's parameters
        const { path, key, index, state, type } = entry;
        const url = new URL(`${this.#root.pathname}${path}`, this.#root);
        for (const [name, value] of this.#parameters) {
            url.searchParams.set(name, value);
        }

        // tell each listener of a new entry or new objects
        const next = { url: url.href, key, index, state };
        const isSame = canonicalize(next) === canonicalize(this.#entry);
        this.#entry = next;
        if (!isSame) {
            for (const listener of this.#listeners) {
                listener({ entry: this.#entry, type });
            }
        }
    }

    /** Read the path below the view of a URL, without the host's parameters. */
    #path(url: string): ViewPath {
        return FrameNavigation.path(new URL(url, this.#entry.url), this.#root, this.#base);
    }

    /** Read the path below a view of an address: below the view's root, else below its base. */
    static path(address: URL, root: URL, base: string): ViewPath {
        // take the path below the root, else below the base
        const { pathname } = address;
        const isBelowRoot = pathname === root.pathname || pathname.startsWith(`${root.pathname}/`);
        const below = pathname.slice(isBelowRoot ? root.pathname.length : base.length) || "/";

        // keep the query without the host's parameters
        const query = new URLSearchParams(address.search);
        for (const [name] of ViewHost.parameters(address)) {
            query.delete(name);
        }
        const search = query.toString();

        return search === "" ? below : `${below}?${search}`;
    }
}
