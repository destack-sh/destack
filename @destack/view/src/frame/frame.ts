import type { LookupObject } from "../scope/lookup.ts";
import { type Clock, type Environment, Outage } from "@destack/environment";
import { Failure } from "@destack/error";
import type { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import type { ViewPath } from "@destack/package/manifest";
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
    type Owner,
    runWithOwner,
    untrack,
    until,
} from "../solid/reactive.ts";
import { Contact, principal } from "@destack/access";
import { useContactAppearance, useObjectAppearance } from "../scope/appearance.ts";
import {
    type ActionAnswer,
    type ActionPage,
    type ActionRegistry,
    ActionStatus,
} from "../page/action.ts";
import { StatusRegistry, type StatusEntry } from "../status/status.ts";
import type { SettingPreview } from "../setting/preview.ts";
import type { PageAuthorization } from "../browser/authorization.ts";
import type { PageWindow, WindowSize } from "../page/window.ts";
import {
    type Choice,
    Keybinding,
    type ObjectAppearance,
    ObjectSync,
    type Transfer,
} from "@destack/object";
import { MenuChoice } from "../page/menu.ts";
import type { LocationChange, LocationState } from "../location/location.ts";
import type { Log } from "@destack/telemetry";
import type { ActionEntry } from "../palette/entry.ts";
import { FrameChannel, type FrameHandlers } from "./channel.ts";
import { FrameActions } from "./actions.ts";
import { FrameMenu } from "./menu.ts";
import type { PageHead } from "../declare/render.ts";
import { palette } from "../declare/action.ts";
import { ViewState } from "../declare/state.ts";
import { ViewError } from "../error/error.ts";
import type {
    FrameAppearance,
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
    FrameRect,
    FrameToast,
    ToastOutcome,
} from "./method.ts";
import { HEADER_INSET } from "./method.ts";
import type { FrameBadge } from "./badge.ts";

/** What a shell does for a framed app: move its entries, open objects, handle keys and focus. */
export interface FrameShell {
    /** Whether the app is the shell's own. */
    readonly isOwn: boolean;
    /** The page around the app's panel, null for the page itself. */
    readonly page: ActionPage | null;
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
    /** Write the path of the page that shows an object, undefined without one. */
    readonly path: (object: LookupObject) => string | undefined;
    /** Show the page at a path of the space, such as another app's list. */
    readonly show: (path: string, placement: FramePlacement) => void;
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
    /** Add a package that the app needs to the space, false once the person declines. */
    readonly add: (id: PackageId) => Promise<boolean>;
    /** Send objects and content of the app to another app, which the person chooses. */
    readonly send: (transfer: Transfer, anchor: FrameRect | null) => void;
    /** Show a toast of the app where the person is, one with a button until the signal aborts. */
    readonly toast: (toast: FrameToast, signal: AbortSignal) => Promise<ToastOutcome>;
    /** Dismiss a toast of the app. */
    readonly dismiss: (id: string) => void;
    /** Start an action of the shell where the person is, once the app closes. */
    readonly start: (action: DeclarationReference) => void;
    /** Close the app. */
    readonly close: () => void;
    /** Take the keys typed in the app after it opened the palette. */
    readonly type: (text: string) => void;
}

