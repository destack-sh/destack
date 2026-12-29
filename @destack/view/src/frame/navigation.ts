import {
    BackStack,
    type NavigateOptions,
    type Navigation,
    type NavigationChange,
    type NavigationEntry,
    type PreviousEntry,
} from "@destack/environment/browser";
import { ViewPath } from "@destack/package/manifest";
import { canonicalize } from "@destack/schema";
import { LocationChange, LocationState } from "../location/location.ts";
import { ViewError } from "../error/error.ts";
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
    /** Ask to replace fields of the state of the entry with a key, nothing for another entry. */
    readonly update: (key: string, change: LocationChange) => Promise<void>;
    /** Ask to step through the entries by a number at once, back for a negative one. */
    readonly traverse: (delta: number) => void;
    /** Ask to leave the app for a URL, in a new or the current entry. */
    readonly leave: (url: string, history: "push" | "replace") => void;
}

/** A framed app's session history, whose entries its shell keeps and sends. */
export class FrameNavigation implements Navigation {
    /** The path the view's routes sit below. */
    readonly #root: string;
    /** The parameters the host gave the page's address, which every entry keeps. */
    readonly #parameters: readonly [string, string][];
    /** The shell keeping the entries. */
    readonly #shell: FrameNavigationShell;
    /** The page's own navigation, which loads documents. */
    readonly #page: Navigation;
    /** The listeners of entry changes. */
    readonly #listeners = new Set<(change: NavigationChange) => void>();
    /** What closes on the way back before the shell goes back. */
    readonly #backs = new BackStack();
    /** The current entry, with the changes the shell has not answered. */
    #entry: NavigationEntry;
    /** The current entry as the shell last sent it, absent before its first. */
    #sent: NavigationEntry | undefined;
    /** The changes of the current entry the shell has not answered, in order. */
    readonly #changes = new Set<LocationChange>();
    /** The position of the last entry the shell sent. */
    #last = 0;

    /** Start at the page's first address. */
    constructor(
        url: string,
        view: { readonly root: string },
        shell: FrameNavigationShell,
        page: Navigation,
    ) {
        // take the root
        const first = new URL(url);
        this.#root = view.root;
        this.#parameters = ViewHost.parameters(first);
        this.#shell = shell;
        this.#page = page;

        // start at the page's own entry until the shell sends the tab's
        const { key } = page.currentEntry;
        this.#entry = { url: first.href, key, index: 0, state: undefined, previous: null };
    }

    /** The current entry. */
    get currentEntry(): NavigationEntry {
        return this.#entry;
    }

    /** Whether an earlier entry lies behind the current one. */
    get canGoBack(): boolean {
        return this.#entry.index > 0;
    }

    /** Whether a later entry the shell sent lies ahead of the current one. */
    get canGoForward(): boolean {
        return this.#entry.index < this.#last;
    }

    /** Ask the shell to move to a URL below the view, adding an entry unless asked to replace. */
    navigate(url: string, options: NavigateOptions = {}): void {
        const state = options.state === undefined ? null : LocationState.parse(options.state);
        this.#shell.navigate(this.#path(url), options.history ?? "push", state);
    }

    /** Replace the fields of the current entry's state that change, here and at the shell. */
    updateCurrentEntry(options: { readonly state: unknown }): void {
        // read the fields that change
        const state = LocationState.parse(options.state);
        const before = new Map(
            Object.entries(LocationState.read(this.#entry)).map(([name, value]) => [
                name,
                canonicalize(value),
            ]),
        );
        const change = LocationChange.parse(
            Object.fromEntries(
                Object.entries(state).filter(
                    ([name, value]) => canonicalize(value) !== before.get(name),
                ),
            ),
        );

        // show the change here at once, and send it once the shell's entry is known
        this.#changes.add(change);
        this.#follow("replace");
        if (this.#sent !== undefined) {
            this.#send(this.#sent.key, change);
        }
    }

