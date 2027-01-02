import { HOME_INSTALLATION } from "@destack/account/object";
import { ViewAddress } from "../declare/address.ts";
import { ViewPath } from "@destack/package/manifest";
import type { PageAuthorization } from "../browser/authorization.ts";
import { Keyboard, t } from "@destack/locale";
import {
    ObjectPermalink,
    type Choice,
    currentObject,
    selectedObjects,
    defineAction,
    type ObjectAppearance,
    ObjectConnectionState,
    Transfer,
    Keybinding,
} from "@destack/object";
import type { PackageId } from "@destack/package";
import { type DeclarationKey, DeclarationReference } from "@destack/package/declare";
import { canonicalize, type JsonObject, type JsonValue, present } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type ActionRegistry, useActions } from "../page/action.ts";
import { palette } from "../declare/action.ts";
import { Timeout } from "../primitives/timer.ts";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { ViewContext } from "../declare/context.ts";
import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";
import { Errored } from "../solid/flow.ts";
import { EnvironmentContext, useEnvironment, useMount, type ViewHost } from "../page/context.ts";
import { PageEntry, PageEntryContext } from "../page/entry.ts";
import { useLocale } from "../page/locale.ts";
import { useSync, type SyncState } from "../scope/sync.ts";
import { createComponent, type JSX } from "../solid/component.ts";
import { createContext, useContext } from "../solid/context.ts";
import {
    type Accessor,
    createMemo,
    createEffect,
    createRoot,
    createSignal,
    until,
    getOwner,
    mapArray,
    onCleanup,
    onSettled,
    type Owner,
    runWithOwner,
    type Setter,
    untrack,
    NotReadyError,
} from "../solid/reactive.ts";
import { MenuChoice, type MenuEntry, type MenuSource } from "../page/menu.ts";
import { type StatusEntry, useStatuses } from "../status/status.ts";
import { writeClipboard } from "../primitives/clipboard.ts";
import { isEscapeTaken } from "../primitives/escape.ts";
import type { ActionEntry } from "../palette/entry.ts";
import { FrameActions } from "./actions.ts";
import { FrameChannel, type FrameHandlers } from "./channel.ts";
import { FrameNavigation } from "./navigation.ts";
import type { FrameResult, HeaderInset } from "./method.ts";
import type { FrameBadge } from "./badge.ts";
import { connectTransfer } from "./transfer.ts";
import { type SettingPreview, useSettingPreview } from "../setting/preview.ts";
import { type PageWindow, usePageWindow } from "../page/window.ts";
import type {
    FrameAppearance,
    FrameDirection,
    FrameEdge,
    FrameDocument,
    FrameLifecycle,
    FramePlacement,
    FrameRect,
    FrameToast,
    ToastOutcome,
} from "./method.ts";

/** How long an app loads before it shows as it is: 2.5 s, the Web Vitals' bound of a good LCP. */
const CONTENT_WAIT = 2500;

/** The room no controls take from a header. */
const NO_INSET: HeaderInset = { start: 0, end: 0 };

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
    title: t.context("action")`Open to the side`,
    icon: "panel-right-open",
});

/** Copy the address of the object the person is on. */
export const copyLink = defineAction({
    name: "link.copy",
    title: t.context("action")`Copy link`,
    category: t.context("title")`Edit`,
    icon: "link",
    keybinding: "mod+l",
    focus: "any",
    input: { object: currentObject },
});

/** Send the objects the person selected, or the one they are on, to an app they choose. */
export const sendTo = defineAction({
    name: "object.sendTo",
    title: t.context("action")`Send to…`,
    category: t.context("title")`Edit`,
    icon: "send",
    keybinding: "mod+shift+e",
    input: { objects: selectedObjects },
});

/** The shell's answer about an object an app follows. */
interface ShellObject {
    /** How the object appears, null while the person cannot read it. */
    readonly appearance: ObjectAppearance | null;
    /** The path of the object's page at the space's origin, null without one. */
    readonly path: string | null;
}

