import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { type DeclarationKey, DeclarationReference } from "@destack/package/declare";
import { type JsonObject, present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { type ActionRegistry, palette, useActions } from "../page/action.ts";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { ViewContext } from "../declare/context.ts";
import { ViewState } from "../declare/state.ts";
import { EnvironmentContext, useEnvironment, useMount, type ViewHost } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { useSync, type ViewSync } from "../scope/sync.ts";
import { createComponent, type JSX } from "../solid/component.ts";
import { createContext, useContext } from "../solid/context.ts";
import {
    type Accessor,
    createEffect,
    createSignal,
    onCleanup,
    onSettled,
    untrack,
} from "../solid/reactive.ts";
import { type StatusEntry, useStatuses } from "../status/status.ts";
import { Keybinding } from "@destack/object";
import { FrameChannel, type FrameHandlers } from "./channel.ts";
import { FrameNavigation } from "./navigation.ts";
import type { FrameResult } from "./method.ts";
import { type SettingPreview, useSettingPreview } from "../setting/preview.ts";
import type {
    FrameAction,
    FrameApp,
    FrameDirection,
    FrameEdge,
    FrameDocument,
    FrameLifecycle,
    FramePlacement,
    FrameToast,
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
    icon: "panel-right-open",
});

/** The shell around an app as the app sees it: what the app tells it and asks of it. */
export class Shell {
    /** The shell's origin, which serves the space's Home at its root. */
    readonly origin: string;
    /** The element holding the app. */
    readonly root: HTMLElement;
    /** The shell's key combinations, whose presses the app passes on. */
    readonly keybindings: Accessor<readonly Keybinding[]>;
    /** The app as the person's space presents it, null until the shell says. */
    readonly app: Accessor<FrameApp | null>;
    /** How present the shell shows the app. */
    readonly lifecycle: Accessor<FrameLifecycle>;
    /** The app's session history, whose entries the shell keeps. */
    readonly navigation: FrameNavigation;
    /** The channel to the shell. */
    readonly #channel: FrameChannel<"frame">;
    /** Move the app to its screen showing an object, which the outlet showing its screens gives. */
    #navigate = Promise.withResolvers<(object: ObjectReference) => void>();
    /** Remove a refused change the shell dismisses, which the app's sync gives. */
    readonly #dismiss = Promise.withResolvers<(id: string) => Promise<void>>();