    /** Send a change of an entry, shown here until the shell answers with it in the entry. */
    #send(key: string, change: LocationChange): void {
        this.#shell
            .update(key, change)
            .finally(() => {
                this.#changes.delete(change);
                this.#follow("replace");
            })
            .catch(reportError);
    }

    /** Ask the shell to leave the app for a URL in a new entry. */
    assign(url: string): void {
        this.#shell.leave(url, "push");
    }

    /** Ask the shell to leave the app for a URL in the current entry. */
    replace(url: string): void {
        this.#shell.leave(url, "replace");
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

    /** Take the person's way back in place of the shell's entries until disposed. */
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

    /** Show the entry the shell sent. */
    show(entry: FrameEntry): void {
        // write the addresses of the entry and the one behind it
        const { path, key, index, state, type } = entry;
        const url = this.#url(path);
        const previous =
            entry.previous === null
                ? null
                : { url: this.#url(entry.previous.path), state: entry.previous.state };

        // follow the last entry, which an added one becomes
        this.#last = type === "push" ? index : Math.max(this.#last, index);

        // drop the changes of an entry left, keeping those made at its address before the first
        const isFirst = this.#sent === undefined;
        const isKept =
            this.#sent === undefined
                ? path === this.#path(this.#entry.url)
                : key === this.#sent.key;
        if (!isKept) {
            this.#changes.clear();
        }
        const waiting = isFirst ? [...this.#changes] : [];
        this.#sent = { url, key, index, state, previous };
        this.#follow(type);

        // send those the first entry waited for
        for (const change of waiting) {
            this.#send(key, change);
        }
    }

    /** Show the entry the shell sent with the changes it has not answered. */
    #follow(type: NavigationChange["type"]): void {
        // replace the changed fields
        const sent = this.#sent ?? this.#entry;
        const state = LocationState.read(sent);
        for (const change of this.#changes) {
            Object.assign(state, change);
        }
        const next = this.#changes.size === 0 ? sent : { ...sent, state };

        // tell each listener of a new entry or new state
        const isSame = canonicalize(next) === canonicalize(this.#entry);
        this.#entry = next;
        if (!isSame) {
            for (const listener of this.#listeners) {
                listener({ entry: this.#entry, type });
            }
        }
    }

    /** Write the URL of a path below the view, with the host's parameters. */
    #url(path: ViewPath): string {
        const url = new URL(ViewPath.join(this.#root, path), this.#entry.url);
        for (const [name, value] of this.#parameters) {
            url.searchParams.set(name, value);
        }

        return url.href;
    }

    /** Read the path below the view of a URL, without the host's parameters. */
    #path(url: string): ViewPath {
        return FrameNavigation.path(new URL(url, this.#entry.url), this.#root);
    }

    /** Write the entry a shell sends its frame of a change in a history of its own. */
    static entry({ entry, type }: NavigationChange, root: string): FrameEntry {
        // write an entry's path below the root and its state
        const located = ({ url, state }: PreviousEntry) => ({
            path: FrameNavigation.path(new URL(url), root),
            state: LocationState.read({ state }),
        });
        const previous = entry.previous === null ? null : located(entry.previous);

        return { ...located(entry), key: entry.key, index: entry.index, previous, type };
    }

    /** Read an address's path below a view's root. */
    static path(address: URL, root: string): ViewPath {
        // refuse a path outside the root
        const below = ViewPath.relative(root, address.pathname);
        if (below === undefined) {
            throw ViewError.of(
                "LOCATION_BROKEN",
                `path '${address.pathname}' is not below '${root}'`,
            );
        }

        // drop the host's parameters
        const query = new URLSearchParams(address.search);
        for (const [name] of ViewHost.parameters(address)) {
            query.delete(name);
        }
        const search = query.toString();

        return search === "" ? below : `${below}?${search}`;
    }
}