/** The shell around an app as the app sees it: what the app tells it and asks of it. */
export class Shell {
    /** The shell's origin, which serves the space's Home at its root. */
    readonly origin: string;
    /** The element holding the app. */
    readonly root: HTMLElement;
    /** The shell's key combinations, whose presses the app passes on. */
    readonly keybindings: Accessor<readonly Keybinding[]>;
    /** The installation as the person's space presents it, null until the shell says. */
    readonly installation: Accessor<FrameAppearance | null>;
    /** The badges on the app's objects, by identifier. */
    readonly badges: Accessor<Readonly<Record<string, FrameBadge>>>;
    /** How present the shell shows the app. */
    readonly lifecycle: Accessor<FrameLifecycle>;
    /** The room the shell's controls take from the app's header. */
    readonly headerInset: Accessor<HeaderInset>;
    /** The app's session history, whose entries the shell keeps. */
    readonly navigation: FrameNavigation;
    /** The channel to the shell. */
    readonly #channel: FrameChannel<"frame">;
    /** How many readers follow each object's appearance through the shell, by key. */
    readonly #readers = new Map<string, number>();
    /** The objects to follow once the current task ends. */
    #unsent: ObjectReference[] = [];
    /** How the followed objects appear as the shell last set them, or why it failed, by key. */
    readonly #appearances: Accessor<ReadonlyMap<string, ShellObject | Error>>;
    /** Whether the app's first content is there. */
    readonly #hasContent: Accessor<boolean>;
    /** Set that the app's first content is there. */
    readonly #setContent: (isThere: boolean) => void;
    /** The number of parts of the app that load, the first render among them. */
    #loads = 1;
    /** Change how the followed objects appear. */
    readonly #setAppearances: (
        change: (
            appearances: ReadonlyMap<string, ShellObject | Error>,
        ) => ReadonlyMap<string, ShellObject | Error>,
    ) => void;
    /** The app's sync, through which the shell dismisses and retries its changes. */
    readonly #sync = Promise.withResolvers<SyncState>();
    /** The confirmation the shell's page returned with, null for none. */
    readonly #confirmation = Promise.withResolvers<string | null>();
    /** The menu the shell shows for the app, null while none is open. */
    #menu: ShellMenu | null = null;
    /** The end of the last menu, which the focus returns to the app with. */
    #closing: Promise<void> = Promise.resolve();
    /** The number of open dialogs and sheets covering the app. */
    #covers = 0;
    /** The early keys waiting for a field. */
    #typed = "";
    /** Stop waiting for an element to focus. */
    #entering = new AbortController();

    /** Open the channel to the shell until the signal aborts, the shell keeping the entries. */
    constructor(
        host: ViewHost,
        context: Pick<ViewContext, "root">,
        actions: ActionRegistry,
        preview: SettingPreview,
        pageWindow: PageWindow,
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
        const [headerInset, setHeaderInset] = createSignal<HeaderInset>(NO_INSET, {
            ownedWrite: true,
            name: "shell header inset",
        });
        const [installation, setInstallation] = createSignal<FrameAppearance | null>(null, {
            ownedWrite: true,
            name: "shell installation",
        });
        const [badges, setBadges] = createSignal<Readonly<Record<string, FrameBadge>>>(
            {},
            {
                ownedWrite: true,
                name: "shell badges",
            },
        );
        const [appearances, setAppearances] = createSignal<
            ReadonlyMap<string, ShellObject | Error>
        >(new Map(), { ownedWrite: true, name: "shell appearances" });
        const [hasContent, setContent] = createSignal(false, {
            ownedWrite: true,
            name: "shell content",
        });
        this.#hasContent = hasContent;
        this.#setContent = (isThere) => void setContent(isThere);
        this.#appearances = appearances;
        this.#setAppearances = (change) => void setAppearances(change);
        this.keybindings = keybindings;
        this.lifecycle = lifecycle;
        this.headerInset = headerInset;
        this.installation = installation;
        this.badges = badges;

        // follow the actions of the other side
        const followed = new FrameActions({
            notify: (method, parameters) => this.#channel.notify(method, parameters),
            status: (action) => actions.status(action),
        });
        followed.open(signal);

        // answer the shell's calls: move, run actions, take focus, follow its keybindings, lifecycle and previews
        const handlers: FrameHandlers<"frame"> = {
            "installation.set": (shown) => void setInstallation(shown),
            "badges.set": ({ objects }) => void setBadges(objects),
            "appearance.set": ({ object, appearance, path }) => {
                // set it while the app still follows it
                const key = ObjectReference.key(object);
                if (this.#readers.has(key)) {
                    this.#setAppearances((known) => new Map(known).set(key, { appearance, path }));
                }
            },
            "appearance.fail": ({ object, failure }) => {
                // keep the error while the app still follows it
                const key = ObjectReference.key(object);
                if (this.#readers.has(key)) {
                    const error = Failure.error(failure);
                    this.#setAppearances((known) => new Map(known).set(key, error));
                }
            },
            "keybindings.forward": ({ keybindings: forwarded }) => void setKeybindings(forwarded),
            "navigation.entry": (entry) => this.navigation.show(entry),
            "action.prompt": async (question) => await actions.ask(question),
            "action.follow": ({ action }) => followed.follow(action),
            "action.unfollow": ({ action }) => followed.unfollow(action),
            "action.set": ({ action, status }) => followed.set(action, status),
            "action.run": ({ action, input }) => {
                // wait for the page of an action that takes an object from it
                const isReady = () => this.#hasContent() || actions.isComplete(action, input);
                const start = () =>
                    // start it where the person last was
                    actions.start(actions.require(action), actions.last(), input);
                until(isReady).then(start).catch(reportError);

                return null;
            },
            "action.preview": ({ action, input }) => actions.setPreview(action, input),
            "focus.enter": ({ edge }) => this.#enter(edge),
            "focus.type": ({ text }) => this.#type(text),
            // ignore what the shell sends a menu that closed meanwhile
            "menu.follow": ({ action, text }) => this.#menu?.follow(action, text),
            "menu.run": ({ action, value }) => this.#menu?.run(action, value),
            "menu.preview": ({ action, value }) => this.#menu?.preview(action, value ?? undefined),
            "menu.create": async ({ action, title }) =>
                (await present(this.#menu, "the app's open menu").create(action, title)) ?? null,
            "menu.command": async ({ action, value }) =>
                await present(this.#menu, "the app's open menu").command(action, value),
            "lifecycle.set": ({ state }) => void setLifecycle(state),
            "header.set": (inset) => void setHeaderInset(inset),
            "setting.preview": ({ values }) => preview.replace(values),
            "window.set": ({ size, bottom, isInspecting }) =>
                pageWindow.follow(size, bottom, isInspecting),
            "confirmation.return": ({ confirmation }) => this.#confirmation.resolve(confirmation),
            "sync.dismiss": async ({ id }) => {
                // dismiss through the app's sync, once it follows
                const sync = await this.#sync.promise;
                await sync.dismiss(id);

                return null;
            },
            "sync.retry": async ({ id }) => {
                // retry through the app's sync, once it follows
                const sync = await this.#sync.promise;
                await sync.retry(id);

                return null;
            },
        };

        // open the channel
        this.#channel =
            host.kind === "frame"
                ? FrameChannel.open(host.origin, handlers, signal)
                : new FrameChannel(host.port, handlers, signal);

        // give early keys to the next focused field
        this.root.addEventListener("focusin", (event) => this.#receive(event.target), { signal });

        // drop early keys on blur
        window.addEventListener("blur", () => this.#receive(null), { signal });

        // start the app's entries at its page's first address, asking the shell for each move
        const first = host.kind === "frame" ? environment.navigation.currentEntry.url : host.url;
        this.navigation = new FrameNavigation(
            first,
            { root: context.root },
            {
                navigate: (path, history, state) =>
                    this.#channel.notify("navigation.navigate", { path, history, state }),
                update: async (key, change) => {
                    await this.#channel.request("navigation.update", { key, change });
                },
                traverse: (delta) => this.#channel.notify("navigation.traverse", { delta }),
                leave: (url, history) => this.#channel.notify("navigation.leave", { url, history }),
            },
            environment.navigation,
        );

        // run and prompt on the page from a panel
        if (host.panel !== null) {
            const status = (action: DeclarationReference) => followed.status(action);
            const run = (action: DeclarationReference, input: JsonObject) =>
                this.run(action, input);
            const setPreview = (action: DeclarationReference, input: JsonObject | null) =>
                this.#channel.notify("action.preview", { action, input });
            actions.relay({ status, run, setPreview }, signal);
            const stop = actions.prompt(async (question) => {
                const answer = await this.#channel.request("action.prompt", {
                    action: question.action.reference,
                    values: { ...question.values, ...(await question.initial) },
                    title: question.title,
                    asked: question.asked.map((input) => input.name),
                    anchor: question.anchor,
                    isAgain: question.isAgain,
                });

                return answer ?? undefined;
            });
            signal.addEventListener("abort", stop, { once: true });
        }

        // open the one object the person is on beside, keeping focus where it is, until the signal aborts
        const stop = actions.handle(peek, {
            isEnabled: (element) => actions.object(element) !== undefined,
            run: ({ element }) => {
                const object = actions.object(element);
                this.open(present(object, "the object the person is on"), "besideBackground");
            },
        });
        signal.addEventListener("abort", stop, { once: true });

        // open the shell's palette over the app
        const unhandle = actions.handle(palette, { run: () => this.#open() });
        signal.addEventListener("abort", unhandle, { once: true });
        signal.addEventListener("abort", () => this.#entering.abort(), { once: true });

        // run the shell's keybindings after the app's own
        actions.forward(keybindings, (keybinding) => this.#press(keybinding, actions), signal);
    }

    /** Read the object an address at the shell's origin shows, undefined for any other address. */
    object(href: string): ObjectReference | undefined {
        const address = URL.parse(href);

        // read the path below Home
        const path =
            address?.origin === this.origin
                ? ViewPath.relative(`/${HOME_INSTALLATION}`, address.pathname)
                : undefined;

        return path === undefined ? undefined : ObjectPermalink.from(path);
    }

    /** Write an object's address, its permalink until the shell sends the short one. */
    address(object: ObjectReference): string {
        // follow the object while a link shows it
        if (getOwner() !== null) {
            this.#join(object);
        }

        // read the short path the shell sent
        const answer = this.#appearances().get(ObjectReference.key(object));
        const path = answer === undefined || answer instanceof Error ? null : answer.path;

        // write the permalink at Home
        const permalink = ViewAddress.path({
            installation: HOME_INSTALLATION,
            path: ObjectPermalink.of(object),
        });

        return `${this.origin}${path ?? permalink}`;
    }

    /** Leave the shell's page for the app's requests to its person. */
    authorize(authorization: PageAuthorization): void {
        // request without an installation, which the shell knows by the frame
        authorization.connect(
            ({ installation: _, ...request }) =>
                this.#channel.notify("confirmation.request", { request }),
            this.#confirmation.promise,
        );
    }

    /** Tell the shell what the app shows. */
    describe(document: FrameDocument): void {
        this.#channel.notify("document.set", document);
    }

    /** Ask the shell to open an object the app does not show, in its own app. */
    open(object: ObjectReference, placement: FramePlacement): void {
        this.#channel.notify("object.open", { object, placement });
    }

    /** Ask the shell to show the page at a path of the space, such as another app's list. */
    show(path: string, placement: FramePlacement): void {
        this.#channel.notify("location.show", { path, placement });
    }

    /** Tell the shell the actions the app runs where the person is. */
    list(actions: readonly ActionEntry[]): void {
        this.#channel.notify("actions.set", { actions: [...actions] });
    }

    /** Start an action of the shell with some input, where the person is. */
    run(action: DeclarationReference, input: JsonObject): void {
        this.#channel
            .request("action.run", { action, input })
            .catch((error: unknown) => globalThis.reportError(error));
    }

    /** Open the palette and forward keys until focus leaves the app. */
    #open(): void {
        // forward each printable key
        const stop = new AbortController();
        const forward = (event: KeyboardEvent) => {
            if (Keyboard.isPrintable(event)) {
                event.preventDefault();
                event.stopImmediatePropagation();
                this.#channel.notify("keys.forward", { text: event.key });
            }
        };
        window.addEventListener("keydown", forward, { capture: true, signal: stop.signal });

        // stop as focus leaves the app: its window, or its element in a shared one
        const leave = ({ target }: FocusEvent) => {
            if (target instanceof Node && !this.root.contains(target)) {
                stop.abort();
            }
        };
        window.addEventListener("focusin", leave, { signal: stop.signal });
        window.addEventListener("blur", () => stop.abort(), { once: true, signal: stop.signal });

        // stop on a press
        window.addEventListener("pointerdown", () => stop.abort(), {
            once: true,
            signal: stop.signal,
        });

        // open the palette
        this.run(palette.reference, {});
    }

    /** Run a shell keybinding in the app, else in the shell. */
    #press(keybinding: Keybinding, actions: ActionRegistry): void {
        // run the app's handler
        const action = actions.find(keybinding.action);
        const focus = document.activeElement;
        if (action !== undefined && actions.has(action, focus)) {
            actions.start(action, focus, keybinding.input);
        }
        // else ask the shell
        else {
            this.run(keybinding.action, keybinding.input);
        }
    }

    /** Move focus out of the app into the shell. */
    blur(direction: FrameDirection): void {
        this.#channel.notify("focus.leave", { direction });
    }

    /** Press Escape on the app in the shell. */
    escape(): void {
        this.#channel.notify("keys.escape", {});
    }

    /** Cover the app with a dialog until the returned function uncovers it. */
    cover(): () => void {
        // tell the shell about the first one alone
        this.#covers += 1;
        if (this.#covers === 1) {
            this.#channel.notify("cover.set", { isCovered: true });
            this.showContent();
        }

        return () => {
            // tell it once the last one is gone
            this.#covers -= 1;
            if (this.#covers === 0) {
                this.#channel.notify("cover.set", { isCovered: false });
            }
        };
    }

    /** Read the shell's actions where the person is, and the objects they selected there. */
    async actions(): Promise<FrameResult<"actions.read">> {
        return await this.#channel.request("actions.read", {});
    }

    /** Follow how an object appears through the shell while the caller lives, null when missing. */
    appearance(object: ObjectReference): Accessor<ObjectAppearance | null> {
        // read it as the shell last set it
        const key = ObjectReference.key(object);
        this.#join(object);

        return createMemo(() => {
            // read the shell's last answer
            const known = this.#appearances();
            const answer = known.get(key);

            // throw the shell's failure to the reader
            if (answer instanceof Error) {
                throw answer;
            }

            // wait for the shell's first answer
            if (answer === undefined) {
                throw new NotReadyError(null);
            }

            return answer.appearance;
        });
    }

    /** Read an object's title, null when missing, and its address once. */
    async read(
        object: ObjectReference,
    ): Promise<{ readonly title: string | null; readonly address: string }> {
        return await createRoot(async (dispose) => {
            // follow how the object shows until the shell answers
            const appearance = this.appearance(object);
            const shown = await until(() => ({
                title: appearance()?.title ?? null,
                address: this.address(object),
            }));
            dispose();

            return shown;
        });
    }

    /** Count the caller as a reader of an object while the caller lives. */
    #join(object: ObjectReference): void {
        // follow the object for the first reader
        const key = ObjectReference.key(object);
        const readers = this.#readers.get(key);
        this.#readers.set(key, (readers ?? 0) + 1);
        if (readers === undefined) {
            this.#follow(object);
        }

        // stop following it after its last reader, once a reader made anew has joined
        onCleanup(() => {
            this.#readers.set(key, (this.#readers.get(key) ?? 0) - 1);
            queueMicrotask(() => this.#unfollow(object));
        });
    }

    /** Follow an object through the shell, in one message with the others of this task. */
    #follow(object: ObjectReference): void {
        // send them once the task ends
        if (this.#unsent.length === 0) {
            queueMicrotask(() => {
                const objects = this.#unsent;
                this.#unsent = [];
                this.#channel.notify("appearance.follow", { objects });
            });
        }
        this.#unsent.push(object);
    }

    /** Stop following an object without readers, forgetting the shell's answer. */
    #unfollow(object: ObjectReference): void {
        // leave an object read again, or one another reader dropped
        const key = ObjectReference.key(object);
        if (this.#readers.get(key) !== 0) {
            return;
        }

        // forget the answer
        this.#readers.delete(key);
        this.#setAppearances((appearances) => {
            const next = new Map(appearances);
            next.delete(key);

            return next;
        });
        this.#channel.notify("appearance.unfollow", { object });
    }

    /** Read the principals the person may mention from the shell. */
    async principals(): Promise<readonly Choice[]> {
        const { principals } = await this.#channel.request("principals.read", {});

        return principals;
    }

    /** Ask the shell to add a package to the space, false once the person declines. */
    async add(id: PackageId): Promise<boolean> {
        const { isAdded } = await this.#channel.request("installation.add", { package: id });

        return isAdded;
    }

    /** Ask the shell to start one of its actions where the person is. */
    start(action: DeclarationReference): void {
        this.#channel.notify("action.start", { action });
    }

    /** Show a menu over the shell at a box in the app, serving it until the person closes it. */
    menu(anchor: FrameRect, source: MenuSource): Promise<void> {
        this.#closing = this.#show(anchor, source);

        return this.#closing;
    }

    /** Ask the shell to draw a menu, and serve the menu until it closes. */
    async #show(anchor: FrameRect, source: MenuSource): Promise<void> {
        // close the menu before, as an app has one menu at a time
        this.#menu?.close();

        // ask the shell to draw the menu, then follow its entries under the caller's owner
        const entries = untrack(source.entries);
        const shown = this.#channel.request("overlay.show", {
            anchor,
            overlay: { kind: "menu", entries: [...entries] },
        });
        const menu = new ShellMenu(source, entries, getOwner(), this.#channel);
        this.#menu = menu;

        // serve it until the shell answers that it closed
        try {
            await shown;
        } finally {
            // forget it while no later menu replaced it
            menu.close();
            if (this.#menu === menu) {
                this.#menu = null;
            }
        }
    }

    /** Ask the shell to close the app. */
    close(): void {
        this.#channel.notify("frame.close", {});
    }

    /** Tell the shell why the app failed, which it draws in the app's place. */
    fail(failure: Failure): void {
        this.#channel.notify("failure.show", failure);
    }

    /** Hold the app's first content back until the current owner goes. */
    startLoading(): void {
        this.#loads += 1;
        onCleanup(() => this.endLoading());
    }

    /** End a load, showing the app's first content after the last one. */
    endLoading(): void {
        this.#loads -= 1;
        queueMicrotask(() => {
            if (this.#loads === 0) {
                this.showContent();
            }
        });
    }

    /** Tell the shell once that the app's first content is there. */
    showContent(): void {
        if (!untrack(this.#hasContent)) {
            this.#setContent(true);
            this.#channel.notify("content.show", {});
        }
    }

    /** Tell the shell the height of the app's content. */
    resize(height: number): void {
        this.#channel.notify("size.set", { height });
    }

    /** Show a status of the app on its place in the shell. */
    showStatus(entry: StatusEntry): void {
        this.#channel.notify("status.show", entry);
    }

    /** Stop showing a status of the app. */
    hideStatus(status: DeclarationReference): void {
        this.#channel.notify("status.hide", { status });
    }

    /** Send objects and content to an app the person chooses, in a menu at an element. */
    async send(transfer: Transfer, element: Element | null): Promise<void> {
        // read the box of the element
        const box = element?.getBoundingClientRect();
        const anchor =
            box === undefined ? null : { x: box.x, y: box.y, width: box.width, height: box.height };

        // wait for the menu it was chosen in, which returns the focus to the app
        await this.#closing;
        this.#channel.notify("transfer.send", { transfer, anchor });
    }

    /** Show a toast of the app where the person is, answering how it left. */
    async toast(toast: FrameToast): Promise<ToastOutcome> {
        // dismiss the toast when its channel closes
        const { signal } = this.#channel;
        const request = this.#channel.request("toast.show", toast);
        const { outcome } = await request.catch((error: unknown) => {
            if (signal.aborted) {
                return { outcome: "dismissed" as const };
            }

            throw error;
        });

        return outcome;
    }

    /** Dismiss a toast of the app. */
    dismiss(id: string): void {
        this.#channel.notify("toast.dismiss", { id });
    }

    /** Tell the shell each sync of the app, and dismiss and retry what it asks for. */
    sync(sync: SyncState): void {
        // tell each change
        createEffect(sync.sync, (state) => this.#channel.notify("sync.set", state));

        // dismiss and retry through it from now
        this.#sync.resolve(sync);
    }

    /** List the app's visible elements a person tabs to, in order. */
    tabbable(): HTMLElement[] {
        return [...this.root.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) =>
            element.checkVisibility({ visibilityProperty: true }),
        );
    }

    /** Focus the app's page or its first or last element, once one shows. */
    #enter(edge: FrameEdge): void {
        // focus the element at the edge
        this.#entering.abort();
        const element = this.#edge(edge);
        if (element !== undefined) {
            element.focus();

            return;
        }

        // focus the page, then the first element that shows, unless the person moves on
        window.focus();
        const waiting = new AbortController();
        const { signal } = waiting;
        const observer = new MutationObserver(() => {
            if (this.#edge(edge) !== undefined) {
                this.#enter(edge);
            }
        });
        observer.observe(this.root, { childList: true, subtree: true });
        signal.addEventListener("abort", () => observer.disconnect(), { once: true });
        for (const type of ["focusin", "blur", "pointerdown"] as const) {
            window.addEventListener(type, () => waiting.abort(), { signal });
        }
        this.#entering = waiting;
    }

    /** Find the element the focus enters the app at, none before one shows. */
    #edge(edge: FrameEdge): HTMLElement | undefined {
        // take the page's autofocus element going forward, and the route that shows
        const tabbable = this.tabbable();
        const main = tabbable.find((element) => element.hasAttribute("autofocus"));
        const route = this.root.querySelector<HTMLElement>("[data-slot=outlet]") ?? undefined;

        // take the route, the first element or the last
        if (edge === "page") {
            return main ?? route;
        } else if (edge === "first") {
            return main ?? tabbable.at(0);
        } else {
            return tabbable.at(-1);
        }
    }

    /** Type text into the focused field, else into the next one. */
    #type(text: string): void {
        // insert now or wait for the next focus
        const field = document.activeElement;
        if (Shell.#isField(field)) {
            Shell.#insert(field, text);
        } else {
            this.#typed += text;
        }
    }

    /** Give the early keys to a newly focused field. */
    #receive(focused: EventTarget | null): void {
        // take the early keys
        const typed = this.#typed;
        this.#typed = "";

        // insert it into a field
        if (typed !== "" && Shell.#isField(focused)) {
            Shell.#insert(focused, typed);
        }
    }

    /** Check whether an element is an input or a text area. */
    static #isField(
        element: EventTarget | null,
    ): element is HTMLInputElement | HTMLTextAreaElement {
        return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
    }

    /** Insert text at a field's selection and send an input event. */
    static #insert(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
        field.setRangeText(text, field.selectionStart ?? 0, field.selectionEnd ?? 0, "end");
        field.dispatchEvent(
            new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }),
        );
    }
}