/** How an object appears to an app. */
interface FrameAnswer {
    /** How it appears, null for one missing and absent while its home may still bring it. */
    readonly shown: ObjectAppearance | null | undefined;
    /** The path of the object's page, null without one. */
    readonly path: string | null;
    /** Whether its home answered. */
    readonly isComplete: boolean;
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
    /** The last failure of an app the page keeps loading until its server is back, else null. */
    readonly wait: Accessor<Failure | null>;
    /** How the page shows the app, null before it opens. */
    readonly kind: Accessor<FrameKind | null>;
    /** How often the person asked to load the app again. */
    readonly retries: Accessor<number>;
    /** Whether the app's first content is there. */
    readonly hasContent: Accessor<boolean>;
    /** Whether the frame has its content, failed or waits for its server. */
    readonly isReady: Accessor<boolean>;
    /** Whether the frame shows its content. */
    readonly isShown: Accessor<boolean>;
    /** Whether a dialog or sheet of the app covers it. */
    readonly isCovered: Accessor<boolean>;
    /** Whether the frame stays for a toast with a button that the app runs. */
    readonly isOffering: Accessor<boolean>;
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
        readonly wait: (failure: Failure | null) => void;
        readonly kind: (kind: FrameKind | null) => void;
        readonly connected: () => void;
        readonly retries: (retries: number) => void;
        readonly hasContent: (hasContent: boolean) => void;
        readonly isTogether: (isTogether: Accessor<boolean>) => void;
        readonly isCovered: (isCovered: boolean) => void;
        readonly offers: (next: (ids: readonly string[]) => readonly string[]) => void;
        readonly menu: (menu: FrameMenu | null) => void;
    };
    /** The installation as the person's space presents it, sent to each new channel once set. */
    #installation: FrameAppearance | null = null;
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
    /** The owner of the element that shows the app, which follows the objects the app shows. */
    #owner: Owner | null = null;
    /** What ends the following of each object the app shows, by key. */
    readonly #followed = new Map<string, () => void>();
    /** The actions that the app's page runs, and those of the page around its panel. */
    readonly #running: FrameActions;
    /** Whether the app opened a channel since it last loaded. */
    #isOpen = false;
    /** Follow whether the app opened a channel, for what waits on the first. */
    readonly #isConnected: Accessor<boolean>;
    /** The page that leaves for the app's requests to its person, null off a browser page. */
    #authorization: PageAuthorization | null = null;
    /** The name of the app's installation, null for the page's own. */
    #installationName: string | null = null;
    /** The app's failures since it last showed, null before the page adopts the frame. */
    #outage: Outage | null = null;
    /** The edge the focus enters the app at once it shows, none while nothing waits. */
    #entering: FrameEdge | null = null;

    /** Create the frame of an app that opened no channel yet. */
    constructor(shell: FrameShell) {
        // know nothing of the app until it says, connecting and active
        this.#shell = shell;
        this.#running = new FrameActions({
            notify: (method, parameters) => {
                this.#channel.promise
                    .then((channel) => channel.notify(method, parameters))
                    .catch(reportError);
            },
            status: (action) => shell.page?.status(action) ?? ActionStatus.none,
        });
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
        const [wait, setWait] = createSignal<Failure | null>(null, frameSignal("wait"));
        const [kind, setKind] = createSignal<FrameKind | null>(null, frameSignal("kind"));
        const [isConnected, setConnected] = createSignal(false, frameSignal("isConnected"));
        const [retries, setRetries] = createSignal(0, frameSignal("retries"));
        const [hasContent, setContent] = createSignal(false, frameSignal("hasContent"));
        const [isTogether, setTogether] = createSignal<Accessor<boolean>>(
            () => () => true,
            frameSignal("isTogether"),
        );
        const [isCovered, setCovered] = createSignal(false, frameSignal("isCovered"));
        const [offers, setOffers] = createSignal<readonly string[]>([], frameSignal("offers"));
        const [menu, setMenu] = createSignal<FrameMenu | null>(null, frameSignal("menu"));
        this.document = document;
        this.actions = actions;
        this.sync = sync;
        this.size = size;
        this.failure = failure;
        this.wait = wait;
        this.kind = kind;
        this.#isConnected = isConnected;
        this.retries = retries;
        this.isReady = () => hasContent() || failure() !== null || wait() !== null;
        this.hasContent = hasContent;
        this.isShown = () => hasContent() && isTogether()();
        this.isCovered = isCovered;
        this.isOffering = () => offers().length > 0;
        this.menu = menu;
        this.#set = {
            document: (next) => void setDocument(next),
            actions: (next) => void setActions(next),
            sync: (next) => void setSync(next),
            size: (next) => void setSize(next),
            failure: (next) => void setFailure(next),
            wait: (next) => void setWait(next),
            kind: (next) => void setKind(next),
            connected: () => void setConnected(true),
            retries: (next) => void setRetries(next),
            hasContent: (next) => void setContent(next),
            isTogether: (next) => void setTogether(() => next),
            isCovered: (next) => void setCovered(next),
            offers: (next) => void setOffers(next),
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

    /** Leave the page for the app's requests to its person, as its installation. */
    authorize(authorization: PageAuthorization | null, installation: string | null): void {
        this.#authorization = authorization;
        this.#installationName = installation;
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
            "confirmation.request": ({ request }) =>
                this.#authorization?.forward(request, this.#installationName),
            "document.set": (document: FrameDocument) => this.#set.document(document),
            "actions.set": ({ actions }: { readonly actions: readonly ActionEntry[] }) =>
                this.#set.actions(actions),
            "object.open": (opened: {
                readonly object: ObjectReference;
                readonly placement: FramePlacement;
            }) => this.#shell.open(opened.object, opened.placement),
            "location.show": ({ path, placement }) => this.#shell.show(path, placement),
            "action.run": ({
                action,
                input,
            }: {
                readonly action: DeclarationReference;
                readonly input: JsonObject;
            }) => {
                // run a panel's action on its page
                const { page } = this.#shell;
                const key = DeclarationReference.key(action);
                if (page !== null && untrack(() => page.status(action).isEnabled)) {
                    page.run(action, input);
                }
                // start it in the shell
                else {
                    if (!this.#isForwarded(key, input)) {
                        this.#requireOwn(key);
                    }
                    this.#shell.run(action, input);
                }

                return null;
            },
            "action.preview": ({
                action,
                input,
            }: {
                readonly action: DeclarationReference;
                readonly input: JsonObject | null;
            }) => this.#shell.page?.setPreview(action, input),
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
            "toast.show": async (toast: FrameToast) => {
                // follow whether its button waits for the app
                const { id, button } = toast;
                this.#set.offers((ids) => [
                    ...ids.filter((each) => each !== id),
                    ...(button === null ? [] : [id]),
                ]);

                // show it until the app closes
                const { signal } = await this.#channel.promise;
                const outcome = await this.#shell.toast(toast, signal);

                // move the focus into the app, which its button may open a form in
                if (outcome === "pressed") {
                    this.#element?.focus();
                }

                return { outcome };
            },
            "toast.dismiss": ({ id }: { readonly id: string }) => {
                this.#set.offers((ids) => ids.filter((each) => each !== id));
                this.#shell.dismiss(id);
            },
            "content.show": () => {
                // show the app and log it
                this.reveal();
                log.info("destack.frame.shown", this.#attributes());
            },
            "failure.show": (failure: Failure) => this.fail(failure, log),
            "action.prompt": (question: FrameQuestion) =>
                this.#shell.prompt({
                    ...question,
                    anchor: question.anchor === null ? null : this.#toWindow(question.anchor),
                }),
            "actions.read": async () => {
                this.#requireOwn("actions.read");

                return await this.#shell.actions();
            },
            "principals.read": async () => ({
                principals: (await this.#shell.principals()).map((each) =>
                    MenuChoice.of(each, null),
                ),
            }),
            "installation.add": async ({ package: id }) => ({
                isAdded: await this.#shell.add(id),
            }),
            "transfer.send": ({
                transfer,
                anchor,
            }: {
                readonly transfer: Transfer;
                readonly anchor: FrameRect | null;
            }) => this.#shell.send(transfer, anchor === null ? null : this.#toWindow(anchor)),
            "action.follow": ({ action }) => this.#running.follow(action),
            "action.unfollow": ({ action }) => this.#running.unfollow(action),
            "action.set": ({ action, status }) => this.#running.set(action, status),
            "appearance.follow": ({ objects }) => {
                // follow them in one task, which reads them together
                for (const object of objects) {
                    this.#follow(object);
                }
            },
            "appearance.unfollow": ({ object }) => this.#unfollow(object),
            "action.start": ({ action }: { readonly action: DeclarationReference }) => {
                this.#requireOwn(DeclarationReference.key(action));
                this.#shell.start(action);
            },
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

    /** Move a box from the window's viewport into the frame's. */
    #toFrame(anchor: FrameRect): FrameRect {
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

    /** Load a failed app again, waiting for its server anew. */
    retry(): void {
        if (untrack(this.failure) !== null) {
            this.#outage?.reset();
            this.#set.failure(null);
            this.#set.retries(untrack(this.retries) + 1);
        }
    }

    /** Follow the app's failures and objects under the current owner, until it goes. */
    follow(clock: Pick<Clock, "now">): void {
        this.#outage = new Outage(clock);
        this.#owner = getOwner();
    }

    /** Reset the failure and the kind before a new load. */
    reset(): void {
        // forget the failure, unless the page still waits for the server
        if (untrack(this.wait) === null) {
            this.#set.failure(null);
        }
        this.#set.kind(null);
    }

    /** Show the content first once the other parts of its app are ready too. */
    join(isTogether: Accessor<boolean>): void {
        this.#set.isTogether(isTogether);
    }

    /** Move focus into the shown app at the edge the focus waits at, if any. */
    enter(): void {
        const edge = this.#entering;
        this.#entering = null;
        if (edge !== null) {
            this.#enter(edge);
        }
    }

    /** Mark the content as there, its server back. */
    reveal(): void {
        // forget the wait and the failure
        this.#outage?.reset();
        this.#set.wait(null);
        this.#set.failure(null);
        this.#set.hasContent(true);
    }

    /** Mark the app as hidden once its element takes it away or replaces it. */
    hide(): void {
        this.#set.hasContent(false);
    }

    /** Set how the page shows the app. */
    open(kind: FrameKind): void {
        this.#set.kind(kind);
    }

    /** Show and log why the app shows nothing, waiting where it never showed. */
    fail(failure: Failure, log: Log): void {
        this.#fail(failure, log, !untrack(this.isShown));
    }

    /** Show and log why the app did not open, waiting while its server may come back. */
    lose(failure: Failure, log: Log): void {
        this.#fail(failure, log, true);
    }

    /** Show and log a failure, or wait for a lost server where the frame may. */
    #fail(failure: Failure, log: Log, isPatient: boolean): void {
        // wait for a server that is down, which a stopped database of the page never is
        const outage = this.#outage;
        const isWaiting =
            outage !== null &&
            isPatient &&
            Failure.isOutage(failure) &&
            failure.reason !== "DATABASE_UNAVAILABLE";
        this.#set.wait(isWaiting ? failure : null);

        // show the failure at once, or once the wait lasts
        outage?.fail();
        this.#set.failure(isWaiting && !outage.isLasting ? null : failure);

        // log it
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
        this.#set.hasContent(false);
        this.#set.isCovered(false);
        this.#set.offers(() => []);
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
        if (this.#installation !== null) {
            channel.notify("installation.set", this.#installation);
        }
        channel.notify("badges.set", { objects: this.#badges });
        this.#authorization?.returned
            .then((confirmation) => channel.notify("confirmation.return", { confirmation }))
            .catch(reportError);
        if (this.#entry !== undefined) {
            channel.notify("navigation.entry", this.#entry);
        }

        // answer the requests waiting for the first channel, and later ones on this one
        if (this.#isOpen) {
            this.#channel = Promise.withResolvers();
        }
        this.#channel.resolve(channel);
        this.#isOpen = true;
        this.#set.connected();
        this.#running.open(channel.signal);
    }

    /** Follow how an object the app shows appears, setting each change on its latest channel. */
    #follow(object: ObjectReference): void {
        // follow it once, under the owner of the element
        const key = ObjectReference.key(object);
        if (this.#followed.has(key)) {
            return;
        }
        const owner = present(this.#owner, "the owner of a frame's element");
        const dispose = runWithOwner(owner, () =>
            createRoot((stop) => {
                // read how it appears, and whether its home answered
                const answer = this.#answer(object);

                // set each change on the channel
                createEffect(answer, {
                    effect: ({ shown, path, isComplete }) => {
                        // wait for an object its home may still bring
                        if (shown === undefined && !isComplete) {
                            return;
                        }

                        // send how it appears, null for one missing
                        this.#channel.promise
                            .then((channel) =>
                                channel.notify("appearance.set", {
                                    object,
                                    appearance: shown ?? null,
                                    path,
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

    /** Read how an object appears to the app, and whether its home answered. */
    #answer(object: ObjectReference): () => FrameAnswer {
        // read an object by its reference
        if (!principal.contact.is(object)) {
            const appearance = useObjectAppearance(() => object);

            return () => {
                const found = appearance.object();
                const path = found === undefined ? undefined : this.#shell.path(found);

                return {
                    shown: appearance(),
                    path: path ?? null,
                    isComplete: appearance.isComplete(),
                };
            };
        }
        // read a contact by its address for a mounted app
        else if (this.#isMounted) {
            const appearance = useContactAppearance(Contact.read(object.id));

            return () => ({ shown: appearance(), path: null, isComplete: true });
        }
        // answer none otherwise
        else {
            return () => ({ shown: null, path: null, isComplete: true });
        }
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

    /** Start an action of the app with input values, once the app connects. */
    async run(action: DeclarationReference, input: JsonObject): Promise<void> {
        // move the focus into the app, whose form the browser lets take it from there alone
        this.#element?.focus();

        // wait for the app, failing with one that does not open
        const failure = await until(() => this.failure() ?? this.#isConnected());
        if (failure !== true) {
            throw Failure.error(failure);
        }
        const channel = await this.#channel.promise;
        await channel.request("action.run", { action, input });
    }

    /** Prompt the person in the app for an action's inputs, null once they cancel. */
    async prompt(question: FrameQuestion): Promise<ActionAnswer | null> {
        const channel = await this.#channel.promise;
        const anchor = question.anchor === null ? null : this.#toFrame(question.anchor);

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

    /** Require the shell's own app for an action of the shell. */
    #requireOwn(action: string): void {
        if (!this.#shell.isOwn) {
            throw ViewError.of(
                "ACTION_DENIED",
                `action '${action}' is forbidden: the app cannot run it in the shell`,
            );
        }
    }

    /** Report whether the focused app opens the palette or runs a forwarded action. */
    #isForwarded(key: string, input: JsonObject): boolean {
        const isFocused = this.#isMounted || document.activeElement === this.#element;
        const isListed =
            key === DeclarationReference.key(palette.reference) ||
            this.#keybindings.some(
                (each) =>
                    DeclarationReference.key(each.action) === key && Keybinding.isFor(each, input),
            );

        return isFocused && isListed;
    }

    /** Read what an action does on the app's page, following it while the caller lives. */
    status(action: DeclarationReference): ActionStatus {
        return this.#running.status(action);
    }

    /** Preview an action's input on the app's page, null to stop. */
    previewAction(action: DeclarationReference, input: JsonObject | null): void {
        this.#channel.promise
            .then((channel) => channel.notify("action.preview", { action, input }))
            .catch(reportError);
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

    /** Set how the space presents the installation, telling it once it opened a channel. */
    setInstallation(installation: FrameAppearance): void {
        // skip the same one, else keep it and tell this channel
        const isSame =
            this.#installation !== null &&
            canonicalize(this.#installation) === canonicalize(installation);
        this.#installation = installation;
        if (!isSame && this.#isOpen) {
            this.#channel.promise
                .then((channel) => channel.notify("installation.set", installation))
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
          readonly session: () => Promise<string>;
          readonly head: PageHead;
      };

/** What a frame shows of an app. */
export interface FrameSource {
    /** The name of the app's installation, null for a view at a plain location. */
    readonly installation: string | null;
    /** The name of the app's panel, null for its routes. */
    readonly panel: string | null;
}

/** A file the page loads for its mounted views. */
interface FrameFile {
    /** The link in the page's head. */
    readonly link: HTMLLinkElement;
    /** Settles once the file loads, or fails to. */
    readonly loading: Promise<void>;
    /** How many mounted views use it. */
    users: number;
}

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
    /** The mounted views resolved for this page, replaced when an installation revises. */
    readonly #mounts = new Map<
        string,
        { readonly revision: string; readonly loading: Promise<FrameShown> }
    >();
    /** The first build imported into this realm for each app origin. */
    readonly #builds = new Map<string, string>();
    /** The files the page loads for its mounted views, by relation and address. */
    readonly #files = new Map<string, FrameFile>();
    /** What each frame shows. */
    readonly #sources = new WeakMap<Frame, FrameSource>();
    /** The clock the frames' failures run on, and the network their files load from. */
    readonly #environment: Pick<Environment, "clock" | "network">;

    /** Create a registry without frames, forwarding the view's keybindings, previews and window. */
    constructor(
        actions: ActionRegistry,
        preview: SettingPreview,
        pageWindow: PageWindow,
        environment: Pick<Environment, "clock" | "network">,
    ) {
        // start without frames, with the view's previews and window
        const [frames, setFrames] = createSignal<readonly Frame[]>([], { ownedWrite: true });
        this.frames = frames;
        this.#change = (change) => void setFrames(change);
        this.#preview = preview;
        this.#window = pageWindow;
        this.#environment = environment;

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
    adopt(frame: Frame, source: FrameSource, signal: AbortSignal): void {
        // know what it shows, and follow its failures
        this.#sources.set(frame, source);
        frame.follow(this.#environment.clock);

        // show the parts of an app together, leaving one that shows
        const isTogether = createMemo(
            (wasTogether: boolean | undefined) =>
                frame.hasContent() &&
                (wasTogether === true ||
                    this.#parts(source.installation).every((part) => part.isReady())),
        );
        frame.join(isTogether);
        createEffect(frame.isShown, (isShown) => {
            if (isShown) {
                frame.enter();
            }
        });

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

    /** List the frames that show parts of an app, none for a view at a plain location. */
    #parts(installation: FrameSource["installation"]): Frame[] {
        return installation === null
            ? []
            : this.frames().filter(
                  (frame) => this.#sources.get(frame)?.installation === installation,
              );
    }

    /** Report whether a frame shows a panel of an app whose routes all wait hidden or failed. */
    isBesideFailure(panel: Frame): boolean {
        // leave a frame that shows no panel
        const shown = this.#sources.get(panel);
        if (shown === undefined || shown.panel === null) {
            return false;
        }

        // find the frames showing the app's routes
        const routes = this.#parts(shown.installation).filter(
            (frame) => this.#sources.get(frame)?.panel === null,
        );

        return (
            routes.length > 0 &&
            routes.every(
                (frame) => frame.failure() !== null || (frame.wait() !== null && !frame.isShown()),
            )
        );
    }

    /** Load a file of a mounted view, whose link the page reuses. */
    async load(
        relation: "stylesheet" | "modulepreload",
        address: string,
        signal: AbortSignal,
    ): Promise<void> {
        // skip a stylesheet the page came with, whose rules every origin serves alike
        signal.throwIfAborted();
        const { href, pathname } = new URL(address, document.baseURI);
        const isStylesheet = relation === "stylesheet";
        const key = `${relation} ${isStylesheet ? pathname : href}`;
        if (isStylesheet && !this.#files.has(key) && FrameRegistry.#isStyled(pathname)) {
            return;
        }

        // share the link of a file the page loads already
        const file = this.#files.get(key) ?? this.#link(relation, href, key);
        this.#files.set(key, file);

        // apply a stylesheet while any view uses it
        if (isStylesheet) {
            file.users += 1;
            if (file.link.sheet) {
                file.link.sheet.disabled = false;
            }
            signal.addEventListener(
                "abort",
                () => {
                    file.users -= 1;
                    if (file.users === 0 && file.link.sheet) {
                        file.link.sheet.disabled = true;
                    }
                },
                { once: true },
            );
        }
        await file.loading;
    }

    /** Report whether the page links a stylesheet of a path, on any origin. */
    static #isStyled(pathname: string): boolean {
        const links = [...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")];

        return links.some((link) => new URL(link.href, document.baseURI).pathname === pathname);
    }

    /** Link a file in the page, with CORS as the page reads the rules of an app's origin. */
    #link(relation: "stylesheet" | "modulepreload", href: string, key: string): FrameFile {
        // link it
        const link = Object.assign(document.createElement("link"), {
            rel: relation,
            crossOrigin: "anonymous",
            href,
        });
        const linked = Promise.withResolvers<void>();
        link.addEventListener("load", () => linked.resolve(), { once: true });
        link.addEventListener(
            "error",
            () => linked.reject(ViewError.of("MODULE_UNREACHABLE", `could not load '${href}'`)),
            { once: true },
        );
        document.head.append(link);

        // fetch a lost module, as WebKit remembers the loss until the browser quits
        const isModule = relation === "modulepreload";
        const loaded = isModule
            ? linked.promise.catch(async () => await this.#fetch(href))
            : linked.promise;

        // disable a stylesheet its views left, and remove a failed file for the next try
        const loading = loaded.then(
            () => {
                if (!isModule && file.users === 0 && link.sheet) {
                    link.sheet.disabled = true;
                }
            },
            (error: unknown) => {
                this.#unlink(key, file);
                throw error;
            },
        );
        const file: FrameFile = { link, loading, users: 0 };

        return file;
    }

    /** Fetch a module into the browser's cache for its import. */
    async #fetch(href: string): Promise<void> {
        // read the whole file, as an import reuses only a whole one
        const response = await this.#environment.network
            .fetch(new Request(href))
            .then(async (answer) => {
                await answer.clone().arrayBuffer();

                return answer;
            })
            .catch((cause: unknown) => {
                throw ViewError.of("MODULE_UNREACHABLE", `could not load '${href}'`, { cause });
            });

        // refuse a file that the server fails to serve
        if (!response.ok) {
            const isDown = Failure.isOutage(await Failure.read(response));
            throw ViewError.of(
                isDown ? "MODULE_UNREACHABLE" : "MODULE_BROKEN",
                `could not load '${href}': its server answered '${response.status}'`,
            );
        }
    }

    /** Remove a file's link from the page, unless a later one took its place. */
    #unlink(key: string, file: FrameFile): void {
        file.link.remove();
        if (this.#files.get(key) === file) {
            this.#files.delete(key);
        }
    }

    /** Deduplicate a mounted view's exchange by path and limit each origin to one build. */
    mount(
        path: string,
        revision: string,
        load: () => Promise<FrameShown>,
        isFresh = false,
    ): Promise<FrameShown> {
        // return an in-flight or resolved mount for this path and revision unless retrying
        const existing = this.#mounts.get(path);
        if (!isFresh && existing !== undefined && existing.revision === revision) {
            return existing.loading;
        }

        // resolve the exchange, framing any newer build of an origin already in this realm
        const origin = new URL(path).origin;
        const loading = load()
            .then((shown): FrameShown => {
                if (shown.kind !== "mount") {
                    return shown;
                }
                const build =
                    shown.head.context?.link ?? shown.head.context?.build ?? shown.head.script;
                const first = this.#builds.get(origin);
                if (first === undefined) {
                    this.#builds.set(origin, build);

                    return shown;
                }

                return first === build ? shown : { kind: "frame", location: shown.location };
            })
            .catch((error: unknown) => {
                if (this.#mounts.get(path)?.loading === loading) {
                    this.#mounts.delete(path);
                }
                throw error;
            });
        this.#mounts.set(path, { revision, loading });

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
