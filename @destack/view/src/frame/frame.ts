import { Failure } from "@destack/error";
import type { DeclarationReference } from "@destack/package/declare";
import { t } from "@destack/locale";
import type { ViewPanel, ViewPath } from "@destack/package/manifest";
import { ObjectReference } from "@destack/sync";
import { canonicalize, type JsonObject, type JsonValue, present } from "@destack/schema";
import { createContext, useContext } from "../solid/context.ts";
import {
    type Accessor,
    createEffect,
    createMemo,
    createRoot,
    createSignal,
    getOwner,
    runWithOwner,
    untrack,
    until,
} from "../solid/reactive.ts";
import { useObjectAppearance } from "../scope/appearance.ts";
import type { ActionAnswer, ActionRegistry } from "../page/action.ts";
import { StatusRegistry, type StatusEntry } from "../status/status.ts";
import type { SettingPreview } from "../setting/preview.ts";
import type { PageWindow, WindowSize } from "../page/window.ts";
import { type Choice, type Keybinding, ObjectSync } from "@destack/object";
import { MenuChoice } from "../page/menu.ts";
import type { LocationChange, LocationState } from "../location/location.ts";
import type { Log } from "@destack/telemetry";
import type { ActionEntry } from "../palette/entry.ts";
import { FrameChannel, type FrameHandlers } from "./channel.ts";
import { FrameMenu } from "./menu.ts";
import type { PageHead } from "../declare/render.ts";
import { ViewState } from "../declare/state.ts";
import type {
    FrameApp,
    FrameDirection,
    FrameDocument,
    FrameEntry,
    FrameResult,
    FrameEdge,
    FrameLifecycle,
    FrameSync,
    FramePlacement,
    HeaderInset,
    FrameQuestion,
    FrameLocation,
    FrameRect,
    FrameToast,
} from "./method.ts";
import { HEADER_INSET } from "./method.ts";
import type { FrameBadge } from "./badge.ts";

/** The inspector every app's frame draws at the end, shown while its tab inspects objects. */
export const INSPECTOR: ViewPanel = {
    name: "inspector",
    title: t.context("title")`Inspector`,
    region: "end",
};

/** What a shell does for a framed app: move its entries, open objects, handle keys and focus. */
export interface FrameShell {
    /** Move the app's entries to a path below its view, adding or replacing an entry. */
    readonly navigate: (
        path: ViewPath,
        history: "push" | "replace",
        state: LocationState | null,
    ) => void;
    /** Replace fields of the state of the entry with a key, nothing for another entry. */
    readonly update: (key: string, change: LocationChange) => void;
    /** Step through the app's entries by a number at once, back for a negative one. */
    readonly traverse: (delta: number) => void;
    /** Leave the app for a URL, in a new or the current entry. */
    readonly leave: (url: string, history: "push" | "replace") => void;
    /** Open an object the app does not show, in its own app. */
    readonly open: (object: ObjectReference, placement: FramePlacement) => void;
    /** Show a location of an app, such as another app's list. */
    readonly show: (location: FrameLocation, placement: FramePlacement) => void;
    /** Start an action of the shell with some input where the person is, as the app asks. */
    readonly run: (action: DeclarationReference, input: JsonObject) => void;
    /** Take focus as it leaves the app. */
    readonly blur: (direction: FrameDirection) => void;
    /** Prompt the person for an action's inputs where they work, null once they cancel. */
    readonly prompt: (question: FrameQuestion) => Promise<ActionAnswer | null>;
    /** Read the shell's actions where the person is, and the objects they selected there. */
    readonly actions: () => Promise<FrameResult<"actions.read">>;
    /** Read the principals the person may mention. */
    readonly principals: () => Promise<readonly Choice[]>;
    /** Show a toast of the app where the person is, its button running an action in the app. */
    readonly toast: (toast: FrameToast, run: (action: DeclarationReference) => void) => void;
    /** Dismiss a toast of the app. */
    readonly dismiss: (id: string) => void;
    /** Start an action of the shell where the person is, once the app closes. */
    readonly start: (action: DeclarationReference) => void;
    /** Close the app. */
    readonly close: () => void;
    /** Take the keys typed in the app after it opened the palette. */
    readonly type: (text: string) => void;
}

/** How a page shows an app: in an iframe or mounted. */
export type FrameKind = "frame" | "mount";

