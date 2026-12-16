import { Failure } from "@destack/error";
import type { DeclarationReference } from "@destack/package/declare";
import { t } from "@destack/locale";
import type { ViewPanel, ViewPath } from "@destack/package/manifest";
import type { ObjectReference } from "@destack/sync";
import { canonicalize, type JsonObject, present } from "@destack/schema";
import { createContext, useContext } from "../solid/context.ts";
import { type Accessor, createEffect, createSignal } from "../solid/reactive.ts";
import type { ActionAnswer, ActionRegistry } from "../page/action.ts";
import { StatusRegistry, type StatusEntry } from "../status/status.ts";
import { type Keybinding, ObjectSync } from "@destack/object";
import type { LocationState } from "../location/location.ts";
import type { Log } from "@destack/telemetry";
import { FrameChannel, type FrameHandlers } from "./channel.ts";
import { ViewState } from "../declare/state.ts";
import type {
    FrameAction,
    FrameDirection,
    FrameDocument,
    FrameEntry,
    FrameResult,
    FrameEdge,
    FrameLifecycle,
    FrameSync,
    FramePlacement,
    FrameQuestion,
} from "./method.ts";

/** The name of the inspector each frame draws where its view declares no end panel. */
const INSPECTOR = "inspector";

/** The panels each frame draws in a region its view leaves empty. */
const FRAME_PANELS: readonly ViewPanel[] = [
    { name: INSPECTOR, title: t.context("title")`Inspector`, region: "end" },
];

/** What a shell does for a framed app: move its entries, open objects, handle keys and focus. */
export interface FrameShell {
    /** Move the app's entries to a path below its view, adding or replacing an entry. */
    readonly navigate: (
        path: ViewPath,
        history: "push" | "replace",
        state: LocationState | null,
    ) => void;
    /** Step through the app's entries by a number at once, back for a negative one. */
    readonly traverse: (delta: number) => void;
    /** Open an object the app does not show, in its own app. */
    readonly open: (object: ObjectReference, placement: FramePlacement) => void;
    /** Run a keybinding the shell forwarded from the person's press in the app. */
    readonly run: (keybinding: Keybinding) => void;
    /** Take focus as it leaves the app. */
    readonly blur: (direction: FrameDirection) => void;
    /** Prompt the person for an action's inputs where they work, null once they cancel. */
    readonly prompt: (question: FrameQuestion) => Promise<ActionAnswer | null>;
    /** Read the shell's actions where the person is, and the objects they selected there. */
    readonly actions: () => Promise<FrameResult<"actions.read">>;
    /** Start an action of the shell where the person is, once the app closes. */
    readonly start: (action: DeclarationReference) => void;
    /** Close the app. */
    readonly close: () => void;
}

/** A framed app as its shell sees it: what it shows and runs, and its status. */
export class Frame {
    /** The name of the frame's own inspector. */
    static readonly inspector = INSPECTOR;

    /** List a view's panels, with each frame's own in the regions the view leaves empty. */
    static panels(declared: readonly ViewPanel[]): readonly ViewPanel[] {
        // add each frame panel whose region the view declares none in
        const own = FRAME_PANELS.filter((panel) =>
            declared.every(({ region }) => region !== panel.region),
        );

        return [...declared, ...own];
    }

