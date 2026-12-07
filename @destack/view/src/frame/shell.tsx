import { type KeyPress, Shortcut, t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { type DeclarationKey, DeclarationReference } from "@destack/package/declare";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { type ActionRegistry, useActions } from "../page/action.ts";
import { useLocale } from "../page/locale.ts";
import { useSync } from "../scope/sync.ts";
import { createComponent, type JSX } from "../solid/component.ts";
import { createContext, useContext } from "../solid/context.ts";
import { type Accessor, createEffect, createSignal, onCleanup } from "../solid/reactive.ts";
import { StatusContext, type StatusItem } from "../status/status.ts";
import { FrameChannel } from "./channel.ts";
import type {
    FrameAction,
    FrameDirection,
    FrameEdge,
    FrameDocument,
    FrameLifecycle,
    FrameLocation,
    FrameSync,
    FrameTarget,
} from "./method.ts";

/** The elements a person tabs to, as the browser's sequential focus navigation takes them. */
const TABBABLE = [
    "iframe",
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled]):not([type='hidden'])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[contenteditable='true']",
    "[tabindex]:not([tabindex='-1'])",
].join(", ");

/** Open the one object the person is on in the shell's peek, beside the app. */
export const peek = defineAction({
    name: "peek",
    title: t.context("action")`Open in Peek`,
});

/** The shell around a framed app as the app sees it: what the app tells it and asks of it. */
export class Shell {
    /** The shell's origin, which serves the space's Home at its root. */
    readonly origin: string;
    /** The key combinations the shell handles, which the app passes on. */
    readonly keys: Accessor<readonly Shortcut[]>;
    /** How present the shell shows the app. */
    readonly lifecycle: Accessor<FrameLifecycle>;
    /** The channel to the shell. */
    readonly #channel: FrameChannel<"frame">;
    /** Move the app to its screen showing an object, which the outlet showing its screens gives. */
    #navigate = Promise.withResolvers<(object: ObjectReference) => void>();

    /** Open the channel to the shell at its origin until the signal aborts. */
    constructor(origin: string, actions: ActionRegistry, signal: AbortSignal) {
        // follow the shell's keys and lifecycle
        this.origin = origin;
        const [keys, setKeys] = createSignal<readonly Shortcut[]>([], { ownedWrite: true });
        const [lifecycle, setLifecycle] = createSignal<FrameLifecycle>("active", {
            ownedWrite: true,
        });
        this.keys = keys;
        this.lifecycle = lifecycle;

        // answer the shell's calls: move, run actions, take focus, and follow its keys and lifecycle
        this.#channel = FrameChannel.open(
            origin,
            {
                "keys.set": ({ keys: handled }) => void setKeys(handled),
                "location.navigate": async ({ object }) => {
                    // move through the outlet showing the app's screens, once it shows
                    const navigate = await this.#navigate.promise;
                    navigate(object);

                    return null;
                },
                "action.run": ({ action }) => {
                    // refuse an action the app does not handle
                    const found = actions.find(action);
                    if (found === undefined) {
                        const key = DeclarationReference.key(action);
                        throw new TypeError(`action '${key}' is missing`);
                    }

                    // start it where the person last was, the app telling them where it fails
                    actions.start(found, actions.last());

                    return null;
                },
                "focus.enter": ({ edge }) => Shell.#enter(edge),
                "lifecycle.set": ({ state }) => void setLifecycle(state),
            },
            signal,
        );

        // open the one object the person is on in the shell's peek, until the signal aborts
        const stop = actions.handle(peek, {
            isEnabled: (element) => actions.selection(element).length === 1,
            run: ({ element }) => {
                const [object] = actions.selection(element);
                this.open(present(object, "the selected object"), "peek");
            },
        });
        signal.addEventListener("abort", stop, { once: true });
    }

    /** Move the app for the shell, as the outlet showing its screens does, until stopped. */
    route(navigate: (object: ObjectReference) => void): () => void {
        // move through it from now, the moves waiting for an outlet first
        const routed = this.#navigate;
        routed.resolve(navigate);

        return () => {
            // let later moves wait for the next outlet
            if (this.#navigate === routed) {
                this.#navigate = Promise.withResolvers();
            }
        };
    }

    /** Tell the shell where the app is. */
    locate(location: FrameLocation): void {
        this.#channel.notify("location.set", location);
    }

    /** Tell the shell what the app shows. */
    describe(document: FrameDocument): void {
        this.#channel.notify("document.set", document);
    }

    /** Ask the shell to open an object the app does not show, in its own app. */
    open(object: ObjectReference, target: FrameTarget): void {
        this.#channel.notify("object.open", { object, target });
    }

    /** Tell the shell the actions the app runs where the person is. */
    list(actions: readonly FrameAction[]): void {
        this.#channel.notify("actions.set", { actions: [...actions] });
    }

    /** Pass a key press on to the shell. */
    press(press: KeyPress): void {
        this.#channel.notify("key.press", press);
    }

    /** Move focus out of the app into the shell. */
    blur(direction: FrameDirection): void {
        this.#channel.notify("focus.leave", { direction });
    }

    /** Tell the shell the height of the app's content. */
    resize(height: number): void {
        this.#channel.notify("size.set", { height });
    }

    /** Show a status of the app in the shell's status bar. */
    show(item: StatusItem): void {
        this.#channel.notify("status.show", item);
    }

    /** Stop showing a status of the app. */
    hide(status: DeclarationReference): void {
        this.#channel.notify("status.hide", { status });
    }

    /** Tell the shell the app's sync. */
    sync(sync: FrameSync): void {
        this.#channel.notify("sync.set", sync);
    }

    /** Focus the page's first or last element a person tabs to. */
    static #enter(edge: FrameEdge): void {
        // focus the element at the edge, else the page itself
        const tabbable = Shell.tabbable();
        const element = edge === "first" ? tabbable.at(0) : tabbable.at(-1);
        if (element === undefined) {
            window.focus();
        } else {
            element.focus();
        }
    }

    /** List the page's visible elements a person tabs to, in order. */
    static tabbable(): HTMLElement[] {
        return [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) =>
            element.checkVisibility({ visibilityProperty: true }),
        );
    }
}