/** A framed app as its shell sees it: what it shows and runs, and its status. */
export class Frame {
    /** What the app shows, null until it says. */
    readonly document: Accessor<FrameDocument | null>;
    /** The actions the app runs where the person is. */
    readonly actions: Accessor<readonly ActionEntry[]>;
    /** The app's statuses, in the order they first showed, each action running in the app. */
    readonly statuses = new StatusRegistry((action, input) => {
        this.run(action, input).catch((error: unknown) => globalThis.reportError(error));
    });
    /** The app's sync, connecting until it sets its own. */
    readonly sync: Accessor<FrameSync>;
    /** The height of the app's content, null until it says. */
    readonly size: Accessor<number | null>;
    /** Why the app failed to load, connect, attach or render, null once a channel opens. */
    readonly failure: Accessor<Failure | null>;
    /** How the page shows the app, null before it opens. */
    readonly kind: Accessor<FrameKind | null>;
    /** How often the person asked to load the app again. */
    readonly retries: Accessor<number>;
    /** Whether the app painted its first content since it last opened a channel. */
    readonly isShown: Accessor<boolean>;
    /** Whether a dialog or sheet of the app covers it. */
    readonly isCovered: Accessor<boolean>;
    /** The menu the app opened over the window, null while none is open. */
    readonly menu: Accessor<FrameMenu | null>;
    /** What the shell does for the app. */
    readonly #shell: FrameShell;
    /** Set what the app says of itself. */
    readonly #set: {
        readonly document: (document: FrameDocument | null) => void;
        readonly actions: (actions: readonly ActionEntry[]) => void;
        readonly sync: (sync: FrameSync) => void;
        readonly size: (height: number | null) => void;
        readonly failure: (failure: Failure | null) => void;
        readonly kind: (kind: FrameKind | null) => void;
        readonly retries: (retries: number) => void;
        readonly isShown: (isShown: boolean) => void;
        readonly isCovered: (isCovered: boolean) => void;
        readonly menu: (menu: FrameMenu | null) => void;
    };
    /** The app as the person's space presents it, sent to each new channel once set. */
    #app: FrameApp | null = null;
    /** The badges on the app's objects by identifier, sent to each new channel. */
    #badges: Readonly<Record<string, FrameBadge>> = {};
    /** How present the shell shows the app, sent to each new channel. */
    #lifecycle: FrameLifecycle = "active";
    /** The room the shell's controls take from the app's header, sent to each new channel. */
    #headerInset: HeaderInset = { start: 0, end: 0 };
    /** Whether the app is mounted in the page, whose element styles it. */
    #isMounted = false;
    /** The shell's keybindings, sent to each new channel. */
    #keybindings: readonly Keybinding[] = [];
    /** The setting values the shell previews, which the app shows once it opens a channel. */
    #preview: Readonly<Record<string, JsonValue>> = {};
    /** The size class of the window around the shell, sent to each new channel. */
    #windowSize: WindowSize = "expanded";
    /** The room a home indicator takes at the bottom of the screen, in CSS pixels. */
    #windowBottom = 0;
    /** Whether the inspector is open. */
    #isInspecting = false;
    /** The entry the shell shows the app at, sent to each new channel, none before the first. */
    #entry: FrameEntry | undefined;
    /** The element framing the app, none before it attaches. */
    #element: HTMLElement | undefined;
    /** The channel the app opened last, awaited by requests. */
    #channel = Promise.withResolvers<FrameChannel<"shell">>();
    /** The log of the app's open channel. */
    #log: Log | null = null;
    /** The owner the frame is created under, which follows the objects the app shows. */
    readonly #owner = getOwner();
    /** What ends the following of each object the app shows, by key. */
    readonly #followed = new Map<string, () => void>();
    /** Whether the app opened a channel since it last loaded. */
    #isOpen = false;
    /** The edge the focus enters the app at once it shows, none while nothing waits. */
    #entering: FrameEdge | null = null;

    /** Create the frame of an app that opened no channel yet. */
    constructor(shell: FrameShell) {
        // know nothing of the app until it says, connecting and active
        this.#shell = shell;
        const [document, setDocument] = createSignal<FrameDocument | null>(
            null,
            frameSignal("document"),
        );
        const [actions, setActions] = createSignal<readonly ActionEntry[]>(
            [],
            frameSignal("actions"),
        );
        const [sync, setSync] = createSignal<FrameSync>(ObjectSync.connecting, frameSignal("sync"));
        const [size, setSize] = createSignal<number | null>(null, frameSignal("size"));
        const [failure, setFailure] = createSignal<Failure | null>(null, frameSignal("failure"));
        const [kind, setKind] = createSignal<FrameKind | null>(null, frameSignal("kind"));
        const [retries, setRetries] = createSignal(0, frameSignal("retries"));
        const [isShown, setShown] = createSignal(false, frameSignal("isShown"));
        const [isCovered, setCovered] = createSignal(false, frameSignal("isCovered"));
        const [menu, setMenu] = createSignal<FrameMenu | null>(null, frameSignal("menu"));
        this.document = document;
        this.actions = actions;
        this.sync = sync;
        this.size = size;
        this.failure = failure;
        this.kind = kind;
        this.retries = retries;
        this.isShown = isShown;
        this.isCovered = isCovered;
        this.menu = menu;
        this.#set = {
            document: (next) => void setDocument(next),
            actions: (next) => void setActions(next),
            sync: (next) => void setSync(next),
            size: (next) => void setSize(next),
            failure: (next) => void setFailure(next),
            kind: (next) => void setKind(next),
            retries: (next) => void setRetries(next),
            isShown: (next) => void setShown(next),
            isCovered: (next) => void setCovered(next),
            menu: (next) => void setMenu(next),
        };
    }

    /** Accept each channel of a framed app until the signal aborts, logging each one's steps. */
    attach(element: HTMLIFrameElement, signal: AbortSignal, log: Log): void {
        this.#element = element;
        this.#isMounted = false;
        FrameChannel.accept(
            element,
            this.#handlers(log),
            signal,
            (channel) => this.#open(channel, log),
            (error) => this.fail(ViewState.report(error), log),
        );
    }

    /** Read the element framing the app, null before it attaches. */
    get element(): HTMLElement | null {
        return this.#element ?? null;
    }

    /** Follow a mounted app in its element on a port until the signal aborts. */
    connect(port: MessagePort, element: HTMLElement, signal: AbortSignal, log: Log): void {
        // lay out the app's header in its element, then follow the app
        this.#element = element;
        this.#isMounted = true;
        this.#layHeader();
        this.#open(new FrameChannel(port, this.#handlers(log), signal), log);
    }

    /** Follow what the app says on its channel. */
    #handlers(log: Log): FrameHandlers<"shell"> {
        return {
            "navigation.navigate": ({ path, history, state }) =>
                this.#shell.navigate(path, history, state),
            "navigation.update": ({ key, change }) => {
                this.#shell.update(key, change);

                return null;
            },
            "navigation.traverse": ({ delta }) => this.#shell.traverse(delta),
            "navigation.leave": ({ url, history }) => this.#shell.leave(url, history),
            "document.set": (document: FrameDocument) => this.#set.document(document),
            "actions.set": ({ actions }: { readonly actions: readonly ActionEntry[] }) =>
                this.#set.actions(actions),
            "object.open": (opened: {
                readonly object: ObjectReference;
                readonly placement: FramePlacement;
            }) => this.#shell.open(opened.object, opened.placement),
            "location.show": ({ location, placement }) => this.#shell.show(location, placement),
            "action.run": ({
                action,
                input,
            }: {
                readonly action: DeclarationReference;
                readonly input: JsonObject;
            }) => {
                // start it in the shell
                this.#shell.run(action, input);

                return null;
            },
            "keys.forward": ({ text }: { readonly text: string }) => this.#shell.type(text),
            "keys.escape": () => {
                // press it on the app's element, as if the focus were there
                this.#element?.dispatchEvent(
                    new KeyboardEvent("keydown", {
                        key: "Escape",
                        bubbles: true,
                        cancelable: true,
                    }),
                );
            },
            "focus.leave": ({ direction }: { readonly direction: FrameDirection }) =>
                this.#shell.blur(direction),
            "cover.set": ({ isCovered }: { readonly isCovered: boolean }) =>
                this.#set.isCovered(isCovered),
            "size.set": ({ height }: { readonly height: number }) => this.#set.size(height),
            "status.show": (entry: StatusEntry) => this.statuses.show(entry),
            "status.hide": ({ status }: { readonly status: DeclarationReference }) =>
                this.statuses.hide(status),
            "sync.set": (sync: FrameSync) => this.#set.sync(sync),
            "toast.show": (toast: FrameToast) =>
                this.#shell.toast(toast, (action) => {
                    this.run(action, {}).catch((error: unknown) => globalThis.reportError(error));
                }),
            "toast.dismiss": ({ id }: { readonly id: string }) => this.#shell.dismiss(id),
            "content.show": () => {
                // show the app, and log it
                this.#set.isShown(true);
                log.info("destack.frame.shown", this.#attributes());

                // enter the app at the edge the focus waits at
                const edge = this.#entering;
                this.#entering = null;
                if (edge !== null) {
                    this.#enter(edge);
                }
            },
            "failure.show": (failure: Failure) => this.fail(failure, log),
            "action.prompt": (question: FrameQuestion) =>
                this.#shell.prompt({
                    ...question,
                    anchor: question.anchor === null ? null : this.#toWindow(question.anchor),
                }),
            "actions.read": async () => await this.#shell.actions(),
            "principals.read": async () => ({
                principals: (await this.#shell.principals()).map((each) =>
                    MenuChoice.of(each, null),
                ),
            }),
            "appearance.follow": ({ object }) => this.#follow(object),
            "appearance.unfollow": ({ object }) => this.#unfollow(object),
            "action.start": ({ action }: { readonly action: DeclarationReference }) =>
                this.#shell.start(action),
            "frame.close": () => this.#shell.close(),
            "overlay.show": async ({ anchor, overlay }) => {
                // close the menu before, as an app has one menu at a time
                const channel = await this.#channel.promise;
                untrack(this.menu)?.close();

                // draw the menu at the box in the window until the person closes it
                const closed = Promise.withResolvers<null>();
                const menu = new FrameMenu(this.#toWindow(anchor), overlay.entries, channel, () => {
                    // return focus to the app while no later menu replaced it
                    if (untrack(this.menu) === menu) {
                        this.#set.menu(null);
                        this.#element?.focus();
                    }
                    closed.resolve(null);
                });
                this.#set.menu(menu);

                return await closed.promise;
            },
            // ignore what the app sends a menu that closed meanwhile
            "overlay.set": ({ overlay }) => untrack(this.menu)?.set(overlay.entries),
            "menu.input": ({ action, choices, values }) =>
                untrack(this.menu)?.input(action, { choices, values }),
        };
    }

    /** Move a box from the app's viewport into the window's. */
    #toWindow(anchor: FrameRect): FrameRect {
        // offset a framed document by its element's content box
        const element = present(this.#element, "the element of an app opening a menu");
        if (!(element instanceof HTMLIFrameElement)) {
            return anchor;
        }
        const box = element.getBoundingClientRect();

        return {
            ...anchor,
            x: anchor.x + box.left + element.clientLeft,
            y: anchor.y + box.top + element.clientTop,
        };
    }

    /** Move a box from the window's viewport into the app's. */
    #toApp(anchor: FrameRect): FrameRect {
        // offset a framed document by its element's content box
        const element = present(this.#element, "the element of an app asked to prompt");
        if (!(element instanceof HTMLIFrameElement)) {
            return anchor;
        }
        const box = element.getBoundingClientRect();

        return {
            ...anchor,
            x: anchor.x - box.left - element.clientLeft,
            y: anchor.y - box.top - element.clientTop,
        };
    }

    /** Load a failed app again. */
    retry(): void {
        if (untrack(this.failure) !== null) {
            this.#set.retries(untrack(this.retries) + 1);
        }
    }

    /** Reset the failure and the kind before a new load. */
    reset(): void {
        this.#set.failure(null);
        this.#set.kind(null);
    }

    /** Set how the page shows the app. */
    open(kind: FrameKind): void {
        this.#set.kind(kind);
    }

    /** Show and log why the frame shows no app, its failure reported where it happened. */
    fail(failure: Failure, log: Log): void {
        this.#set.failure(failure);
        log.info("destack.frame.failed", { ...this.#attributes(), ...Failure.attributes(failure) });
    }

    /** Read the attributes of the frame's records: its element's kind. */
    #attributes(): Record<string, string> {
        // tell an iframe from a mounted region
        if (this.#element !== undefined) {
            const isFrame = this.#element instanceof HTMLIFrameElement;

            return { "destack.frame.kind": isFrame ? "frame" : "mount" };
        }
        // read nothing before an element
        else {
            return {};
        }
    }

    /** Switch to an app's new channel. */
    #open(channel: FrameChannel<"shell">, log: Log): void {
        // log the channel
        log.info("destack.frame.opened", this.#attributes());
        this.#log = log;

        // forget what the app said and followed before, and forward the shell's keybindings and lifecycle
        for (const dispose of this.#followed.values()) {
            dispose();
        }
        this.#followed.clear();
        this.#set.failure(null);
        this.#set.isShown(false);
        this.#set.isCovered(false);
        this.statuses.clear();
        this.#set.actions([]);
        this.#set.menu(null);
        channel.notify("keybindings.forward", { keybindings: [...this.#keybindings] });
        channel.notify("setting.preview", { values: this.#preview });
        channel.notify("window.set", {
            size: this.#windowSize,
            bottom: this.#windowBottom,
            isInspecting: this.#isInspecting,
        });
        channel.notify("lifecycle.set", { state: this.#lifecycle });
        channel.notify("header.set", this.#headerInset);
        if (this.#app !== null) {
            channel.notify("app.set", this.#app);
        }
        channel.notify("badges.set", { objects: this.#badges });
        if (this.#entry !== undefined) {
            channel.notify("navigation.entry", this.#entry);
        }

        // answer the requests waiting for the first channel, and later ones on this one
        if (this.#isOpen) {
            this.#channel = Promise.withResolvers();
        }
        this.#channel.resolve(channel);
        this.#isOpen = true;
    }

    /** Follow how an object the app shows appears, setting each change on its latest channel. */
    #follow(object: ObjectReference): void {
        // follow it once, under the owner the frame lives in
        const key = ObjectReference.key(object);
        if (this.#followed.has(key)) {
            return;
        }
        const owner = present(this.#owner, "the owner of a frame");
        const dispose = runWithOwner(owner, () =>
            createRoot((stop) => {
                const appearance = useObjectAppearance(() => object);
                createEffect(appearance, {
                    effect: (shown) => {
                        this.#channel.promise
                            .then((channel) =>
                                channel.notify("appearance.set", {
                                    object,
                                    appearance: shown ?? null,
                                }),
                            )
                            .catch(reportError);
                    },
                    error: (error) => {
                        // send the failure, so the app's reader throws it
                        this.#channel.promise
                            .then((channel) =>
                                channel.notify("appearance.fail", {
                                    object,
                                    failure: Failure.of(error),
                                }),
                            )
                            .catch(reportError);
                    },
                });

                return stop;
            }),
        );
        this.#followed.set(key, dispose);
    }

    /** Stop following how an object appears. */
    #unfollow(object: ObjectReference): void {
        const key = ObjectReference.key(object);
        this.#followed.get(key)?.();
        this.#followed.delete(key);
    }

    /** Show the app an entry of its history. */
    show(entry: FrameEntry): void {
        // skip the same entry, else keep it and tell this channel
        const isSame =
            this.#entry !== undefined && canonicalize(this.#entry) === canonicalize(entry);
        this.#entry = entry;
        if (!isSame && this.#isOpen) {
            this.#channel.promise
                .then((channel) => channel.notify("navigation.entry", entry))
                .catch(reportError);
        }
    }

    /** Remove a refused or a failing change of the app once its person dismisses it. */
    async dismiss(id: string): Promise<void> {
        const channel = await this.#channel.promise;
        await channel.request("sync.dismiss", { id });
    }

    /** Push a failing or a refused change of the app again. */
    async retryChange(id: string): Promise<void> {
        const channel = await this.#channel.promise;
        await channel.request("sync.retry", { id });
    }

    /** Start an action of the app with input values where the person is, once the app shows. */
    async run(action: DeclarationReference, input: JsonObject): Promise<void> {
        // move the focus into the app, whose form the browser lets take it from there alone
        this.#element?.focus();

        // wait until the page it acts on is there, failing with an app that does not open
        const failure = await until(() => this.failure() ?? this.isShown());
        if (failure !== true) {
            throw Failure.error(failure);
        }
        const channel = await this.#channel.promise;
        await channel.request("action.run", { action, input });
    }

    /** Prompt the person in the app for an action's inputs, null once they cancel. */
    async prompt(question: FrameQuestion): Promise<ActionAnswer | null> {
        const channel = await this.#channel.promise;
        const anchor = question.anchor === null ? null : this.#toApp(question.anchor);

        return channel.request("action.prompt", { ...question, anchor });
    }

    /** Move focus into the app's page or its first or last element, once the app shows. */
    focus(edge: FrameEdge): void {
        // enter a shown app at once
        if (this.isShown()) {
            this.#enter(edge);
        }
        // else wait for it to show
        else {
            this.#entering = edge;
        }
    }

    /** Type early keys into the app. */
    type(text: string): void {
        this.#channel.promise
            .then((channel) => {
                channel.notify("focus.type", { text });
                this.#log?.info("destack.frame.typed", {
                    ...this.#attributes(),
                    "destack.frame.length": text.length,
                });
            })
            .catch(reportError);
    }

    /** Move focus onto the frame and into the app's element at an edge. */
    #enter(edge: FrameEdge): void {
        this.#element?.focus();
        this.#channel.promise
            .then((channel) => channel.notify("focus.enter", { edge }))
            .catch(reportError);
    }

    /** Forward the shell's keybindings to the app after it opens a channel. */
    forward(keybindings: readonly Keybinding[]): void {
        this.#keybindings = keybindings;
        if (this.#isOpen) {
            this.#channel.promise
                .then((channel) =>
                    channel.notify("keybindings.forward", { keybindings: [...keybindings] }),
                )
                .catch(reportError);
        }
    }

    /** Show the app the setting values the shell previews, once it opens a channel. */
    preview(values: Readonly<Record<string, JsonValue>>): void {
        this.#preview = values;
        if (this.#isOpen) {
            this.#channel.promise
                .then((channel) => channel.notify("setting.preview", { values }))
                .catch(reportError);
        }
    }

    /** Set the window's size, bottom inset and inspector state. */
    setWindow(size: WindowSize, bottom: number, isInspecting: boolean): void {
        // store the values
        this.#windowSize = size;
        this.#windowBottom = bottom;
        this.#isInspecting = isInspecting;

        // send the values
        if (this.#isOpen) {
            this.#channel.promise
                .then((channel) => channel.notify("window.set", { size, bottom, isInspecting }))
                .catch(reportError);
        }
    }

    /** Set the app as the person's space presents it, telling it once it opened a channel. */
    setApp(app: FrameApp): void {
        // skip the same app, else keep it and tell this channel
        const isSame = this.#app !== null && canonicalize(this.#app) === canonicalize(app);
        this.#app = app;
        if (!isSame && this.#isOpen) {
            this.#channel.promise
                .then((channel) => channel.notify("app.set", app))
                .catch(reportError);
        }
    }

    /** Set the badges on the app's objects, telling it once it opened a channel. */
    setBadges(objects: Readonly<Record<string, FrameBadge>>): void {
        // tell the open channel changed badges
        const isSame = canonicalize(this.#badges) === canonicalize(objects);
        this.#badges = objects;
        if (!isSame && this.#isOpen) {
            this.#channel.promise
                .then((channel) => channel.notify("badges.set", { objects }))
                .catch(reportError);
        }
    }

    /** Set the room the shell's controls take from the app's header, telling it once open. */
    setHeaderInset(inset: HeaderInset): void {
        // tell the open channel a changed inset
        const isSame =
            inset.start === this.#headerInset.start && inset.end === this.#headerInset.end;
        this.#headerInset = inset;
        this.#layHeader();
        if (!isSame && this.#isOpen) {
            this.#channel.promise
                .then((channel) => channel.notify("header.set", inset))
                .catch(reportError);
        }
    }

    /** Set the room on a mounted app's element, which its header takes before the next paint. */
    #layHeader(): void {
        if (this.#isMounted) {
            this.#element?.style.setProperty(HEADER_INSET.start, `${this.#headerInset.start}px`);
            this.#element?.style.setProperty(HEADER_INSET.end, `${this.#headerInset.end}px`);
        }
    }

    /** Set how present the shell shows the app, telling it once it opened a channel. */
    setLifecycle(state: FrameLifecycle): void {
        this.#lifecycle = state;
        if (this.#isOpen) {
            this.#channel.promise
                .then((channel) => channel.notify("lifecycle.set", { state }))
                .catch(reportError);
        }
    }
}

/** How a frame element shows a view: framed in an iframe, or mounted with its head and session. */
export type FrameShown =
    | { readonly kind: "frame"; readonly location: string }
    | {
          readonly kind: "mount";
          readonly location: string;
          readonly session: string;
          readonly head: PageHead;
      };

/** The frames a view shows its apps in, while each is on the page. */
export class FrameRegistry {
    /** The frames, in the order they came. */
    readonly frames: Accessor<readonly Frame[]>;
    /** Change the frames from the last ones written. */
    readonly #change: (change: (frames: readonly Frame[]) => readonly Frame[]) => void;

    /** The view's keybindings, run in the view after each frame's own. */
    readonly #keybindings: Accessor<readonly Keybinding[]>;
    /** The view's previewed setting values, which each frame shows too. */
    readonly #preview: SettingPreview;
    /** The window around the view, whose size class each frame takes. */
    readonly #window: PageWindow;
    /** The mounted views resolved for this page, deduplicated by target URL. */
    readonly #mounts = new Map<string, Promise<FrameShown>>();

    /** Create a registry without frames, forwarding the view's keybindings, previews and window. */
    constructor(actions: ActionRegistry, preview: SettingPreview, pageWindow: PageWindow) {
        // start without frames, with the view's previews and window
        const [frames, setFrames] = createSignal<readonly Frame[]>([], { ownedWrite: true });
        this.frames = frames;
        this.#change = (change) => void setFrames(change);
        this.#preview = preview;
        this.#window = pageWindow;

        // read the view's keybindings once for every frame, while it has one
        this.#keybindings = createMemo(
            () => actions.actions(null).flatMap((action) => actions.keybindings(action)),
            {
                equals: (before, after) =>
                    before !== undefined && canonicalize(before) === canonicalize(after),
                lazy: true,
            },
        );
    }

    /** Add a frame until the signal aborts, forwarding it the view's keybindings and previews. */
    adopt(frame: Frame, signal: AbortSignal): void {
        // forward the keybindings as they change
        createEffect(this.#keybindings, {
            effect: (keybindings) => frame.forward(keybindings),
            error: (error) => {
                ViewState.report(error);
            },
        });

        // forward the previewed setting values as they change
        createEffect(this.#preview.values, (values) => frame.preview(values));

        // follow the window
        createEffect(
            () => ({
                size: this.#window.size(),
                bottom: this.#window.bottom(),
                isInspecting: this.#window.isInspecting(),
            }),
            ({ size, bottom, isInspecting }) => frame.setWindow(size, bottom, isInspecting),
        );

        // list the frame until it goes
        this.#change((frames) => [...frames, frame]);
        signal.addEventListener(
            "abort",
            () => this.#change((frames) => frames.filter((each) => each !== frame)),
            { once: true },
        );
    }

    /** Deduplicate a mounted view's token exchange and head lookup by key. */
    mount(key: string, load: () => Promise<FrameShown>, isFresh = false): Promise<FrameShown> {
        // drop any cached entry on an explicit retry
        if (isFresh) {
            this.#mounts.delete(key);
        }

        // return an in-flight or resolved mount for this key, clearing on failure
        const existing = this.#mounts.get(key);
        if (existing !== undefined) {
            return existing;
        }
        const loading = load().catch((error: unknown) => {
            if (this.#mounts.get(key) === loading) {
                this.#mounts.delete(key);
            }
            throw error;
        });
        this.#mounts.set(key, loading);

        return loading;
    }
}

/** The frames of the nearest mounted view, null outside one. */
export const FrameContext = createContext<FrameRegistry | null>(null);

/** Follow the frames of the nearest mounted view, failing once read outside one. */
export function useFrames(): Accessor<FrameRegistry> {
    const frames = useContext(FrameContext);

    return () => present(frames, "the frames of a mounted view");
}

/** Read the options of a frame's signal, written by the frame alone and named in traces. */
function frameSignal(name: string): { readonly ownedWrite: true; readonly name: string } {
    return { ownedWrite: true, name: `frame ${name}` };
}