    /** Open the channel to the shell until the signal aborts, the shell keeping the entries. */
    constructor(
        host: ViewHost,
        context: Pick<ViewContext, "root">,
        actions: ActionRegistry,
        preview: SettingPreview,
        environment: Pick<BrowserEnvironment, "navigation">,
        signal: AbortSignal,
    ) {
        // follow the shell's keybindings, lifecycle and app
        this.origin = host.origin;
        this.root = host.kind === "frame" ? document.body : host.element;
        const [keybindings, setKeybindings] = createSignal<readonly Keybinding[]>([], {
            ownedWrite: true,
            name: "shell keybindings",
        });
        const [lifecycle, setLifecycle] = createSignal<FrameLifecycle>("active", {
            ownedWrite: true,
            name: "shell lifecycle",
        });
        const [app, setApp] = createSignal<FrameApp | null>(null, {
            ownedWrite: true,
            name: "shell app",
        });
        this.keybindings = keybindings;
        this.lifecycle = lifecycle;
        this.app = app;

        // answer the shell's calls: move, run actions, take focus, follow its keybindings, lifecycle and previews
        const handlers: FrameHandlers<"frame"> = {
            "app.set": (shown) => void setApp(shown),
            "keybindings.forward": ({ keybindings: forwarded }) => void setKeybindings(forwarded),
            "navigation.entry": (entry) => this.navigation.show(entry),
            "object.show": async ({ object }) => {
                // move through the outlet showing the app's screens, once it shows
                const navigate = await this.#navigate.promise;
                navigate(object);

                return null;
            },
            "action.prompt": async (question) => await actions.ask(question),
            "action.run": ({ action, input }) => {
                // start it with its input where the person last was, the app telling them where it fails
                actions.start(actions.require(action), actions.last(), input);

                return null;
            },
            "focus.enter": ({ edge }) => this.#enter(edge),
            "lifecycle.set": ({ state }) => void setLifecycle(state),
            "setting.preview": ({ values }) => preview.replace(values),
            "sync.dismiss": async ({ id }) => {
                // dismiss through the app's sync, once it follows
                const dismiss = await this.#dismiss.promise;
                await dismiss(id);

                return null;
            },
        };

        // open the channel
        this.#channel =
            host.kind === "frame"
                ? FrameChannel.open(host.origin, handlers, signal)
                : new FrameChannel(host.port, handlers, signal);

        // start the app's entries at its page's first address, asking the shell for each move
        const first = host.kind === "frame" ? environment.navigation.currentEntry.url : host.url;
        this.navigation = new FrameNavigation(
            first,
            { root: context.root },
            {
                navigate: (path, history, state) =>
                    this.#channel.notify("navigation.navigate", { path, history, state }),
                traverse: (delta) => this.#channel.notify("navigation.traverse", { delta }),
            },
            environment.navigation,
        );

        // prompt where the person works from a panel, whose dialogs stay out of its column
        if (host.panel !== null) {
            const stop = actions.prompt(async (question) => {
                const answer = await this.#channel.request("action.prompt", {
                    action: question.action.reference,
                    values: question.values,
                    asked: question.asked.map((input) => input.name),
                    isAgain: question.isAgain,
                });

                return answer ?? undefined;
            });
            signal.addEventListener("abort", stop, { once: true });
        }

        // open the one object the person is on beside, keeping focus where it is, until the signal aborts
        const stop = actions.handle(peek, {
            isEnabled: (element) => actions.selection(element).length === 1,
            run: ({ element }) => {
                const [object] = actions.selection(element);
                this.open(present(object, "the selected object"), "besideBackground");
            },
        });
        signal.addEventListener("abort", stop, { once: true });

        // open the shell's palette over the app
        const unhandle = actions.handle(palette, { run: () => this.run(palette.reference, {}) });
        signal.addEventListener("abort", unhandle, { once: true });

        // run the shell's keybindings after the app's own
        actions.forward(
            keybindings,
            (keybinding) => this.run(keybinding.action, keybinding.input),
            signal,
        );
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

    /** Tell the shell what the app shows. */
    describe(document: FrameDocument): void {
        this.#channel.notify("document.set", document);
    }

    /** Ask the shell to open an object the app does not show, in its own app. */
    open(object: ObjectReference, placement: FramePlacement): void {
        this.#channel.notify("object.open", { object, placement });
    }

    /** Tell the shell the actions the app runs where the person is. */
    list(actions: readonly FrameAction[]): void {
        this.#channel.notify("actions.set", { actions: [...actions] });
    }

    /** Start an action of the shell with some input, where the person is. */
    run(action: DeclarationReference, input: JsonObject): void {
        this.#channel
            .request("action.run", { action, input })
            .catch((error: unknown) => globalThis.reportError(error));
    }

    /** Move focus out of the app into the shell. */
    blur(direction: FrameDirection): void {
        this.#channel.notify("focus.leave", { direction });
    }

    /** Read the shell's actions where the person is, and the objects they selected there. */
    async actions(): Promise<FrameResult<"actions.read">> {
        return await this.#channel.request("actions.read", {});
    }

    /** Ask the shell to start one of its actions where the person is. */
    start(action: DeclarationReference): void {
        this.#channel.notify("action.start", { action });
    }

    /** Ask the shell to close the app. */
    close(): void {
        this.#channel.notify("frame.close", {});
    }

    /** Tell the shell the app's first render settled. */
    showContent(): void {
        this.#channel.notify("content.show", {});
    }

    /** Tell the shell the height of the app's content. */
    resize(height: number): void {
        this.#channel.notify("size.set", { height });
    }

    /** Show a status of the app in the shell's status bar. */
    show(entry: StatusEntry): void {
        this.#channel.notify("status.show", entry);
    }

    /** Stop showing a status of the app. */
    hide(status: DeclarationReference): void {
        this.#channel.notify("status.hide", { status });
    }

    /** Show a toast of the app where the person is, in the place of one with the same id. */
    toast(toast: FrameToast): void {
        this.#channel.notify("toast.show", toast);
    }

    /** Dismiss a toast of the app. */
    dismiss(id: string): void {
        this.#channel.notify("toast.dismiss", { id });
    }

    /** Tell the shell each sync of the app, and dismiss what it dismisses. */
    sync(sync: ViewSync): void {
        // tell each change
        createEffect(sync.sync, (state) => this.#channel.notify("sync.set", state));

        // dismiss through it from now
        this.#dismiss.resolve(sync.dismiss);
    }

    /** List the app's visible elements a person tabs to, in order. */
    tabbable(): HTMLElement[] {
        return [...this.root.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) =>
            element.checkVisibility({ visibilityProperty: true }),
        );
    }

    /** Focus the app's first or last element a person tabs to. */
    #enter(edge: FrameEdge): void {
        // focus the element at the edge, else the page itself
        const tabbable = this.tabbable();
        const element = edge === "first" ? tabbable.at(0) : tabbable.at(-1);
        if (element === undefined) {
            window.focus();
        } else {
            element.focus();
        }
    }
}

