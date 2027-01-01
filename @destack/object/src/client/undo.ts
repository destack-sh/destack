import { JsonValue, schema } from "@destack/schema";
import { RequestId, Subject } from "@destack/sync";
import * as sync from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectType } from "../object/object.ts";
import { Step, StoredStep } from "../method/step.ts";
import type { DeviceReplica } from "../device/replica.ts";
import { Submission } from "./submission.ts";

/** The members of a client its undo stack reads and writes through. */
type UndoClient = Pick<
    DeviceReplica,
    | "$database"
    | "$environment"
    | "$method"
    | "$objects"
    | "$outcome"
    | "$party"
    | "$prediction"
    | "$row"
    | "$scope"
    | "$sendElevated"
    | "$step"
    | "$store"
    | "$undos"
>;

/** How long an undo group stays open in ms, as ProseMirror's newGroupDelay. */
const UNDO_DELAY = 500;

/** The most undo groups a party stores, as ProseMirror's history depth. */
const UNDO_DEPTH = 100;

/** One entry on a client's undo or redo stack. */
export interface UndoEntry {
    /** The entry, named after the mutation that first applied its steps. */
    readonly id: string;
    /** The scope whose stacks hold the entry. */
    readonly scope: string;
    /** The entry's place in the client's stacks. */
    readonly sequence: number;
    /** The undo group, named after its first entry. */
    readonly group: string;
    /** Whether the entry is on the undo or the redo stack. */
    state: "done" | "undone";
    /** The latest sequence when it was undone, past which a newer entry blocks its redo. */
    top: number;
    /** The steps it last applied. */
    steps: readonly StoredStep[];
    /** The mutation that last applied them. */
    mutationId: string;
    /** When the steps were last applied, in UTC epoch milliseconds. */
    time: number;
    /** The installation acting for the person, absent for the client's own. */
    readonly actor?: Subject;
}

/** The schema of an undo entry, for worker channel transport. */
export const UndoEntry = schema.object({
    id: schema.string(),
    scope: schema.string(),
    sequence: schema.number(),
    group: schema.string(),
    state: schema.enum(["done", "undone"]),
    top: schema.number(),
    steps: schema.array(StoredStep.schema),
    mutationId: schema.string(),
    time: schema.number(),
    actor: Subject.exactOptional(),
});

/** A selection that undo and redo restore, such as a text editor's. */
export interface UndoSelection {
    /** Restore the selection. */
    readonly restore: () => void;
    /** Read the current selection of the same place. */
    readonly read: () => UndoSelection;
}

/** What a party can undo and redo, and the groups on its stacks. */
export interface UndoHistory {
    /** Whether a group is left to undo. */
    readonly canUndo: boolean;
    /** Whether a group is left to redo. */
    readonly canRedo: boolean;
    /** The groups on the stacks, oldest first, each named after its first mutation. */
    readonly groups: readonly string[];
}

/** A client's in-memory undo and redo stacks of mutations. */
export class UndoStack {
    /** The client whose mutations the stacks record. */
    readonly client: UndoClient;
    /** The entries on this client's stacks, ordered by sequence. */
    #entries: UndoEntry[] = [];
    /** The next sequence number for a pushed entry. */
    #sequence = 0;
    /** Monotonic counter bumped on every change to `#entries`. */
    #generation = 0;
    /** The latest toggle or queued prediction, which later reads and toggles wait for. */
    #queued: Promise<unknown> = Promise.resolve();
    /** The entry whose group the next mutation may join, absent once closed. */
    #open: string | undefined = undefined;
    /** The listeners told of each mutation the client queues. */
    readonly #listeners = new Set<(mutation: string) => void>();
    /** The waiters woken whenever `#entries` changes. */
    readonly #waiters = new Set<() => void>();

    /** Create a client's undo and redo stacks. */
    constructor(client: UndoClient) {
        this.client = client;
    }

    /** The entries currently on this stack, oldest first. */
    get entries(): readonly UndoEntry[] {
        return this.#entries;
    }

