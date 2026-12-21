import { TaskGroup } from "@destack/environment";
import type { Action } from "@destack/object";
import type { ObjectReplica, UndoEntry, UndoSelection } from "@destack/object/client";
import { present } from "@destack/schema";
import { type Accessor, createSignal, type Setter, untrack } from "solid-js";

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

/** Where a group came from: the action run that started it, and the selection before it. */
interface UndoOrigin {
    /** The action run that started the group, null for none. */
    readonly run: ActionRun | null;
    /** The selection to restore on the group's next toggle, null for none. */
    readonly selection: UndoSelection | null;
}

/** A page's undo across its scopes' stacks, each group assigned to the run that started it. */
export class PageUndo {
    /** The undo stacks of the page's clients. */
    readonly stacks: readonly UndoStack[];
    /** Whether any stack has a group to undo. */
    readonly canUndo: Accessor<boolean>;
    /** Whether any stack has a group to redo. */
    readonly canRedo: Accessor<boolean>;
    /** The run of the newest change, which undo takes back next, null for a change no run made. */
    readonly newest: Accessor<ActionRun | null>;
    /** Set the run of the newest change. */
    readonly #setNewest: Setter<ActionRun | null>;
    /** Each stack's origins by mutation in queue order, a group named after its first. */
    readonly #origins = new Map<UndoStack, Map<string, UndoOrigin>>();
    /** The selection of the edit running now, none outside an edit. */
    #selecting: UndoSelection | undefined = undefined;
    /** The run whose changes start groups until the next gesture, none outside a run. */
    #acting: ActionRun | undefined = undefined;
    /** The latest toggle, which later toggles wait for. */
    #toggled: Promise<unknown> = Promise.resolve();
    /** Set how many undos are running, each leaving a group to redo. */
    readonly #setUndoing: Setter<number>;
    /** Set what each stack can undo and redo, by stack. */
    readonly #setStates: Setter<
        readonly { readonly canUndo: boolean; readonly canRedo: boolean }[]
    >;

    /** Undo across some stacks, nothing to undo or redo until their first reads arrive. */
    constructor(stacks: readonly UndoStack[]) {
        // start with nothing to undo or redo on any stack
        this.stacks = stacks;
        for (const stack of stacks) {
            this.#origins.set(stack, new Map());
        }
        const [states, setStates] = createSignal<
            readonly { readonly canUndo: boolean; readonly canRedo: boolean }[]
        >(stacks.map(() => ({ canUndo: false, canRedo: false })));
        this.canUndo = () => states().some((state) => state.canUndo);
        const [undoing, setUndoing] = createSignal(0);
        this.#setUndoing = setUndoing;
        this.canRedo = () => undoing() > 0 || states().some((state) => state.canRedo);
        this.#setStates = setStates;

        // start without a newest change
        const [newest, setNewest] = createSignal<ActionRun | null>(null);
        this.newest = newest;
        this.#setNewest = setNewest;
    }

    /** Start an action run, whose changes until the next intent go to groups assigned to it. */
    act(run: ActionRun): void {
        this.#acting = run;
    }

    /** Run an edit whose mutations restore a selection on undo. */
    select<Value>(selection: UndoSelection, edit: () => Value): Value {
        this.#selecting = selection;
        try {
            return edit();
        } finally {
            this.#selecting = undefined;
        }
    }

    /** Undo the latest group of any stack, focusing where its action ran. */
    async undo(): Promise<ActionRun | null | undefined> {
        // allow redo while the undo runs
        this.#setUndoing((count) => count + 1);

        return this.#queue("done").finally(() => this.#setUndoing((count) => count - 1));
    }

    /** Redo the latest undone group of any stack, focusing where its action ran. */
    async redo(): Promise<ActionRun | null | undefined> {
        return this.#queue("undone");
    }

    /** Toggle the latest group in a state after the toggles before. */
    #queue(state: "done" | "undone"): Promise<ActionRun | null | undefined> {
        const toggled = this.#toggled.then(() => this.#toggle(state));
        this.#toggled = toggled.catch(() => {});