/** A menu of the app as the shell shows it: its entries, and each input the shell follows. */
class ShellMenu {
    /** The menu's actions. */
    readonly #source: MenuSource;
    /** The owner whose contexts the menu's inputs read. */
    readonly #owner: Owner | null;
    /** The channel to the shell. */
    readonly #channel: FrameChannel<"frame">;
    /** Each followed input's text and its stop, by its action's key. */
    readonly #follows = new Map<
        string,
        { readonly setText: Setter<string>; readonly dispose: () => void }
    >();
    /** Stop telling the shell the menu's entries. */
    readonly #dispose: () => void;

    /** Serve a menu's entries to the shell as they change from those it shows. */
    constructor(
        source: MenuSource,
        shown: readonly MenuEntry[],
        owner: Owner | null,
        channel: FrameChannel<"frame">,
    ) {
        // tell the shell the entries under the caller's owner, for its contexts
        this.#source = source;
        this.#owner = owner;
        this.#channel = channel;
        this.#dispose = runWithOwner(owner, () =>
            createRoot((dispose) => {
                // tell each change of the entries
                createEffect(source.entries, (entries) => {
                    if (entries !== shown) {
                        channel.notify("overlay.set", {
                            overlay: { kind: "menu", entries: [...entries] },
                        });
                    }
                });

                return dispose;
            }),
        );
    }

    /** Follow an entry's input by a text, or stop at null. */
    follow(action: DeclarationReference, text: string | null): void {
        // stop following
        const key = DeclarationReference.key(action);
        const followed = this.#follows.get(key);
        if (text === null) {
            followed?.dispose();
            this.#follows.delete(key);
        }
        // search by the new text
        else if (followed !== undefined) {
            followed.setText(text);
        }
        // follow the input in a root of its own, while the app still lists it
        else {
            const entry = this.#entry(action);
            if (entry === undefined) {
                return;
            }
            runWithOwner(this.#owner, () =>
                createRoot((dispose) => {
                    // follow the text, telling the shell each change of choices and values
                    const [current, setText] = createSignal<string>(text, { ownedWrite: true });
                    const input = this.#source.follow(entry, current);
                    createEffect(
                        () => ({
                            choices: input
                                .choices()
                                .map((choice) =>
                                    MenuChoice.of(choice, input.shortcut(choice.value)),
                                ),
                            values: input.values(),
                        }),
                        ({ choices, values }) =>
                            this.#channel.notify("menu.input", {
                                action,
                                choices,
                                values: [...values],
                            }),
                    );
                    this.#follows.set(key, { setText, dispose });
                }),
            );
        }
    }

    /** Run an entry, with its input's value where it asks for one, while the app still lists it. */
    run(action: DeclarationReference, value: JsonValue | undefined): void {
        const entry = this.#entry(action);
        if (entry !== undefined) {
            this.#source.run(entry, value);
        }
    }

    /** Show what an entry would do with a value, or stop at undefined, while the app lists it. */
    preview(action: DeclarationReference, value: JsonValue | undefined): void {
        const entry = this.#entry(action);
        if (entry !== undefined) {
            this.#source.preview(entry, value);
        }
    }

    /** Create an object with a title for an entry, refusing one the app no longer lists. */
    async create(action: DeclarationReference, title: string): Promise<JsonValue | undefined> {
        return await this.#source.create(this.#listed(action), title);
    }

    /** Write the command that runs an entry, refusing one the app no longer lists. */
    async command(action: DeclarationReference, value: JsonValue | undefined): Promise<string> {
        return await this.#source.command(this.#listed(action), value);
    }

    /** Stop serving the menu and every input it follows; closing it again does nothing more. */
    close(): void {
        for (const { dispose } of this.#follows.values()) {
            dispose();
        }
        this.#follows.clear();
        this.#dispose();
    }

    /** Read the entry of an action, refusing one the app no longer lists. */
    #listed(action: DeclarationReference): MenuEntry {
        return present(this.#entry(action), `the menu entry '${DeclarationReference.key(action)}'`);
    }

    /** Read the entry of an action, undefined once the app no longer lists it. */
    #entry(action: DeclarationReference): MenuEntry | undefined {
        const key = DeclarationReference.key(action);

        return untrack(this.#source.entries).find(
            (entry) => DeclarationReference.key(entry.action) === key,
        );
    }
}

