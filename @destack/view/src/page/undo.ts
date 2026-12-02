import type { Action } from "@destack/object";
import type { ObjectReplica } from "@destack/object/client";
import { type Accessor, createSignal, type Setter } from "solid-js";

/** The undo and redo of one scope's node. */
type UndoStack = ObjectReplica["$undoStack"];

/** The events starting a new gesture, which closes every open group. */
const GESTURES = ["pointerdown", "focusin", "paste", "drop", "cut"] as const;

/** The events of a person's next intent, which end the action run before them. */
const INTENTS = ["pointerdown", "keydown", "paste", "drop", "cut"] as const;

/** An action a person ran, and the element they ran it at, which undo and redo focus again. */
export interface ActionRun {
    /** The action. */
    readonly action: Action;
    /** The element it ran at, none for the page. */
    readonly place: Element | null;
}

/** A page's undo across its scopes' stacks, each group assigned to the run that started it. */
export class PageUndo {
    /** The undo stacks of the page's clients. */
    readonly stacks: readonly UndoStack[];
    /** Whether any stack has a group to undo. */
    readonly canUndo: Accessor<boolean>;
    /** Whether any stack has a group to redo. */
    readonly canRedo: Accessor<boolean>;
    /** The action run each undo group started under, by group. */
    readonly #runs = new Map<string, ActionRun>();
    /** The run whose changes start groups until the next gesture, none outside a run. */
    #acting: ActionRun | undefined = undefined;
    /** Set what each stack can undo and redo, by stack. */
    readonly #setStates: Setter<
        readonly { readonly canUndo: boolean; readonly canRedo: boolean }[]
    >;

    /** Undo across some stacks, nothing to undo or redo until their first reads arrive. */
    constructor(stacks: readonly UndoStack[]) {
        // start with nothing to undo or redo on any stack
        this.stacks = stacks;
        const [states, setStates] = createSignal<
            readonly { readonly canUndo: boolean; readonly canRedo: boolean }[]
        >(stacks.map(() => ({ canUndo: false, canRedo: false })));
        this.canUndo = () => states().some((state) => state.canUndo);
        this.canRedo = () => states().some((state) => state.canRedo);
        this.#setStates = setStates;
    }

    /** Start an action run, whose changes until the next intent go to groups assigned to it. */
    act(run: ActionRun): void {
        this.#acting = run;
    }

    /** Undo the latest group of any stack, focusing where its action ran. */
    async undo(): Promise<ActionRun | null | undefined> {
        return this.#toggle("done");
    }

    /** Redo the latest undone group of any stack, focusing where its action ran. */
    async redo(): Promise<ActionRun | null | undefined> {
        return this.#toggle("undone");
    }

    /**
     * Toggle the latest group in a state, focusing where its action ran.
     *
     * Resolve its run, null for a group no action started, or none without a group.
     */
    async #toggle(state: "done" | "undone"): Promise<ActionRun | null | undefined> {
        // take the newest group in the state
        const latest = await this.#latest(state);
        if (latest === undefined) {
            return undefined;
        }

        // toggle it, then focus where its action ran while that is still on the page
        const run = this.#runs.get(latest.group) ?? null;
        const isToggled = await (state === "done" ? latest.stack.undo() : latest.stack.redo())
            .predicted;
        if (isToggled && run?.place instanceof HTMLElement && run.place.isConnected) {
            run.place.focus();
        }

        return isToggled ? run : undefined;
    }

    /** Follow what each stack can undo and redo, and close groups at gestures, until aborted. */
    listen(signal: AbortSignal): void {
        // follow each stack's undo and redo
        for (const [position, stack] of this.stacks.entries()) {
            void (async () => {
                for await (const state of stack.watch(signal)) {
                    this.#setStates((states) => states.with(position, state));
                    await this.#assign(stack);
                }
            })().catch((error: unknown) => globalThis.reportError(error));
        }

        // close every open group as a gesture starts, once for the events one input fires in one task
        let isClosing = false;
        const close = () => {
            if (isClosing) {
                return;
            }
            isClosing = true;
            queueMicrotask(() => {
                isClosing = false;
            });
            for (const stack of this.stacks) {
                void stack.close().catch((error: unknown) => globalThis.reportError(error));
            }
        };
        for (const gesture of GESTURES) {
            window.addEventListener(gesture, close, { capture: true, signal });
        }

        // end the run at the person's next intent, before any action it starts takes its place
        const end = () => {
            this.#acting = undefined;
        };
        for (const intent of INTENTS) {
            window.addEventListener(intent, end, { capture: true, signal });
        }
    }

    /** Assign a stack's newest group to the run acting now, once, as the group starts. */
    async #assign(stack: UndoStack): Promise<void> {
        const acting = this.#acting;
        const entry = acting === undefined ? undefined : await stack.latest("done");
        if (acting !== undefined && entry !== undefined && !this.#runs.has(entry.group)) {
            this.#runs.set(entry.group, acting);
        }
    }

    /** Find the stack whose latest group in a state is newest, with that group. */
    async #latest(
        state: "done" | "undone",
    ): Promise<{ readonly stack: UndoStack; readonly group: string } | undefined> {
        // read each stack's latest entry
        const entries = await Promise.all(
            this.stacks.map(async (stack) => ({ stack, entry: await stack.latest(state) })),
        );

        // take the newest
        const newest = entries
            .flatMap(({ stack, entry }) =>
                entry === undefined ? [] : [{ stack, group: entry.group, time: entry.time }],
            )
            .toSorted((left, right) => right.time - left.time)
            .at(0);

        return newest === undefined ? undefined : { stack: newest.stack, group: newest.group };
    }
}