/** The shell around the framed app, null for an app no shell frames. */
export const ShellContext = createContext<Shell | null>(null);

/** Read the shell around the framed app, null for an app no shell frames. */
export function useShell(): Shell | null {
    return useContext(ShellContext);
}

/** Read the page hosting the view, the same on the server and in the browser, null for none. */
export function useHost(): ViewHost | null {
    return untrack(useMount()).host;
}

/** Connect an app to its shell, telling it the app's statuses, sync, actions and size. */
export function ShellRoot(properties: {
    /** The page hosting the app. */
    readonly host: ViewHost;
    /** The app's components. */
    readonly children: JSX.Element;
}): JSX.Element {
    // open the channel until the app goes
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const { signal } = closing;
    const { host } = properties;
    const environment = useEnvironment();
    const context = untrack(useMount()).context;
    const shell = new Shell(host, context, useActions(), useSettingPreview(), environment, signal);

    // connect the app to its shell, showing it once its first render settles
    connect(shell, host, signal);
    onSettled(() => shell.showContent());

    // give the app the shell's navigation, which keeps its entries
    return createComponent(ShellContext, {
        value: shell,
        get children() {
            return createComponent(EnvironmentContext, {
                value: { ...environment, navigation: shell.navigation },
                get children() {
                    return properties.children;
                },
            });
        },
    });
}

/** Tell a shell the app's statuses, sync, actions, focus and height until the signal aborts. */
function connect(shell: Shell, host: ViewHost, signal: AbortSignal): void {
    // read the app's statuses, actions, localization and sync
    const statuses = useStatuses();
    const actions = useActions();
    const localization = useLocale();
    const sync = useSync();

    // show each changed status and hide each gone one
    let shown = new Map<DeclarationKey, StatusEntry>();
    createEffect(
        () => statuses.entries(),
        (entries) => {
            // show the new and changed ones
            const next = new Map(
                entries.map((entry) => [DeclarationReference.key(entry.status), entry]),
            );
            for (const [key, entry] of next) {
                if (shown.get(key) !== entry) {
                    shell.show(entry);
                }
            }

            // hide the gone ones
            for (const [key, entry] of shown) {
                if (!next.has(key)) {
                    shell.hide(entry.status);
                }
            }
            shown = next;
        },
    );

    // tell each change of the sync, and dismiss what the shell dismisses
    shell.sync(sync);

    // list the actions where the person is, leaving out the palette itself
    createEffect(
        () =>
            actions
                .actions(actions.last())
                .filter((action) => action !== palette)
                .map((action) => ({
                    action: action.reference,
                    title: localization().render(action.title),
                    icon: action.icon ?? null,
                    shortcut: actions.shortcut(action) ?? null,
                })),
        {
            effect: (listed) => shell.list(listed),
            error: (error) => {
                ViewState.report(error);
            },
        },
    );

    // tell a framing shell about focus and height
    if (host.kind === "frame") {
        // hand it focus as Tab leaves the last element, or Shift+Tab the first
        document.addEventListener(
            "keydown",
            (event) => {
                const tabbable = event.key === "Tab" ? shell.tabbable() : [];
                const edge = event.shiftKey ? tabbable.at(0) : tabbable.at(-1);
                if (edge !== undefined && document.activeElement === edge) {
                    event.preventDefault();
                    shell.blur(event.shiftKey ? "backward" : "forward");
                }
            },
            { capture: true, signal },
        );

        // tell it the content's height as it changes
        const observer = new ResizeObserver(() =>
            shell.resize(document.documentElement.scrollHeight),
        );
        observer.observe(document.documentElement);
        signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    }
}