/** The shell around the framed app, null for an app no shell frames. */
export const ShellContext = createContext<Shell | null>(null);

/** Read the shell around the framed app, null for an app no shell frames. */
export function useShell(): Shell | null {
    return useContext(ShellContext);
}

/** How the shell or a scenario presents the view's installation, null while unknown. */
export const InstallationContext = createContext<Accessor<FrameAppearance | null>>(() => null);

/** Read how the view's installation is presented, null while unknown. */
export function useInstallation(): Accessor<FrameAppearance | null> {
    return useContext(InstallationContext);
}

/** Read the room the shell's controls take from the view's header, none outside a shell. */
export function useHeaderInset(): Accessor<HeaderInset> {
    const shell = useShell();

    return () => shell?.headerInset() ?? NO_INSET;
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
    const { context, authorization } = untrack(useMount());
    const shell = new Shell(
        host,
        context,
        useActions(),
        useSettingPreview(),
        usePageWindow(),
        environment,
        signal,
    );

    // connect the app to its shell
    if (authorization !== null) {
        shell.authorize(authorization);
    }
    const sync = useSync();
    connect(shell, host, sync, signal);

    // show the app with its first content
    onSettled(() => shell.endLoading());
    createEffect(
        () => ObjectConnectionState.isOffline(sync.sync().connection),
        (isOffline) => {
            if (isOffline) {
                shell.showContent();
            }
        },
    );
    new Timeout().set(() => shell.showContent(), CONTENT_WAIT);

    // give the app the shell's presentation and navigation, and tell the shell a failure
    return createComponent(ShellContext, {
        value: shell,
        get children() {
            return createComponent(InstallationContext, {
                value: shell.installation,
                get children() {
                    return createComponent(EnvironmentContext, {
                        value: { ...environment, navigation: shell.navigation },
                        get children() {
                            return createComponent(PageEntryContext, {
                                value: new PageEntry(shell.navigation),
                                get children() {
                                    return createComponent(Errored, {
                                        fallback: (thrown: () => unknown) => {
                                            shell.fail(Failure.of(thrown()));

                                            return null;
                                        },
                                        get children() {
                                            return properties.children;
                                        },
                                    });
                                },
                            });
                        },
                    });
                },
            });
        },
    });
}

