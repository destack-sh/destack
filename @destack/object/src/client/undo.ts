import { type Row, TABLE } from "@destack/db";
import { type JsonObject, schema, Version } from "@destack/schema";
import { ObjectTypeReference, RequestId } from "@destack/sync";
import * as sync from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import type { Step } from "../method/step.ts";
import type { DeviceReplica } from "../device/replica.ts";
import type { ObjectType } from "../object/object.ts";
import { Submission } from "./submission.ts";

/** The members of a client its undo stack reads and writes through. */
type UndoClient = Pick<
    DeviceReplica,
    | "$database"
    | "$environment"
    | "$method"
    | "$outcome"
    | "$party"
    | "$prediction"
    | "$row"
    | "$scope"
    | "$step"
>;

/** How long an undo group stays open in ms, as ProseMirror's newGroupDelay. */
const UNDO_DELAY = 500;

/** The most undo groups a party stores, as ProseMirror's history depth. */
const UNDO_DEPTH = 100;

/** A stored step with its object type. */
export type StoredStep = Omit<Step, "object" | "current"> & {
    /** The package-qualified object type. */
    readonly object: ObjectTypeReference;
    /** The release of the object type's package the step was taken at. */
    readonly release: Version;
};

/** The stored steps of calls, built one way for a mutation's calls and the calls they ran. */
export const StoredStep = {
    /** Store a call's step, its rows as JSON records, an object result as its row after. */
    of(
        object: ObjectType,
        name: string,
        input: JsonObject,
        rows: { readonly before: Row | undefined; readonly after: Row | undefined },
        result: unknown,
    ): StoredStep {
        // answer an object method with its row after, as the server answers it
        const table = object.table[TABLE];
        const after = rows.after === undefined ? undefined : table.encodeRecord(rows.after);
        const isRow = object.method(name).result === "object" && result !== undefined;
        const answered = isRow ? after : result;

        return {
            object: object.typeReference,
            release: object.package.version,
            name,
            input,
            ...(answered === undefined ? {} : { result: answered }),
            ...(rows.before === undefined ? {} : { before: table.encodeRecord(rows.before) }),
            ...(after === undefined ? {} : { after }),
        };
    },
};

/** The schema of a stored step, for worker channel transport. */
const StoredStepSchema = schema.looseObject({
    object: ObjectTypeReference,
    release: Version,
    name: schema.string(),
    input: schema.jsonObject(),
    result: schema.unknown().exactOptional(),
    before: schema.jsonObject().exactOptional(),
    after: schema.jsonObject().exactOptional(),
});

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
    /** The steps it last applied. */
    steps: readonly StoredStep[];
    /** The mutation that last applied them. */
    mutationId: string;
    /** When the steps were last applied, in UTC epoch milliseconds. */
    time: number;
}

