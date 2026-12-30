import { Uuid } from "@destack/schema";
import type { Environment } from "@destack/environment";
import type { IconName } from "@destack/icon";
import { type Accessor, createSignal, type Setter, untrack } from "@destack/view";
import type { FrameToast, Shell, ToastOutcome, ToastText, ToastType } from "@destack/view/frame";

/** The button a toast shows beside its text. */
export interface ToastButton {
    /** The text of the button. */
    readonly label: ToastText;
    /** Handle a click. */
    readonly onClick: () => Promise<void> | void;
}

/** The options of a toast. */
export interface ToastOptions {
    /** The id of the toast, which a later toast with the same id replaces. */
    readonly id?: string;
    /** The icon of a toast of the default kind, such as its action's. */
    readonly icon?: IconName | undefined;
    /** The text under the title. */
    readonly description?: ToastText;
    /** Whether the toast stays until dismissed, as an error or loading work does. */
    readonly isLasting?: boolean;
    /** The button, such as undo. */
    readonly action?: ToastButton;
    /** Handle the toast leaving, by a person, on its own or for one with its id. */
    readonly onDismiss?: () => void;
}

/** A toast in the toaster. */
export interface Toast extends ToastOptions {
    /** The id of the toast. */
    readonly id: string;
    /** The kind of the toast. */
    readonly type: ToastType;
    /** The main text. */
    readonly title: ToastText;
}

/** The texts a promise's toast shows while pending, once fulfilled and once rejected. */
export interface ToastPromiseMessages<Value> {
    /** The text while the promise is pending. */
    readonly loading: ToastText;
    /** The text once the promise fulfils, or the text written from its value. */
    readonly success: ToastText | ((value: Value) => ToastText);
    /** The text once the promise rejects, or the text written from its reason. */
    readonly error: ToastText | ((reason: unknown) => ToastText);
}

/** The shell framing a page, as its toasts use it. */
type ToastShell = Pick<Shell, "toast" | "dismiss">;

/** The toasts of a toaster. */
export class ToastManager {
    /** The toasts, newest first, the dismissed ones until they have slid out. */
    readonly toasts: Accessor<readonly Toast[]>;
    /** The ids of the dismissed toasts still sliding out. */
    readonly leaving: Accessor<ReadonlySet<string>>;
    /** Replace the toasts. */
    readonly #setToasts: Setter<readonly Toast[]>;
    /** Replace the ids of the toasts sliding out. */
    readonly #setLeaving: Setter<ReadonlySet<string>>;
    /** The ids of muted toasts, one entry per caller. */
    readonly #muted: Accessor<readonly string[]>;
    /** Set the muted ids. */
    readonly #setMuted: Setter<readonly string[]>;
    /** The shell framing the page, which draws the toasts in its place, null in a window's page. */
    readonly #shell: ToastShell | null;
    /** The prefix of the page's ids at its shell. */
    readonly #prefix: string;
    /** The number of toasts shown so far, which numbers the next toast without an id. */
    #count = 0;

    /** Create the toasts of a toaster, drawn by the shell framing its page. */
    constructor(shell: ToastShell | null, { random }: Pick<Environment, "random">) {
        // prefix the page's toasts at its shell
        this.#shell = shell;
        this.#prefix = Uuid.v4(random);

        // start without toasts
        const [toasts, setToasts] = createSignal<readonly Toast[]>([], { ownedWrite: true });
        const [leaving, setLeaving] = createSignal<ReadonlySet<string>>(new Set(), {
            ownedWrite: true,
        });
        const [muted, setMuted] = createSignal<readonly string[]>([], { ownedWrite: true });
        this.toasts = toasts;
        this.leaving = leaving;
        this.#setToasts = setToasts;
        this.#setLeaving = setLeaving;
        this.#muted = muted;
        this.#setMuted = setMuted;
    }

    /** Show a toast, returning its id. */
    show(title: ToastText, options?: ToastOptions): string {
        return this.#add(title, "default", options).id;
    }

    /** Show a toast of a success, returning its id. */
    success(title: ToastText, options?: ToastOptions): string {
        return this.#add(title, "success", options).id;
    }

    /** Show a toast of an error, which stays until dismissed, returning its id. */
    error(title: ToastText, options?: ToastOptions): string {
        return this.#add(title, "error", options).id;
    }

    /** Show a toast of a warning, returning its id. */
    warning(title: ToastText, options?: ToastOptions): string {
        return this.#add(title, "warning", options).id;
    }

    /** Show a toast of information, returning its id. */
    info(title: ToastText, options?: ToastOptions): string {
        return this.#add(title, "info", options).id;
    }

    /** Show a toast of work in progress, which stays until replaced or dismissed. */
    loading(title: ToastText, options?: ToastOptions): string {
        return this.#add(title, "loading", options).id;
    }

