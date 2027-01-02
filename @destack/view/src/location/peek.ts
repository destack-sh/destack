import type {
    NavigateOptions,
    Navigation,
    NavigationChange,
    NavigationEntry,
    PreviousEntry,
} from "@destack/environment/browser";
import type { ObjectReference } from "@destack/sync";
import { ObjectType } from "@destack/object";
import { ViewPath } from "@destack/package/manifest";
import { canonicalize } from "@destack/schema";
import type { View } from "../declare/view.ts";
import { FrameNavigation } from "../frame/navigation.ts";
import { ViewHost } from "../page/context.ts";
import { LOCATION_BASE } from "../declare/address.ts";
import { LocationState } from "./location.ts";

/** The parameter of a page's address with the path of the object beside the page. */
const PEEK_PARAMETER = "peek";

/** The session history of the object beside a page, in the entries of the page. */
export class PeekNavigation implements Navigation {
    /** The page's history. */
    readonly #page: Navigation;
    /** The view that shows the page and the object. */
    readonly #view: View;
    /** The path that the view's routes are below. */
    readonly #root: string;
    /** The last entry with an object beside the page. */
    #entry: NavigationEntry;

    /** Read the object beside the current page, the page itself without one. */
    constructor(page: Navigation, view: View, root: string) {
        // start at the object of the page's entry
        this.#page = page;
        this.#view = view;
        this.#root = root;
        this.#entry = this.#project(page.currentEntry) ?? page.currentEntry;
    }

    /** The current entry of the object. */
    get currentEntry(): NavigationEntry {
        this.#entry = this.#project(this.#page.currentEntry) ?? this.#entry;

        return this.#entry;
    }

    /** The path of the object beside the current page, undefined without one. */
    get path(): ViewPath | undefined {
        return PeekNavigation.path(this.#page.currentEntry.url);
    }

    /** Show an object beside the page, in a new entry for the first. */
    open(url: string, objects: Readonly<Record<string, ObjectReference>>): void {
        const isFirst = this.path === undefined;
        const state = { ...LocationState.read({ state: null }), objects };
        this.#show(this.#below(url), { history: isFirst ? "push" : "replace", state });
    }

    /** Go to another object beside the page, or move the page to a route without an object. */
    navigate(url: string, options: NavigateOptions = {}): void {
        // show another object beside the same page
        const path = this.#below(url);
        const route = this.#view.routes.find((each) => each.match(path) !== null);
        const isObject = Object.values(route?.parameters ?? {}).some(
            (parameter) => parameter instanceof ObjectType,
        );
        if (isObject) {
            this.#show(path, options);
        }
        // close the object at the page itself
        else if (path === this.#below(PeekNavigation.#closed(this.#page.currentEntry.url))) {
            this.close();
        }
        // move the page
        else {
            this.#page.navigate(url, options);
        }
    }

    /** Close the object: step back to the page without one, else replace the entry. */
    close(): void {
        PeekNavigation.close(this.#page);
    }

    /** Show the object as the whole page, in a new entry. */
    expand(): void {
        const { url, state } = this.currentEntry;
        this.#page.navigate(url, { history: "push", state });
    }

    /** Replace the state of the object in the current entry. */
    updateCurrentEntry(options: { readonly state: unknown }): void {
        const { peek: _peek, ...peek } = LocationState.parse(options.state);
        const state = { ...LocationState.read(this.#page.currentEntry), peek };
        this.#page.updateCurrentEntry({ state });
    }

    /** Load a URL as a new document. */
    assign(url: string): void {
        this.#page.assign(url);
    }

    /** Load a URL as a new document in place of the current entry. */
    replace(url: string): void {
        this.#page.replace(url);
    }

    /** Load the page again. */
    reload(): void {
        this.#page.reload();
    }

    /** Move through the page's history. */
    go(delta: number): void {
        this.#page.go(delta);
    }

    /** Whether an earlier entry of the page lies behind the current one. */
    get canGoBack(): boolean {
        return this.#page.canGoBack;
    }

    /** Whether a later entry of the page lies ahead. */
    get canGoForward(): boolean {
        return this.#page.canGoForward;
    }

    /** Go back one entry of the page. */
    back(): void {
        this.#page.back();
    }

    /** Call a listener on each change of the object until the subscription disposes. */
    on(listener: (change: NavigationChange) => void): Disposable {
        let before = canonicalize(this.currentEntry);

        return this.#page.on(({ entry, type }) => {
            // leave a change of the page alone, and one that closes the object
            const shown = this.#project(entry);
            const after = canonicalize(shown ?? null);
            if (shown !== undefined && after !== before) {
                before = after;
                listener({ entry: shown, type });
            }
        });
    }

    /** Take the person's way back in place of the history until disposed. */
    onBack(handler: () => void): Disposable {
        return this.#page.onBack(handler);
    }

    /** Whether a handler takes the person's way back. */
    get hasBackHandler(): boolean {
        return this.#page.hasBackHandler;
    }

    /** Go back as the person does. */
    goBack(): void {
        this.#page.goBack();
    }

    /** Write the entry of the object in an entry of the page, undefined without one. */
    #project(entry: NavigationEntry): NavigationEntry | undefined {
        // read the object of an address and its state
        const located = ({ url, state }: PreviousEntry): PreviousEntry | undefined => {
            const path = PeekNavigation.path(url);

            return path === undefined
                ? undefined
                : { url: this.#url(path, url), state: LocationState.read({ state }).peek };
        };
        const shown = located(entry);
        const previous = entry.previous === null ? undefined : located(entry.previous);

        return shown && { ...entry, ...shown, previous: previous ?? null };
    }

    /** Show a path beside the page. */
    #show(path: ViewPath, { history = "push", state }: NavigateOptions): void {
        // add the object to the page's address
        const { url, state: current } = this.#page.currentEntry;
        const address = new URL(url);
        address.searchParams.set(PEEK_PARAMETER, path);

        // store the object's state within the page's
        const { peek: _peek, ...peek } = LocationState.read({ state });
        this.#page.navigate(address.href, {
            history,
            state: { ...LocationState.read({ state: current }), peek },
        });
    }

    /** Write the address of a path below the view, with the host's parameters of a page. */
    #url(path: ViewPath, page: string): string {
        const address = new URL(ViewPath.join(this.#root, path), page);
        for (const [name, value] of ViewHost.parameters(new URL(page))) {
            address.searchParams.set(name, value);
        }

        return address.href;
    }

    /** Read the path below the view of an address. */
    #below(url: string): ViewPath {
        const address = new URL(url, this.#page.currentEntry.url);

        return FrameNavigation.path(address, this.#root);
    }

    /** Close the object beside a page: step back to the page, else replace its entry. */
    static close(page: Navigation): void {
        // step back to the same page
        const { url, previous, state } = page.currentEntry;
        const closed = PeekNavigation.#closed(url);
        if (previous !== null && new URL(previous.url).href === closed) {
            page.back();
        }
        // remove the object from the entry
        else {
            const { peek: _peek, ...rest } = LocationState.read({ state });
            page.navigate(closed, { history: "replace", state: rest });
        }
    }

    /** Write the address of a page without the object beside it. */
    static #closed(url: string): string {
        const address = new URL(url);
        address.searchParams.delete(PEEK_PARAMETER);

        return address.href;
    }

    /** Read the path of the object beside a page, undefined without one. */
    static path(url: string): ViewPath | undefined {
        return new URL(url, LOCATION_BASE).searchParams.get(PEEK_PARAMETER) ?? undefined;
    }
}