/** The schema of an undo entry, for worker channel transport. */
export const UndoEntry = schema.object({
    id: schema.string(),
    scope: schema.string(),
    sequence: schema.number(),
    group: schema.string(),
    state: schema.enum(["done", "undone"]),
    steps: schema.array(StoredStepSchema),
    mutationId: schema.string(),
    time: schema.number(),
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
    ): readonly StoredStep[] | undefined {
        // clear redo entries when an undone entry sits on top
        let latest = this.#entries.at(-1);
        if (latest?.state === "undone") {
            this.#entries = this.#entries.filter((entry) => entry.state !== "undone");
            latest = this.#entries.at(-1);
            this.#notify();
        }
        const isOpen = latest !== undefined && latest.id === this.#open;
        this.#open = undefined;

        // require an inverse for every call, and stored changes: ephemeral objects have none to take back
        const isUndoable =
            steps.length > 0 &&
            steps.every((step) => {
                const { object, method } = this.client.$method({
                    type: step.object,
                    method: step.name,
                });

                return object.storage !== "ephemeral" && method.inverse !== undefined;
            });
        if (!isUndoable) {
            return undefined;
        }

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
            steps: [...steps],
            mutationId: id,
            time,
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
        if (!Array.isArray(value)) {
            return;
        }
        const entry = this.#entries.find((each) => each.mutationId === mutationId);
        if (entry === undefined) {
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
        const dropped = new Set(mutations);
        const kept = this.#entries.filter((entry) => !dropped.has(entry.mutationId));
        if (kept.length !== this.#entries.length) {
            this.#entries = kept;
            this.#notify();
        }
    }

    /** Read the party's groups, and whether it can undo and redo. */
    #history(): UndoHistory {
        // read each group's first entry, whose state is the group's
        const heads = this.#entries.filter((entry) => entry.id === entry.group);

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
        const answered = predicted.then(async (isApplied) => {
            if (isApplied) {
                await this.client.$outcome(mutationId);
            }

            return isApplied;
        });

        return new Submission(predicted, answered);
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

            // invert its steps, dropping a group with nothing to invert
            const calls = await this.#inverseCalls(entries);
            if (calls.length === 0) {
                this.#deleteGroup(first.group);
                continue;
            }

            // submit the inverse as one mutation, and log what it inverts
            await this.#submitInverse(first, calls, to, mutationId);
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

        return this.#entries.find((entry) => entry.state === "undone");
    }

    /** Read the entries of the client's latest group in a state, in sequence order. */
    #group(from: "done" | "undone"): UndoEntry[] {
        const latest = this.#entry(from);
        if (latest === undefined) {
            return [];
        }

        return this.#entries.filter((entry) => entry.group === latest.group);
    }

    /** Invert a group's composed steps in reverse order, none once a type changed release. */
    async #inverseCalls(entries: readonly UndoEntry[]): Promise<sync.Call[]> {
        // compose the entries' steps, keeping apart steps that stay apart
        let composed: Step[] = [];
        for (const entry of entries) {
            const steps = this.#steps(entry.steps);
            if (steps === undefined) {
                return [];
            }
            composed = this.#compose(composed, steps) ?? [...composed, ...steps];
        }

        // invert each step against the object's current row
        const calls: sync.Call[] = [];
        for (const step of composed.toReversed()) {
            const id = step.after?.["id"] ?? step.input["id"];
            const row =
                typeof id === "string"
                    ? await this.client.$row(this.client.$database, step.object, id)
                    : undefined;
            const current = row && step.object.table[TABLE].encodeRecord(row);
            const method = step.object.method(step.name);
            calls.push(
                ...(method.inverse?.(current === undefined ? step : { ...step, current }) ?? []),
            );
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

        return composed?.map(({ object, current: _current, ...step }) => ({
            ...step,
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
            // refuse a step recorded by another release
            const { object, name } = this.client.$method({ type: step.object, method: step.name });
            if (step.release !== object.package.version) {
                return undefined;
            }
            steps.push({ ...step, object, name });
        }

        return steps;
    }

    /** Submit a group's inverse calls as one mutation, leaving it one entry in a state. */
    async #submitInverse(
        first: UndoEntry,
        calls: readonly sync.Call[],
        to: "done" | "undone",
        mutationId: string,
    ): Promise<void> {
        // predict the inverse mutation first, then fold the group into its first entry
        let inverseSteps: StoredStep[] = [];
        await this.client.$prediction.predict(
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
                        { id: mutationId, position },
                        true,
                    );
                    position = stepped.position;
                    steps.push(stepped.step, ...stepped.nested);
                }
                inverseSteps = steps;

                return { kind: "add", calls, result: undefined };
            },
        );

        // close the group and fold it into its first entry once the inverse predicted
        this.#open = undefined;
        this.#entries = this.#entries.filter(
            (entry) => entry.group !== first.group || entry.id === first.id,
        );
        first.steps = inverseSteps;
        first.state = to;
        first.mutationId = mutationId;
        first.time = this.client.$environment.clock.now();
        this.#notify();
    }
}