/** Tell a shell the app's statuses, sync, actions, focus and height until the signal aborts. */
function connect(shell: Shell, host: ViewHost, sync: SyncState, signal: AbortSignal): void {
    // read the app's statuses, actions and localization
    const statuses = useStatuses();
    const actions = useActions();
    const localization = useLocale();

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
                    shell.showStatus(entry);
                }
            }

            // hide the gone ones
            for (const [key, entry] of shown) {
                if (!next.has(key)) {
                    shell.hideStatus(entry.status);
                }
            }
            shown = next;
        },
    );

    // tell each change of the sync, and dismiss what the shell dismisses
    shell.sync(sync);

    // describe the actions where the person is, each in its own memo, leaving out the palette
    const entries = mapArray(
        () => actions.actions(actions.last()).filter((action) => action !== palette),
        (action) => createMemo(() => actions.paletteEntry(action, actions.last(), localization())),
    );
    const listing = createMemo(() => entries().map((entry) => entry()), {
        equals: (one, other) => canonicalize(one) === canonicalize(other),
    });

    // list them once they change
    createEffect(listing, {
        effect: (listed) => shell.list(listed),
        error: (error) => {
            ViewState.report(error);
        },
    });

    // copy the address of the one object the person is on, at the shell's origin
    const stop = actions.handle(copyLink, {
        run: async ({ values: { object } }) => {
            // write the address
            const formats = shell.read(object).then(({ title, address }) => {
                const texts = new Map<string, string>();
                Transfer.write(
                    { objects: [{ object, title: title ?? address }], content: {}, name: null },
                    { setData: (type, text) => void texts.set(type, text) },
                    () => address,
                );

                return texts;
            });
            const blob = async (type: string) =>
                new Blob([(await formats).get(type) ?? ""], { type });
            await writeClipboard([
                new ClipboardItem({
                    "text/html": blob("text/html"),
                    "text/plain": blob("text/plain"),
                }),
            ]);

            // tell the person, in the place of the last such toast
            const toast = shell.toast({
                id: copyLink.name,
                type: "default",
                icon: copyLink.icon ?? null,
                title: t.context("title")`Link copied`,
                description: null,
                button: null,
                isLasting: false,
            });
            void toast.catch(reportError);
        },
    });
    signal.addEventListener("abort", stop, { once: true });

    // send what the person selected to another app
    const stopSending = actions.handle(sendTo, {
        run: async ({ element, values }) => {
            // read the title of each object
            const objects = await Promise.all(
                [values.objects].flat().map(async (object) => ({
                    object,
                    title: (await shell.read(object)).title ?? shell.address(object),
                })),
            );
            await shell.send({ objects, content: {}, name: null }, element);
        },
    });
    signal.addEventListener("abort", stopSending, { once: true });

    // take what other apps send
    connectTransfer(shell, signal);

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

        // hand it an Escape nothing in the app took, last on the way up
        window.addEventListener(
            "keydown",
            (event) => {
                if (event.key === "Escape" && !event.defaultPrevented && !isEscapeTaken()) {
                    shell.escape();
                }
            },
            { signal },
        );

        // tell it the content's height as it changes
        const observer = new ResizeObserver(() =>
            shell.resize(document.documentElement.scrollHeight),
        );
        observer.observe(document.documentElement);
        signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    }
}