    /** Undo the client's latest group, predicting false when none is left. */
    undo(): Submission<boolean> {
        return this.#toggle("done", "undone");
    }

    /** Redo the client's latest undone group, predicting false when none is left. */
    redo(): Submission<boolean> {
        return this.#toggle("undone", "done");
    }

    /** Tell a listener of each mutation the client queues, as it queues it, until it stops. */
    listen(listener: (mutation: string) => void): () => void {
        this.#listeners.add(listener);

        return () => void this.#listeners.delete(listener);
    }

    /** Order later reads and toggles after a mutation the client queues, and tell the listeners. */
    queue(mutation: string, predicted: Promise<unknown>): void {
        // read and toggle only once the mutation's prediction joined the stacks, failed or not
        this.#queued = Promise.all([this.#queued, predicted.catch(() => {})]);

        // tell the listeners
        for (const listener of this.#listeners) {
            listener(mutation);
        }
    }

    /** Close the open group, so the next mutation starts a new one. */
    close(): Promise<void> {
        this.#open = undefined;

        return Promise.resolve();
    }

    /** Read the client's latest entry in a state once the mutations queued before are predicted. */
    async latest(state: "done" | "undone"): Promise<UndoEntry | undefined> {
        await this.#queued;

        return this.#entry(state);
    }

    /** Yield the party's history now and after each change, until aborted. */
    async *watch(signal: AbortSignal): AsyncGenerator<UndoHistory> {
        // yield the stacks now
        let seen = this.#generation;
        let last = this.#history();
        yield last;

        // yield them again after each change
        const isSame = (next: UndoHistory) =>
            next.canUndo === last.canUndo &&
            next.canRedo === last.canRedo &&
            next.groups.length === last.groups.length &&
            next.groups.every((group, position) => group === last.groups[position]);
        while (!signal.aborted) {
            // wait for a change to the in-memory undo stack unless one happened while yielded
            if (this.#generation === seen) {
                await this.#waitChanged(signal);
            }
            seen = this.#generation;
            const next = this.#history();
            if (!isSame(next)) {
                last = next;
                yield last;
            }
        }
        signal.throwIfAborted();
    }