/** The shell around the framed app, null for an app no shell frames. */
export const ShellContext = createContext<Shell | null>(null);

/** Read the shell around the framed app, null for an app no shell frames. */
export function useShell(): Shell | null {
    return useContext(ShellContext);
}

/** Connect a framed app to its shell, telling it the app's statuses, sync, actions and size. */
export function ShellRoot(properties: {
    /** The origin of the shell framing the app. */
    readonly origin: string;
    /** The app's components. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read the app's statuses, sync, actions and localization
    const statuses = present(useContext(StatusContext), "the statuses of a mounted view");
    const sync = useSync();
    const actions = useActions();
    const localization = useLocale();
    const isCommand = Shortcut.isCommand(navigator.userAgent);

    // open the channel until the app goes
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const { signal } = closing;
    const shell = new Shell(properties.origin, actions, signal);

    // show each changed status and hide each gone one
    let shown = new Map<DeclarationKey, StatusItem>();
    createEffect(
        () => statuses.items(),
        (items) => {
            // show the new and changed ones
            const next = new Map(
                items.map((item) => [DeclarationReference.key(item.status), item]),
            );
            for (const [key, item] of next) {
                if (shown.get(key) !== item) {
                    shell.show(item);
                }
            }

            // hide the gone ones
            for (const [key, item] of shown) {
                if (!next.has(key)) {
                    shell.hide(item.status);
                }
            }
            shown = next;
        },
    );

    // tell each change of the sync
    createEffect(
        () => ({ connection: sync.connection(), waiting: sync.waiting() }),
        (state) => shell.sync(state),
    );

    // tell the actions where the person is, as the palette lists them
    createEffect(
        () =>
            actions.actions(actions.last()).map((action) => ({
                action: action.reference,
                title: localization.render(action.title),
                icon: action.icon ?? null,
                shortcut: actions.shortcut(action, isCommand) ?? null,
            })),
        (listed) => shell.list(listed),
    );

    // pass on the shell's keys, and move focus out past the page's edges
    document.addEventListener(
        "keydown",
        (event) => {
            // read whether the shell handles the press and the app binds it nowhere
            const isMatch = (key: Shortcut) => Shortcut.matches(key, event, isCommand);
            const isOwn = actions
                .actions(actions.last())
                .some((action) =>
                    actions.keybindings(action, isCommand).some(({ key }) => isMatch(key)),
                );
            const tabbable = event.key === "Tab" ? Shell.tabbable() : [];
            const edge = event.shiftKey ? tabbable.at(0) : tabbable.at(-1);

            // pass the press on to the shell
            if (!isOwn && shell.keys().some(isMatch)) {
                event.preventDefault();
                event.stopPropagation();
                const { key, code, altKey, ctrlKey, metaKey, shiftKey } = event;
                shell.press({ key, code, altKey, ctrlKey, metaKey, shiftKey });
            }
            // move focus to the shell when Tab leaves the last element, or Shift+Tab the first
            else if (edge !== undefined && document.activeElement === edge) {
                event.preventDefault();
                shell.blur(event.shiftKey ? "backward" : "forward");
            }
        },
        { capture: true, signal },
    );

    // tell the height of the content as it changes
    const observer = new ResizeObserver(() => shell.resize(document.documentElement.scrollHeight));
    observer.observe(document.documentElement);
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });

    return createComponent(ShellContext, {
        value: shell,
        get children() {
            return properties.children;
        },
    });
}