    /** Show a loading toast while a promise is pending, and its outcome once it settles. */
    promise<Value>(
        promise: Promise<Value>,
        messages: ToastPromiseMessages<Value>,
        options?: ToastOptions,
    ): Promise<Value> {
        // turn the loading toast into the outcome
        const id = this.loading(messages.loading, options);
        const { success, error } = messages;
        void promise.then(
            (value) =>
                this.success(typeof success === "function" ? success(value) : success, {
                    ...options,
                    id,
                }),
            (reason: unknown) =>
                this.error(typeof error === "function" ? error(reason) : error, { ...options, id }),
        );

        return promise;
    }

    /** Show a framed app's toast, one with a button until its app closes. */
    async receive(toast: FrameToast, signal: AbortSignal): Promise<ToastOutcome> {
        // answer how it leaves
        const { id, type, icon, title, description, button, isLasting } = toast;
        const { promise: outcome, resolve } = Promise.withResolvers<ToastOutcome>();
        const shown = this.#add(title, type, {
            id,
            icon: icon ?? undefined,
            isLasting,
            ...(description === null ? {} : { description }),
            ...(button === null
                ? {}
                : { action: { label: button, onClick: () => resolve("pressed") } }),
            onDismiss: () => resolve("dismissed"),
        });

        // dismiss it with the app its button runs in
        const close = () => this.#leave(shown);
        if (button !== null) {
            signal.addEventListener("abort", close, { once: true });
        }

        return await outcome.finally(() => signal.removeEventListener("abort", close));
    }

    /** Dismiss a toast, or every toast without an id, sliding each out and telling it. */
    dismiss(id?: string): void {
        // skip toasts already sliding out
        const leaving = untrack(this.leaving);
        const dismissed = untrack(this.toasts).filter(
            (entry) => (id === undefined || entry.id === id) && !leaving.has(entry.id),
        );
        this.#setLeaving((ids) => new Set([...ids, ...dismissed.map((entry) => entry.id)]));
        for (const entry of dismissed) {
            this.#shell?.dismiss(this.#idOf(entry));
            entry.onDismiss?.();
        }
    }

    /** Mute a toast until the returned function runs. */
    mute(id: string): () => void {
        this.#setMuted((ids) => [...ids, id]);

        return () => {
            this.#setMuted((ids) => ids.toSpliced(ids.indexOf(id), 1));
        };
    }

    /** Report whether a toast is muted. */
    isMuted(id: string): boolean {
        return this.#muted().includes(id);
    }

    /** Remove a dismissed toast once it has slid out, unless it was shown again meanwhile. */
    remove(id: string): void {
        // leave a toast shown again in place
        if (!this.leaving().has(id)) {
            return;
        }
        this.#setLeaving((ids) => new Set([...ids].filter((each) => each !== id)));
        this.#setToasts((toasts) => toasts.filter((entry) => entry.id !== id));
    }

    /** Add a toast first, or replace the one with the same id in place. */
    #add(title: ToastText, type: ToastType, options: ToastOptions = {}): Toast {
        // take the id given, else the next one
        this.#count += 1;
        const id = options.id ?? `toast-${String(this.#count)}`;
        const shown: Toast = { ...options, id, type, title };

        // replace the one with its id, or add it
        const replaced = untrack(this.toasts).find((entry) => entry.id === id);
        this.#setLeaving((ids) => new Set([...ids].filter((each) => each !== id)));
        this.#setToasts((toasts) =>
            toasts.some((entry) => entry.id === id)
                ? toasts.map((entry) => (entry.id === id ? shown : entry))
                : [shown, ...toasts],
        );
        replaced?.onDismiss?.();

        // leave the drawing to the shell framing the page
        if (this.#shell !== null) {
            void this.#forward(shown, this.#shell).catch(reportError);
        }

        return shown;
    }

    /** Show a toast at the shell framing the page, handling how it leaves there. */
    async #forward(shown: Toast, shell: ToastShell): Promise<void> {
        // show it there
        const { type, icon = null, title, description = null, action, isLasting = false } = shown;
        const button = action?.label ?? null;
        const id = this.#idOf(shown);
        const outcome = await shell.toast({
            id,
            type,
            icon,
            title,
            description,
            button,
            isLasting,
        });

        // run its button, then dismiss it
        if (outcome === "pressed") {
            await action?.onClick();
        }
        this.#leave(shown);
    }

    /** Dismiss a toast, unless another one replaced it. */
    #leave(shown: Toast): void {
        if (untrack(this.toasts).includes(shown)) {
            this.dismiss(shown.id);
        }
    }

    /** Read a toast's id at the shell framing the page. */
    #idOf({ id }: Toast): string {
        return `${this.#prefix} ${id}`;
    }
}
