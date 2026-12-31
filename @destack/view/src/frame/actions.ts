import { DeclarationReference } from "@destack/package/declare";
import { JsonValue } from "@destack/schema";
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
import { ActionStatus } from "../page/action.ts";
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
    /** Read what an action does on this side now. */
    readonly #status: (action: DeclarationReference) => ActionStatus;
    /** What each action read here does on the other side, nothing before it answers, by key. */
    readonly #answers = new Map<string, Signal<ActionStatus>>();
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
        readonly status: (action: DeclarationReference) => ActionStatus;
    }) {
        this.#notify = options.notify;
        this.#status = options.status;
    }

    /** Start a channel until its signal aborts. */
    open(signal: AbortSignal): void {
        // stop the answers of the former channel
        this.#stop();
        signal.addEventListener("abort", () => this.#stop(), { once: true });

        // follow again what is read here
        for (const key of this.#readers.keys()) {
            this.set(DeclarationReference.ofKey(key), ActionStatus.none);
            this.#notify("action.follow", { action: DeclarationReference.ofKey(key) });
        }
    }

    /** Read what an action does on the other side, following it while the caller lives. */
    status(action: DeclarationReference): ActionStatus {
        // follow it for its first reader
        const key = DeclarationReference.key(action);
        const answer =
            this.#answers.get(key) ??
            createSignal<ActionStatus>(ActionStatus.none, {
                ownedWrite: true,
                equals: (one, other) => JsonValue.equals(one, other),
            });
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
        const [status] = answer;

        return status();
    }

    /** Take the other side's answer for an action read here. */
    set(action: DeclarationReference, status: ActionStatus): void {
        const [, setStatus] = this.#answers.get(DeclarationReference.key(action)) ?? [];
        setStatus?.(status);
    }

    /** Tell the other side what an action does here, now and at each change. */
    follow(action: DeclarationReference): void {
        // follow it once
        const key = DeclarationReference.key(action);
        if (this.#followed.has(key)) {
            return;
        }
        const dispose = createRoot((stop) => {
            const followed = createMemo(() => this.#status(action), {
                equals: (one, other) => JsonValue.equals(one, other),
            });
            createEffect(followed, {
                effect: (status) => this.#notify("action.set", { action, status }),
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
