import { DeclarationReference } from "@destack/package/declare";
import {
    createEffect,
    createMemo,
    createRoot,
    createSignal,
    getOwner,
    onCleanup,
    type Signal,
} from "../solid/reactive.ts";
import { ViewState } from "../declare/state.ts";
import type { FrameParameters } from "./method.ts";

/** The methods both sides of a frame follow each other's actions with. */
type FrameActionMethod = "action.follow" | "action.unfollow" | "action.set";

/** The actions both sides of a frame follow on each other. */
export class FrameActions {
    /** Notify the other side. */
    readonly #notify: <Name extends FrameActionMethod>(
        method: Name,
        parameters: FrameParameters<Name>,
    ) => void;
    /** Whether this side runs an action now. */
    readonly #isEnabled: (action: DeclarationReference) => boolean;
    /** Whether the other side runs each action read here, false before it answers, by key. */
    readonly #answers = new Map<string, Signal<boolean>>();
    /** How many readers follow each action here, by key. */
    readonly #readers = new Map<string, number>();
    /** What ends the answers of each action the other side follows, by key. */
    readonly #followed = new Map<string, () => void>();

    /** Answer the other side by what this side runs. */
    constructor(options: {
        readonly notify: <Name extends FrameActionMethod>(
            method: Name,
            parameters: FrameParameters<Name>,
        ) => void;
        readonly isEnabled: (action: DeclarationReference) => boolean;
    }) {
        this.#notify = options.notify;
        this.#isEnabled = options.isEnabled;
    }

    /** Start a channel until its signal aborts. */
    open(signal: AbortSignal): void {
        // stop the answers of the former channel
        this.#stop();
        signal.addEventListener("abort", () => this.#stop(), { once: true });

        // follow again what is read here
        for (const key of this.#readers.keys()) {
            this.set(DeclarationReference.ofKey(key), false);
            this.#notify("action.follow", { action: DeclarationReference.ofKey(key) });
        }
    }

    /** Read whether the other side runs an action, following it while the caller lives. */
    isEnabled(action: DeclarationReference): boolean {
        // follow it for its first reader
        const key = DeclarationReference.key(action);
        const answer = this.#answers.get(key) ?? createSignal(false, { ownedWrite: true });
        this.#answers.set(key, answer);
        if (getOwner() !== null) {
            const readers = this.#readers.get(key);
            this.#readers.set(key, (readers ?? 0) + 1);
            if (readers === undefined) {
                this.#notify("action.follow", { action });
            }

            // drop it after its last reader
            onCleanup(() => {
                this.#readers.set(key, (this.#readers.get(key) ?? 0) - 1);
                queueMicrotask(() => this.#drop(action));
            });
        }
        const [isEnabled] = answer;

        return isEnabled();
    }

    /** Take the other side's answer for an action read here. */
    set(action: DeclarationReference, isEnabled: boolean): void {
        const [, setEnabled] = this.#answers.get(DeclarationReference.key(action)) ?? [];
        setEnabled?.(isEnabled);
    }

    /** Tell the other side whether an action runs here, now and at each change. */
    follow(action: DeclarationReference): void {
        // follow it once
        const key = DeclarationReference.key(action);
        if (this.#followed.has(key)) {
            return;
        }
        const dispose = createRoot((stop) => {
            const enabled = createMemo(() => this.#isEnabled(action));
            createEffect(enabled, {
                effect: (isEnabled) => this.#notify("action.set", { action, isEnabled }),
                error: (error) => {
                    ViewState.report(error);
                },
            });

            return stop;
        });
        this.#followed.set(key, dispose);
    }

    /** Stop telling the other side of an action. */
    unfollow(action: DeclarationReference): void {
        const key = DeclarationReference.key(action);
        this.#followed.get(key)?.();
        this.#followed.delete(key);
    }

    /** Forget an action without readers. */
    #drop(action: DeclarationReference): void {
        const key = DeclarationReference.key(action);
        if (this.#readers.get(key) === 0) {
            this.#readers.delete(key);
            this.#answers.delete(key);
            this.#notify("action.unfollow", { action });
        }
    }

    /** Stop every answer to the other side. */
    #stop(): void {
        for (const dispose of this.#followed.values()) {
            dispose();
        }
        this.#followed.clear();
    }
}
