import { afterAll, beforeEach } from "@destack/test";
import { EventTarget, Window } from "happy-dom";

/** The page globals that replace the runtime's: the navigator and the event classes. */
const PAGE_GLOBAL = /^(navigator|EventTarget|\w*Event)$/u;

/** A happy-dom window whose globals stand in for the runtime's while open, one page load each. */
export class TestWindow {
    /** The window. */
    readonly #window: Window;
    /** The globals the runtime lacked, which closing deletes. */
    readonly #added: readonly string[];
    /** The runtime's globals the window replaced, which closing restores. */
    readonly #replaced: ReadonlyMap<string, unknown>;

    /** Make a window from its open state. */
    private constructor(
        window: Window,
        added: readonly string[],
        replaced: ReadonlyMap<string, unknown>,
    ) {
        this.#window = window;
        this.#added = added;
        this.#replaced = replaced;
    }

    /** Open a window over the global object, giving iframes windows as browsers do. */
    static open(): TestWindow {
        // open the window at the page's origin, its stylesheets loaded without the network
        const window = new Window({
            url: "http://localhost/",
            settings: {
                enableIframePageLoading: true,
                handleDisabledFileLoadingAsSuccess: true,
            },
        });

        // add the HTML doctype, and derive the mode from the doctype as browsers do
        const { document } = window;
        document.insertBefore(
            document.implementation.createDocumentType("html", "", ""),
            document.documentElement,
        );
        Object.defineProperty(document, "compatMode", {
            get: () => (document.doctype === null ? "BackCompat" : "CSS1Compat"),
            configurable: true,
        });

        // give the document the CSS Font Loading API's set of faces, empty as the page declares none
        if (!("fonts" in window.document)) {
            Object.defineProperty(window.document, "fonts", {
                value: new Set(),
                configurable: true,
            });
        }

        // copy the window's globals over the runtime's, noting what to restore
        const added: string[] = [];
        const replaced = new Map<string, unknown>();
        for (const key of Object.getOwnPropertyNames(window)) {
            // keep the runtime's global, but for the page's own, as one event family dispatches only its own
            if (!PAGE_GLOBAL.test(key) && key in globalThis) {
                continue;
            }

            // remember what to restore and bind functions to the window
            if (key in globalThis) {
                replaced.set(key, Reflect.get(globalThis, key));
            } else {
                added.push(key);
            }

            // take happy-dom's event target, which every node extends, over the window's own copy
            const value: unknown = key === "EventTarget" ? EventTarget : Reflect.get(window, key);
            const isFunction = typeof value === "function" && !/^[A-Z]/u.test(key);
            Reflect.set(globalThis, key, isFunction ? value.bind(window) : value);
        }

        return new TestWindow(window, added, replaced);
    }

    /** Restore the runtime's globals and close the window. */
    async close(): Promise<void> {
        // restore the runtime's globals
        for (const key of this.#added) {
            Reflect.deleteProperty(globalThis, key);
        }
        for (const [key, value] of this.#replaced) {
            Reflect.set(globalThis, key, value);
        }

        await this.#window.happyDOM.close();
    }
}

/** The open window, one for the file's imports and then one for each test. */
let current = TestWindow.open();

// open a fresh window before each test, as each test loads its own page
beforeEach(async () => {
    await current.close();
    current = TestWindow.open();
});

// close the last window once the file finishes
afterAll(async () => {
    await current.close();
});