        return toggled;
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

        // read the current selection, then toggle the group
        const origins = present(this.#origins.get(latest.stack), "the stack's origins");
        const origin = origins.get(latest.group);
        const run = origin?.run ?? null;
        const selection = origin?.selection ?? null;
        const current = selection?.read() ?? null;
        const isToggled = await (state === "done" ? latest.stack.undo() : latest.stack.redo())
            .predicted;

        // make a redone run the newest change, and an undone one no longer
        if (isToggled) {
            this.#setNewest(state === "undone" ? run : null);
        }

        // swap in the current selection and restore the group's, as ProseMirror's history does
        if (isToggled && selection !== null) {
            origins.set(latest.group, { run, selection: current });
            selection.restore();
        }
        // else focus where its action ran
        else if (isToggled && run?.place instanceof HTMLElement && run.place.isConnected) {
            run.place.focus();
        }

        return isToggled ? run : undefined;
    }

    /** Mark the run of a stack's newest group. */
    #settle(
        position: number,
        run: ActionRun | null,
        latest: UndoEntry | undefined,
        undone: UndoEntry | undefined,
        origins: ReadonlyMap<string, UndoOrigin>,
    ): void {
        // keep a newer change
        if (untrack(this.newest) !== run) {
            return;
        }

        // mark the newest group's run
        this.#setNewest(latest === undefined ? null : (origins.get(latest.group)?.run ?? null));
        this.#setStates((states) => {
            // keep the states while the stack can do the same
            const before = states[position];
            const canUndo = latest !== undefined;
            const canRedo = undone !== undefined;

            return before?.canUndo === canUndo && before.canRedo === canRedo
                ? states
                : states.with(position, { canUndo, canRedo });
        });
    }

    /** Follow what each stack can undo and redo, and close groups at gestures, until aborted. */
    listen(signal: AbortSignal): void {
        // follow each stack's undo and redo, and note the run acting as each mutation is queued
        const tasks = TaskGroup.detached(signal);
        for (const [position, stack] of this.stacks.entries()) {
            const origins = present(this.#origins.get(stack), "the stack's origins");
            tasks.run(async (stopping) => {
                for await (const history of stack.watch(stopping)) {
                    const { canUndo, canRedo } = history;
                    this.#setStates((states) => {
                        // tell readers only of a stack that can undo or redo other than before
                        const before = states[position];
                        const isSame = before?.canUndo === canUndo && before.canRedo === canRedo;

                        return isSame ? states : states.with(position, { canUndo, canRedo });
                    });
                    this.#prune(stack, history.groups);
                }
            });
            const stop = stack.listen((mutation) => {
                // note the acting run and the edit's selection, the run's change now the newest
                const run = this.#acting ?? null;
                origins.set(mutation, { run, selection: this.#selecting ?? null });
                this.#setNewest(run);

                // allow undo at once, before the stack's history shows the mutation
                this.#setStates((states) => {
                    const before = states[position];

                    return before?.canUndo === true && !before.canRedo
                        ? states
                        : states.with(position, { canUndo: true, canRedo: false });
                });

                // settle on the stack's newest change
                Promise.all([stack.latest("done"), stack.latest("undone")])
                    .then(([latest, undone]) =>
                        this.#settle(position, run, latest, undone, origins),
                    )
                    .catch((error: unknown) => globalThis.reportError(error));
            });
            signal.addEventListener("abort", stop, { once: true });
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

    /**
     * Drop the origins no group can restore.
     *
     * A mutation before the newest group's first one heads a group, or never will.
     */
    #prune(stack: UndoStack, groups: readonly string[]): void {
        // keep the origins of the stack's groups, and of the mutations since its newest group
        const origins = present(this.#origins.get(stack), "the stack's origins");
        const heads = new Set(groups);
        const newest = groups.at(-1);
        if (newest === undefined || !origins.has(newest)) {
            return;
        }
        for (const mutation of origins.keys()) {
            if (mutation === newest) {
                break;
            }
            if (!heads.has(mutation)) {
                origins.delete(mutation);
            }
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