    /** Push an undoable mutation, returning composed steps when it composes into the latest. */
    remember(
        id: string,
        steps: readonly StoredStep[],
        composable: string | undefined,
        actor: Subject | undefined,
    ): readonly StoredStep[] | undefined {
        // close the open group
        const open = this.#open;
        this.#open = undefined;

        // require a changed row and an undoable call
        const isUndoable =
            steps.some(
                (step) =>
                    step.before === undefined ||
                    step.after === undefined ||
                    !JsonValue.equals(step.before, step.after),
            ) &&
            steps.every((step) => {
                const { object, method } = this.client.$method({
                    type: step.object,
                    method: step.name,
                });

                return (
                    object.storage !== "ephemeral" &&
                    method.inverse !== undefined &&
                    !this.#isFinal(step)
                );
            });
        if (!isUndoable) {
            return undefined;
        }

        // read the newest entry, which the mutation may join
        const latest = this.#entries.at(-1);
        const isOpen =
            latest !== undefined && latest.id === open && Subject.same(latest.actor, actor);

        // join the latest entry's group while open, within the delay, when every step composes into its steps
        const time = this.client.$environment.clock.now();
        const composed =
            latest !== undefined && isOpen && time - latest.time < UNDO_DELAY
                ? this.#composeStored(latest.steps, steps)
                : undefined;

        // compose into the latest entry while its mutation is the composable one
        if (latest !== undefined && composed !== undefined && latest.mutationId === composable) {
            latest.steps = composed;
            latest.time = time;
            this.#open = latest.id;
            this.#notify();

            return composed;
        }

        // push a new entry, in the latest group when joining
        const isJoining = latest !== undefined && composed !== undefined;
        this.#sequence += 1;
        this.#entries.push({
            id,
            scope: this.client.$scope,
            sequence: this.#sequence,
            group: latest !== undefined && isJoining ? latest.group : id,
            state: "done",
            top: this.#sequence,
            steps: [...steps],
            mutationId: id,
            time,
            ...(actor === undefined ? {} : { actor }),
        });
        this.#open = id;

        // drop the groups past the depth
        if (!isJoining) {
            this.#trim();
        }
        this.#notify();

        return undefined;
    }

    /** Fill an executed mutation's missing step results from the server. */
    settle(mutationId: string, value: unknown): void {
        // find the mutation's entry
        const entry = this.#entries.find((each) => each.mutationId === mutationId);
        if (entry === undefined) {
            return;
        }

        // remove the undone entries older than the accepted one
        this.#entries = this.#entries.filter(
            (each) => each.state === "done" || each.top >= entry.sequence,
        );

        // fill the entry from the answer
        if (!Array.isArray(value)) {
            return;
        }

        // fill missing results in call order, skipping when every step already has one
        const results: readonly unknown[] = value;
        let isChanged = false;
        const steps = entry.steps.map((step, position) => {
            if (step.result === undefined && results[position] !== undefined) {
                isChanged = true;

                return { ...step, result: results[position] };
            }

            return step;
        });
        if (isChanged) {
            entry.steps = steps;
        }
    }

    /** Drop the entries of mutations the server rejected. */
    forget(mutations: readonly string[]): void {
        // filter out entries whose last mutation was rejected
        if (mutations.length === 0 || this.#entries.length === 0) {
            return;
        }

        // remove the rejected entries, so the undone ones below them can be redone
        const dropped = new Set(mutations);
        const kept = this.#entries.filter((entry) => !dropped.has(entry.mutationId));
        if (kept.length !== this.#entries.length) {
            this.#entries = kept;
            this.#notify();
        }
    }

    /** Read the party's groups, and whether it can undo and redo. */
    #history(): UndoHistory {
        // read the first entry of each group that can be undone or redone
        const heads = this.#entries.filter(
            (entry) => entry.id === entry.group && (entry.state === "done" || this.#isNext(entry)),
        );

        return {
            canUndo: heads.some((head) => head.state === "done"),
            canRedo: heads.some((head) => head.state === "undone"),
            groups: heads.map((head) => head.group),
        };
    }

    /** Drop the client's groups past the depth. */
    #trim(): void {
        // count distinct groups by their head entries and drop everything before the oldest allowed
        const heads: UndoEntry[] = [];
        for (const entry of this.#entries) {
            if (entry.id === entry.group) {
                heads.push(entry);
            }
        }
        if (heads.length <= UNDO_DEPTH) {
            return;
        }
        const oldest = heads[heads.length - UNDO_DEPTH];
        if (oldest === undefined) {
            return;
        }
        const cut = this.#entries.findIndex((entry) => entry.sequence >= oldest.sequence);
        if (cut > 0) {
            this.#entries.splice(0, cut);
        }
    }

    /** Wake every watcher waiting for a change to `#entries`. */
    #notify(): void {
        this.#generation += 1;
        for (const wake of this.#waiters) {
            wake();
        }
        this.#waiters.clear();
    }

    /** Wait until `#entries` changes or the signal aborts. */
    #waitChanged(signal: AbortSignal): Promise<void> {
        if (signal.aborted) {
            return Promise.resolve();
        }

        return new Promise((resolve) => {
            const done = () => {
                this.#waiters.delete(done);
                signal.removeEventListener("abort", done);
                resolve();
            };
            this.#waiters.add(done);
            signal.addEventListener("abort", done, { once: true });
        });
    }

    /** Invert the client's latest group in a state as one new mutation. */
    #toggle(from: "done" | "undone", to: "done" | "undone"): Submission<boolean> {
        // chain after the previous toggle and every mutation queued before
        const mutationId = RequestId.create(this.client.$environment);
        const predicted = this.#queued.then(() => this.#invert(from, to, mutationId));
        // go on toggling after a failed one, and answer its failure in the returned prediction
        this.#queued = predicted.catch(() => {});
        const answered = predicted
            .then(async (isApplied) => {
                if (isApplied) {
                    await this.client.$outcome(mutationId);
                }

                return isApplied;
            })
            .finally(() => this.client.$undos.delete(mutationId));

        return new Submission(predicted, answered);
    }

    /** Report whether a step deleted its object for good. */
    #isFinal(step: StoredStep): boolean {
        const { object } = this.client.$method({ type: step.object, method: step.name });

        return object.isDestructive(step.name);
    }

    /** Submit the inverse of the latest group in a state, answering whether one existed. */
    async #invert(
        from: "done" | "undone",
        to: "done" | "undone",
        mutationId: string,
    ): Promise<boolean> {
        while (true) {
            // take the latest group
            const entries = this.#group(from);
            const [first] = entries;
            if (first === undefined) {
                return false;
            }

            // undo its requests newest first, dropping a group of an old release
            const calls = this.#undoCalls(entries);
            if (calls === undefined) {
                this.#deleteGroup(first.group);
                continue;
            }

            // submit the undo as one mutation, and log it
            const requests = new Map(entries.map((entry) => [entry.mutationId, entry.steps]));
            await this.#submitUndo(first, calls, to, mutationId, requests);
            TelemetryScope.of(
                import.meta.destack.package,
                this.client.$environment.telemetry,
            ).log.info("destack.undo.submitted", {
                "destack.undo.state": to,
                "destack.undo.group": first.group,
                "destack.mutation.id": mutationId,
                "destack.undo.calls": calls.map((call) => `${call.type.type}.${call.method}`),
            });

            return true;
        }
    }

    /** Remove every entry belonging to a group. */
    #deleteGroup(group: string): void {
        let write = 0;
        for (const entry of this.#entries) {
            if (entry.group !== group) {
                this.#entries[write] = entry;
                write += 1;
            }
        }
        if (write !== this.#entries.length) {
            this.#entries.length = write;
            this.#notify();
        }
    }

    /** Read the client's latest entry in a state: the last done, or the first undone. */
    #entry(state: "done" | "undone"): UndoEntry | undefined {
        // return the last done entry or the first undone entry
        if (state === "done") {
            for (let index = this.#entries.length - 1; index >= 0; index -= 1) {
                const entry = this.#entries[index];
                if (entry?.state === "done") {
                    return entry;
                }
            }

            return undefined;
        }

        return this.#entries.find((entry) => entry.state === "undone" && this.#isNext(entry));
    }

    /** Report whether an undone entry can be redone, as no entry is newer than its undo. */
    #isNext(undone: UndoEntry): boolean {
        return this.#entries.every((entry) => entry.sequence <= undone.top);
    }

    /** Read the entries of the client's latest group in a state, in sequence order. */
    #group(from: "done" | "undone"): UndoEntry[] {
        const latest = this.#entry(from);
        if (latest === undefined) {
            return [];
        }

        return this.#entries.filter((entry) => entry.group === latest.group);
    }

    /** Build an undo call per entry, newest first, none once a type changed release. */
    #undoCalls(entries: readonly UndoEntry[]): sync.Call[] | undefined {
        const calls: sync.Call[] = [];
        for (const entry of entries.toReversed()) {
            // read the object of the request's first step
            const [root] = this.#steps(entry.steps) ?? [];
            const id = root === undefined ? undefined : Step.id(root);
            if (root === undefined || id === undefined) {
                return undefined;
            }
            const target = Step.reference(root, id);
            calls.push(Step.record(root, "undo", { ...target, request: entry.mutationId }));
        }

        return calls;
    }

    /** Compose stored steps pairwise into an entry's, absent when any pair stays apart. */
    #composeStored(
        previous: readonly StoredStep[],
        next: readonly StoredStep[],
    ): StoredStep[] | undefined {
        // read both with their object types
        const [earlier, later] = [this.#steps(previous), this.#steps(next)];
        if (earlier === undefined || later === undefined) {
            return undefined;
        }

        // store the composed steps by their types' references and releases
        const composed = this.#compose(earlier, later);

        return composed?.map(({ object, current: _current, result, ...step }) => ({
            ...step,
            ...(result === undefined ? {} : { result: JsonValue.of(result) }),
            object: object.typeReference,
            release: object.package.version,
        }));
    }

    /** Compose steps pairwise into the steps before them, absent when any pair stays apart. */
    #compose(previous: readonly Step[], next: readonly Step[]): Step[] | undefined {
        // compose only steps of the same shape
        if (previous.length === 0 || previous.length !== next.length) {
            return undefined;
        }

        // compose each pair on one method of one object type
        const composed: Step[] = [];
        for (const [position, step] of next.entries()) {
            const before = previous[position];
            const joined =
                before !== undefined && before.object.same(step.object) && before.name === step.name
                    ? step.object.method(step.name).compose?.(before, step)
                    : undefined;
            if (joined === undefined) {
                return undefined;
            }
            composed.push(joined);
        }

        return composed;
    }

    /** Read stored steps with their object types, absent once a type changed release. */
    #steps(stored: readonly StoredStep[]): Step[] | undefined {
        const steps: Step[] = [];
        for (const step of stored) {
            // refuse a step of a type or method this release lacks
            const object = ObjectType.find(this.client.$objects.value, { type: step.object });
            const resolved =
                object?.hasMethod(step.name) === true
                    ? StoredStep.resolve(step, object)
                    : undefined;
            if (resolved === undefined) {
                return undefined;
            }
            steps.push(resolved);
        }

        return steps;
    }

    /** Submit a group's inverse calls as one mutation, leaving it one entry in a state. */
    async #submitUndo(
        first: UndoEntry,
        calls: readonly sync.Call[],
        to: "done" | "undone",
        mutationId: string,
        requests: ReadonlyMap<string, readonly StoredStep[]>,
    ): Promise<void> {
        // store the steps for a replay before the home confirms the undo
        this.client.$undos.set(mutationId, requests);

        // predict the inverse mutation first, then fold the group into its first entry
        let inverseSteps: StoredStep[] = [];
        let isElevated = false;
        const predicted = this.client.$prediction.predict(
            this.client.$database,
            mutationId,
            this.client.$party,
            async (database) => {
                // predict each inverse call under the mutation's request
                const steps: StoredStep[] = [];
                let position = 0;
                for (const call of calls) {
                    const { object, name } = this.client.$method(call);
                    const stepped = await this.client.$step(
                        database,
                        object,
                        name,
                        call.input,
                        { id: mutationId, position, requests },
                        true,
                    );
                    position = stepped.position;
                    steps.push(stepped.step, ...stepped.nested);
                }
                inverseSteps = steps;

                // drop the prediction of an elevated inverse, which no queue sends later
                isElevated = steps.some((step) =>
                    this.client.$store.isElevated({ type: step.object, method: step.name }),
                );
                if (isElevated) {
                    throw new DOMException("the home runs the undo at once", "AbortError");
                }

                return { kind: "add", calls, result: undefined };
            },
            // send it as the installation that made the change
            { actor: first.actor },
        );

        // send an elevated inverse to its home at once
        await predicted.catch(async (error: unknown) => {
            if (!isElevated) {
                throw error;
            }
            await this.client.$sendElevated(calls, { id: mutationId, actor: first.actor });
        });

        // drop everything undone once the undo deleted an object for good
        this.#open = undefined;
        if (inverseSteps.some((step) => this.#isFinal(step))) {
            this.#entries = this.#entries.filter(
                (entry) => entry.group !== first.group && entry.state === "done",
            );
            this.#notify();

            return;
        }

        // fold the group into its first entry once the inverse predicted
        this.#entries = this.#entries.filter(
            (entry) => entry.group !== first.group || entry.id === first.id,
        );
        first.steps = inverseSteps;
        first.state = to;
        first.top = this.#sequence;
        first.mutationId = mutationId;
        first.time = this.client.$environment.clock.now();
        this.#notify();
    }
}