    /** What the app shows, null until it says. */
    readonly document: Accessor<FrameDocument | null>;
    /** The actions the app runs where the person is. */
    readonly actions: Accessor<readonly FrameAction[]>;
    /** The app's statuses, in the order they first showed, each action running in the app. */
    readonly statuses = new StatusRegistry((action, input) => {
        this.run(action, input).catch((error: unknown) => globalThis.reportError(error));
    });
    /** The app's sync, connecting until it sets its own. */
    readonly sync: Accessor<FrameSync>;
    /** The height of the app's content, null until it says. */
    readonly size: Accessor<number | null>;
    /** Why the app failed to load, connect or attach, null once a channel opens. */
    readonly failure: Accessor<Failure | null>;
    /** Whether the app painted its first content since it last opened a channel. */
    readonly isShown: Accessor<boolean>;
    /** What the shell does for the app. */
    readonly #shell: FrameShell;
    /** Set what the app says of itself. */
    readonly #set: {
        readonly document: (document: FrameDocument | null) => void;
        readonly actions: (actions: readonly FrameAction[]) => void;
        readonly sync: (sync: FrameSync) => void;
        readonly size: (height: number | null) => void;
        readonly failure: (failure: Failure | null) => void;
        readonly isShown: (isShown: boolean) => void;
    };
    /** How present the shell shows the app, sent to each new channel. */
    #lifecycle: FrameLifecycle = "active";
    /** The shell's keybindings, sent to each new channel. */
    #keybindings: readonly Keybinding[] = [];
    /** The entry the shell shows the app at, sent to each new channel, none before the first. */
    #entry: FrameEntry | undefined;
    /** The element framing the app, none before it attaches. */
    #element: HTMLElement | undefined;
    /** The channel the app opened last, awaited by requests. */
    #channel = Promise.withResolvers<FrameChannel<"shell">>();
    /** Whether the app opened a channel since it last loaded. */
    #isOpen = false;
    /** When the app last opened a channel, in milliseconds of the page's clock. */
    #openedAt = 0;

    /** Create the frame of an app that opened no channel yet. */
    constructor(shell: FrameShell) {
        // know nothing of the app until it says, connecting and active
        this.#shell = shell;
        const owned = { ownedWrite: true };
        const [document, setDocument] = createSignal<FrameDocument | null>(null, owned);
        const [actions, setActions] = createSignal<readonly FrameAction[]>([], owned);
        const [sync, setSync] = createSignal<FrameSync>(ObjectSync.connecting, owned);
        const [size, setSize] = createSignal<number | null>(null, owned);
        const [failure, setFailure] = createSignal<Failure | null>(null, owned);
        const [isShown, setShown] = createSignal(false, owned);
        this.document = document;
        this.actions = actions;
        this.sync = sync;
        this.size = size;
        this.failure = failure;
        this.isShown = isShown;
        this.#set = {
            document: (next) => void setDocument(next),
            actions: (next) => void setActions(next),
            sync: (next) => void setSync(next),
            size: (next) => void setSize(next),
            failure: (next) => void setFailure(next),
            isShown: (next) => void setShown(next),
        };
    }

    /** Accept each channel of a framed app until the signal aborts, logging each one's steps. */
    attach(element: HTMLIFrameElement, signal: AbortSignal, log: Log): void {
        this.#element = element;
        FrameChannel.accept(
            element,
            this.#handlers(log),
            signal,
            (channel) => this.#open(channel, log),
            (failure) => this.fail(failure, log),
        );
    }

    /** Follow a mounted app in its element on a port until the signal aborts. */
    connect(port: MessagePort, element: HTMLElement, signal: AbortSignal, log: Log): void {
        this.#element = element;
        this.#open(new FrameChannel(port, this.#handlers(log), signal), log);
    }

    /** Follow what the app says on its channel. */
    #handlers(log: Log): FrameHandlers<"shell"> {
        return {
            "navigation.navigate": ({ path, history, state }) =>
                this.#shell.navigate(path, history, state),
            "navigation.traverse": ({ delta }) => this.#shell.traverse(delta),
            "document.set": (document: FrameDocument) => this.#set.document(document),
            "actions.set": ({ actions }: { readonly actions: readonly FrameAction[] }) =>
                this.#set.actions(actions),
            "object.open": (opened: {
                readonly object: ObjectReference;
                readonly placement: FramePlacement;
            }) => this.#shell.open(opened.object, opened.placement),
            "keybinding.run": (keybinding: Keybinding) => this.#shell.run(keybinding),
            "focus.leave": ({ direction }: { readonly direction: FrameDirection }) =>
                this.#shell.blur(direction),
            "size.set": ({ height }: { readonly height: number }) => this.#set.size(height),
            "status.show": (entry: StatusEntry) => this.statuses.show(entry),
            "status.hide": ({ status }: { readonly status: DeclarationReference }) =>
                this.statuses.hide(status),
            "sync.set": (sync: FrameSync) => this.#set.sync(sync),
            "content.show": () => {
                // show the app, and log how long it showed nothing
                this.#set.isShown(true);
                const blank = (performance.now() - this.#openedAt) / 1000;
                log.info("destack.frame.shown", {
                    ...this.#attributes(),
                    "destack.frame.duration": blank,
                });
            },
            "action.prompt": (question: FrameQuestion) => this.#shell.prompt(question),
            "actions.read": async () => await this.#shell.actions(),
            "action.start": ({ action }: { readonly action: DeclarationReference }) =>
                this.#shell.start(action),
            "frame.close": () => this.#shell.close(),
        };
    }

    /** Forget why the app failed, before its element loads it again. */
    clearFailure(): void {
        this.#set.failure(null);
    }

    /** Show and log why the frame shows no app, reporting an unexpected failure. */
    fail(error: unknown, log: Log): void {
        const failure = ViewState.report(error);
        this.#set.failure(failure);
        log.info("destack.frame.failed", { ...this.#attributes(), ...Failure.attributes(failure) });
    }

    /** Read the attributes of the frame's records: its element's kind and title, once attached. */
    #attributes(): Record<string, string> {
        // read nothing before it attaches
        const element = this.#element;
        if (element === undefined) {
            return {};
        }
        // read an iframe's title
        else if (element instanceof HTMLIFrameElement) {
            return { "destack.frame.kind": "frame", "destack.frame.title": element.title };
        }
        // read a mounted region's label
        else {
            return {
                "destack.frame.kind": "mount",
                "destack.frame.title": element.ariaLabel ?? "",
            };
        }
    }

    /** Switch to an app's new channel. */
    #open(channel: FrameChannel<"shell">, log: Log): void {
        // log the channel, and its close with how long it stayed open
        const openedAt = performance.now();
        this.#openedAt = openedAt;
        log.info("destack.frame.opened", this.#attributes());
        channel.signal.addEventListener(
            "abort",
            () => {
                const open = (performance.now() - openedAt) / 1000;
                log.info("destack.frame.closed", {
                    ...this.#attributes(),
                    "destack.frame.duration": open,
                });
            },
            { once: true },
        );

        // forget what the app said before, and forward the shell's keybindings and lifecycle
        this.#set.failure(null);
        this.#set.isShown(false);
        this.statuses.clear();
        this.#set.actions([]);
        channel.notify("keybindings.forward", { keybindings: [...this.#keybindings] });
        channel.notify("lifecycle.set", { state: this.#lifecycle });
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

    /** Ask the app to move to its screen showing an object after it opens a channel. */
    async navigate(object: ObjectReference): Promise<void> {
        const channel = await this.#channel.promise;
        await channel.request("object.show", { object });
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

    /** Remove a refused change of the app once its person dismisses it. */
    async dismiss(id: string): Promise<void> {
        const channel = await this.#channel.promise;
        await channel.request("sync.dismiss", { id });
    }

    /** Start an action of the app with input values where the person is, like a click. */
    async run(action: DeclarationReference, input: JsonObject): Promise<void> {
        const channel = await this.#channel.promise;
        await channel.request("action.run", { action, input });
    }

    /** Prompt the person in the app for an action's inputs, null once they cancel. */
    async prompt(question: FrameQuestion): Promise<ActionAnswer | null> {
        const channel = await this.#channel.promise;

        return channel.request("action.prompt", question);
    }

    /** Move focus into the app, to its first or last element, else onto its frame. */
    focus(edge: FrameEdge): void {
        // focus the frame itself before the app opened a channel
        if (!this.#isOpen) {
            this.#element?.focus();
        }
        // else the app's element at the edge
        else {
            this.#channel.promise
                .then((channel) => channel.notify("focus.enter", { edge }))
                .catch(reportError);
        }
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

/** The frames a view shows its apps in, while each is on the page. */
export class FrameRegistry {
    /** The frames, in the order they came. */
    readonly frames: Accessor<readonly Frame[]>;
    /** Change the frames from the last ones written. */
    readonly #change: (change: (frames: readonly Frame[]) => readonly Frame[]) => void;

    /** The view's actions, their keybindings run in the view after each frame's own. */
    readonly #actions: ActionRegistry;

    /** Create a registry without frames, forwarding the keybindings of the view's actions. */
    constructor(actions: ActionRegistry) {
        // start without frames, with the view's actions
        const [frames, setFrames] = createSignal<readonly Frame[]>([], { ownedWrite: true });
        this.frames = frames;
        this.#change = (change) => void setFrames(change);
        this.#actions = actions;
    }

    /** Add a frame until the signal aborts, forwarding it the view's keybindings meanwhile. */
    adopt(frame: Frame, signal: AbortSignal): void {
        // forward the keybindings as they change
        const actions = this.#actions;
        createEffect(() => actions.actions(null).flatMap((action) => actions.keybindings(action)), {
            effect: (keybindings) => frame.forward(keybindings),
            error: (error) => {
                ViewState.report(error);
            },
        });

        // list the frame until it goes
        this.#change((frames) => [...frames, frame]);
        signal.addEventListener(
            "abort",
            () => this.#change((frames) => frames.filter((each) => each !== frame)),
            { once: true },
        );
    }
}

/** The frames of the nearest mounted view, null outside one. */
export const FrameContext = createContext<FrameRegistry | null>(null);

/** Follow the frames of the nearest mounted view, failing once read outside one. */
export function useFrames(): Accessor<FrameRegistry> {
    const frames = useContext(FrameContext);

    return () => present(frames, "the frames of a mounted view");
}
