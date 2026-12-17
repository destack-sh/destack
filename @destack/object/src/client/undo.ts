import {
    and,
    asc,
    defineTable,
    desc,
    eq,
    index,
    integer,
    inArray,
    json,
    lt,
    ne,
    TABLE,
    text,
    type Select,
    textEnum,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";

import { schema, Version } from "@destack/schema";

import { RequestId, ObjectTypeReference } from "@destack/sync";

import * as sync from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";

import type { Step } from "../method/step.ts";

import type { DeviceReplica } from "../device/replica.ts";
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

/** Each client's undoable mutations as steps, in undo groups. */
export const undoEntry = defineTable(
    "undo_entry",
    {
        /** The entry, named after the mutation that first applied its steps. */
        id: text("id").primaryKey(),
        /** The scope whose stacks hold the entry. */
        scope: text("scope").notNull(),
        /** The entry's place in the client's stacks. */
        sequence: integer("sequence").notNull(),
        /** The undo group, named after its first entry. */
        group: text("group").notNull(),
        /** Whether the entry is on the undo or the redo stack. */
        state: textEnum("state", ["done", "undone"]).notNull(),
        /** The steps it last applied. */
        steps: json("steps", schema.json()).notNull(),
        /** The mutation that last applied them. */
        mutationId: text("mutation_id").notNull(),
        /** When the steps were last applied, in UTC epoch milliseconds. */
        time: integer("time").notNull(),
    },
    {
        constraints: (columns) => [
            index("undo_entry_sequence").on(columns.scope, columns.sequence),
            index("undo_entry_mutation").on(columns.mutationId),
        ],
    },
);

/** A stored step with its object type. */
export type StoredStep = Omit<Step, "object" | "current"> & {
    /** The package-qualified object type. */
    readonly object: ObjectTypeReference;
    /** The release of the object type's package the step was taken at. */
    readonly release: Version;
};

/** The steps of an entry, as their JSON reads back. */
const STORED_STEPS: schema.Schema<StoredStep[]> = schema.array(
    schema.looseObject({
        object: ObjectTypeReference,
        release: Version,
        name: schema.string(),
        input: schema.jsonObject(),
        result: schema.unknown().exactOptional(),
        before: schema.jsonObject().exactOptional(),
        after: schema.jsonObject().exactOptional(),
    }),
);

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

/** A client's undo and redo stacks of mutations, grouped while they continue each other. */
export class UndoStack {
    /** The client whose mutations the stacks record. */
    readonly client: UndoClient;
    /** The latest toggle or queued prediction, which later reads and toggles wait for. */
    #queued: Promise<unknown> = Promise.resolve();
    /** The entry whose group the next mutation may join, absent once closed. */
    #open: string | undefined = undefined;
    /** The listeners told of each mutation the client queues. */
    readonly #listeners = new Set<(mutation: string) => void>();

    /** Create a client's undo and redo stacks. */
    constructor(client: UndoClient) {
        this.client = client;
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
    async latest(state: "done" | "undone"): Promise<Select<typeof undoEntry> | undefined> {
        await this.#queued;

        return await this.#entry(state);
    }

    /** Yield the party's history now and after each change, until aborted. */
    async *watch(signal: AbortSignal): AsyncGenerator<UndoHistory> {
        // yield the stacks now
        let last = await this.#history();
        yield last;

        // yield them again after each change
        const isSame = (next: UndoHistory) =>
            next.canUndo === last.canUndo &&
            next.canRedo === last.canRedo &&
            next.groups.length === last.groups.length &&
            next.groups.every((group, position) => group === last.groups[position]);
        while (!signal.aborted) {
            // wait for a change to the undo stack itself
            await this.client.$database.log.waitUntil(
                async () => !isSame(await this.#history()),
                signal,
                { tables: [undoEntry] },
            );

            // yield the history
            last = await this.#history();
            yield last;
        }
        signal.throwIfAborted();
    }

    /** Push an undoable mutation, returning composed steps when it composes into the latest. */
    async remember(
        database: DatabaseConnection,
        id: string,
        steps: readonly StoredStep[],
        composable: string | undefined,
    ): Promise<readonly StoredStep[] | undefined> {
        // read the latest entry first, clearing redo entries only when an undone entry sits on top
        const scoped = eq(undoEntry.scope, this.client.$scope);
        const readLatest = async () =>
            (
                await database
                    .select()
                    .from(undoEntry)
                    .where(scoped)
                    .orderBy(desc(undoEntry.sequence))
                    .limit(1)
            )[0];
        let latest = await readLatest();
        if (latest?.state === "undone") {
            await database.delete(undoEntry).where(and(scoped, eq(undoEntry.state, "undone")));
            latest = await readLatest();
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
            await database
                .update(undoEntry)
                .set({ steps: schema.json().parse(composed), time })
                .where(eq(undoEntry.id, latest.id));
            this.#open = latest.id;

            return composed;
        }

        // push a new entry, in the latest group when joining
        const isJoining = latest !== undefined && composed !== undefined;
        const sequence = (latest?.sequence ?? 0) + 1;
        await database.insert(undoEntry).values({
            id,
            scope: this.client.$scope,
            sequence,
            group: latest !== undefined && isJoining ? latest.group : id,
            state: "done",
            steps: schema.json().parse(steps),
            mutationId: id,
            time,
        });
        this.#open = id;

        // drop the groups past the depth only once enough entries exist to exceed it
        if (!isJoining && sequence > UNDO_DEPTH) {
            await this.#trim(database);
        }

        return undefined;
    }

    /** Fill an executed mutation's missing step results from the server. */
    static async settle(
        transaction: DatabaseConnection,
        mutationId: string,
        value: unknown,
    ): Promise<void> {
        // read the mutation's entry
        const [entry] = await transaction
            .select()
            .from(undoEntry)
            .where(eq(undoEntry.mutationId, mutationId));
        if (entry === undefined || !Array.isArray(value)) {
            return;
        }

        // fill missing results in call order, skipping the update when every step already has one
        const results: readonly unknown[] = value;
        const parsed = STORED_STEPS.parse(entry.steps);
        let isChanged = false;
        const steps = parsed.map((step, position) => {
            if (step.result === undefined && results[position] !== undefined) {
                isChanged = true;

                return { ...step, result: results[position] };
            }

            return step;
        });
        if (!isChanged) {
            return;
        }
        await transaction
            .update(undoEntry)
            .set({ steps: schema.json().parse(steps) })
            .where(eq(undoEntry.id, entry.id));
    }

    /** Drop the entries of mutations the server rejected. */
    static async forget(
        transaction: DatabaseConnection,
        mutations: readonly string[],
    ): Promise<void> {
        await transaction.delete(undoEntry).where(inArray(undoEntry.mutationId, [...mutations]));
    }

    /** Read the party's groups, and whether it can undo and redo. */
    async #history(): Promise<UndoHistory> {
        // read each group's first entry, whose state is the group's
        const heads = await this.client.$database
            .select({ group: undoEntry.group, state: undoEntry.state })
            .from(undoEntry)
            .where(and(eq(undoEntry.scope, this.client.$scope), eq(undoEntry.id, undoEntry.group)))
            .orderBy(asc(undoEntry.sequence));

        return {
            canUndo: heads.some((head) => head.state === "done"),
            canRedo: heads.some((head) => head.state === "undone"),
            groups: heads.map((head) => head.group),
        };
    }

    /** Drop the client's groups past the depth. */
    async #trim(database: DatabaseConnection): Promise<void> {
        // find the oldest group the depth allows, by its first entry
        const [oldest] = await database
            .select({ sequence: undoEntry.sequence })
            .from(undoEntry)
            .where(and(eq(undoEntry.scope, this.client.$scope), eq(undoEntry.id, undoEntry.group)))
            .orderBy(desc(undoEntry.sequence))
            .limit(1)
            .offset(UNDO_DEPTH - 1);

        // drop the entries before it
        if (oldest !== undefined) {
            await database
                .delete(undoEntry)
                .where(
                    and(
                        eq(undoEntry.scope, this.client.$scope),
                        lt(undoEntry.sequence, oldest.sequence),
                    ),
                );
        }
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
            const entries = await this.#group(from);
            const [first] = entries;
            if (first === undefined) {
                return false;
            }

            // invert its steps, dropping a group with nothing to invert
            const calls = await this.#inverseCalls(entries);
            if (calls.length === 0) {
                await this.client.$database.transaction(async (transaction) => {
                    await transaction.delete(undoEntry).where(eq(undoEntry.group, first.group));
                });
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

    /** Read the client's latest entry in a state: the last done, or the first undone. */
    async #entry(state: "done" | "undone"): Promise<Select<typeof undoEntry> | undefined> {
        const [entry] = await this.client.$database
            .select()
            .from(undoEntry)
            .where(and(eq(undoEntry.scope, this.client.$scope), eq(undoEntry.state, state)))
            .orderBy(state === "done" ? desc(undoEntry.sequence) : asc(undoEntry.sequence))
            .limit(1);

        return entry;
    }

    /** Read the entries of the client's latest group in a state, in sequence order. */
    async #group(from: "done" | "undone"): Promise<Select<typeof undoEntry>[]> {
        const latest = await this.#entry(from);
        if (latest === undefined) {
            return [];
        }

        return this.client.$database
            .select()
            .from(undoEntry)
            .where(eq(undoEntry.group, latest.group))
            .orderBy(asc(undoEntry.sequence));
    }

    /** Invert a group's composed steps in reverse order, none once a type changed release. */
    async #inverseCalls(entries: readonly Select<typeof undoEntry>[]): Promise<sync.Call[]> {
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
    #composeStored(previous: unknown, next: readonly StoredStep[]): StoredStep[] | undefined {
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
    #steps(stored: unknown): Step[] | undefined {
        const steps: Step[] = [];
        for (const step of STORED_STEPS.parse(stored)) {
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
        first: Select<typeof undoEntry>,
        calls: readonly sync.Call[],
        to: "done" | "undone",
        mutationId: string,
    ): Promise<void> {
        await this.client.$prediction.predict(
            this.client.$database,
            mutationId,
            this.client.$party,
            async (database) => {
                // predict each inverse call under the mutation's request, positions following on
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
                    steps.push(stepped.step);
                }

                // close the group
                this.#open = undefined;

                // fold the group into its first entry, holding the inverse steps in the new state
                await database
                    .delete(undoEntry)
                    .where(and(eq(undoEntry.group, first.group), ne(undoEntry.id, first.id)));
                await database
                    .update(undoEntry)
                    .set({
                        steps: schema.json().parse(steps),
                        state: to,
                        mutationId,
                        time: this.client.$environment.clock.now(),
                    })
                    .where(eq(undoEntry.id, first.id));

                return { kind: "add", calls, result: undefined };
            },
        );
    }
}
