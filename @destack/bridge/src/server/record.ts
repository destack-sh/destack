import { type AccessContext, Manager, type ManagerColumns } from "@destack/access";
import { type Row, Table } from "@destack/db";
import type { Snapshot, Transaction } from "@destack/db/database";
import { InputSchema, type ObjectType, textChunk } from "@destack/object";
import { RetryPolicy } from "@destack/environment";
import { type ObjectStore, TrackedHistory } from "@destack/object/server";
import { canonicalize, Identifier, type JsonObject, present, schema } from "@destack/schema";
import { type Call, ObjectReference } from "@destack/sync";
import type {
    CollectionRecord,
    CreateInput,
    DeleteInput,
    RestoreInput,
    UpdateInput,
    RefusalReason,
} from "../declare/collection.ts";
import { BridgeError } from "../error/error.ts";
import { record, type RecordRow } from "../object/record.ts";
import { source } from "../object/source.ts";
import type { RecordLookup } from "./lookup.ts";
import { pick, readValues, type RecordMapping } from "./mapping.ts";
import { RecordMerge } from "./merge.ts";
import type { SourceReconciliation } from "./reconciliation.ts";
import { isTrashed, isTrashedWithParent, managedBy, parentIdOf, readRow } from "./row.ts";

/**
 * How often the server looks for an unconfirmed record, waiting twice as long each time.
 *
 * The waits are 1, 2, 4, 8, 16 and 32 seconds, so a person reads it after a minute.
 */
export const CONFIRMATION = RetryPolicy.of({ maximumAttempts: 7 });

/**
 * The longest delay of a planned creation, five minutes as between two listings.
 *
 * A later one may be at the provider already, as after a restored backup, so a person decides.
 */
export const LATE = 5 * 60_000;

/** The state of a record that is equal to its object, apart from the progress of its creation. */
export const EQUAL = {
    changedAt: null,
    refusedAt: null,
    refusedReason: null,
    refusedValues: null,
} as const;

/** The revision number of a row. */
const REVISION = schema.number().int();

/** A change to send, with the object's values, null for a deletion or a restoration. */
export type RecordChange = { readonly values: JsonObject | null } & (
    | { readonly method: "create"; readonly input: Omit<CreateInput, "address"> }
    | { readonly method: "update"; readonly input: Omit<UpdateInput, "address"> }
    | { readonly method: "delete"; readonly input: Omit<DeleteInput, "address"> }
    | { readonly method: "restore"; readonly input: Omit<RestoreInput, "address"> }
);

/** The change that a record still needs. */
type ObjectChange =
    | { readonly method: "delete" }
    | { readonly method: "restore" }
    | {
          readonly method: "create" | "update";
          /** The values of the object. */
          readonly values: JsonObject;
          /** The mapping between the record and the object. */
          readonly mapping: RecordMapping;
          /** The object's parent. */
          readonly parent: ObjectReference;
          /** The planned time, null for at once. */
          readonly plannedAt: number | null;
      };

/** One transaction of a source's run. */
export interface RecordStep {
    /** The transaction. */
    readonly transaction: Transaction;
    /** The request its writes belong to. */
    readonly requestId: string;
    /** The links between records and objects. */
    readonly lookup: RecordLookup;
    /** Authorize the person who follows. */
    readonly authorize: () => Promise<AccessContext>;
    /** The calls that write the record rows. */
    readonly calls: Call[];
}

/** The synchronization of one record and its object. */
export class RecordReconciliation {
    /** The run of the source. */
    readonly #source: SourceReconciliation;
    /** The step. */
    readonly #step: RecordStep;
    /** The record's row, absent for a new record. */
    readonly #row: RecordRow | undefined;

    /** Reconcile a record in a step. */
    constructor(reconciliation: SourceReconciliation, step: RecordStep, row?: RecordRow) {
        this.#source = reconciliation;
        this.#step = step;
        this.#row = row;
    }

    /**
     * Update the object from the provider's record, and return the result.
     *
     * - "equal": the record and the object are the same.
     * - "changed": the object has a change to send.
     * - "waiting": the record needs another record first.
     * - "skipped": the record is unchanged, or its object is detached.
     *
     * A record with sent values is the answer to a change.
     */
    async receive(
        item: CollectionRecord,
        sent?: JsonObject,
    ): Promise<"equal" | "changed" | "waiting" | "skipped"> {
        // skip an unchanged record
        const row = this.#row;
        const isSame =
            row !== undefined &&
            row.goneAt === null &&
            row.version === item.version &&
            canonicalize(row.values) === canonicalize(item.values);
        const { row: owner } = this.#source;
        const { declaration } = this.#step.lookup;
        const mapping = declaration.mapping(item.type);
        if (mapping === undefined || (isSame && sent === undefined && owner.readAt !== null)) {
            return "skipped";
        }

        // wait for the parent and for referenced objects
        await this.#step.authorize();
        const { transaction, lookup } = this.#step;
        const parent = item.parent === null ? undefined : await lookup.object(item.parent);
        const keys = await mapping.keys(item.values);
        const references = await Promise.all(keys.map(async (key) => await lookup.object(key)));
        for (const each of [...(parent === undefined ? [] : [parent]), ...references]) {
            const type = this.#source.store.requireType(each);
            if ((await readRow(transaction.view(), type, each.id)) === undefined) {
                return "waiting";
            }
        }

        // create the object of a new record
        const { object: type } = mapping;
        const reference = row?.parent ?? (await lookup.object({ $type: item.type, key: item.key }));
        const { id } = reference;
        const theirs = await mapping.objectValues(item.values, lookup);
        const manager = await this.#manager(mapping, item, Object.keys(theirs));
        const object = await readRow(transaction.view(), type, id);
        const target = { ...type.in(owner.scope), id };
        if (object === undefined) {
            const below = { id: parent?.id ?? owner.parent.id };
            await this.#write(manager, [
                type.call("create", { ...theirs, ...target, parent: below }),
            ]);

            return await this.#store(item, reference, "equal");
        }

        // refuse an identifier of another object
        const columns = managedBy(type, object);
        const isOwn = Manager.manages(columns, manager);
        if (row === undefined) {
            throw BridgeError.of(
                "RECORD_INVALID",
                `record '${item.key}' is invalid: its object is taken`,
            );
        }

        // skip a detached object, or one in the trash with its parent
        const isForeign = !isOwn && columns.managerInstallationId !== null;
        if (isForeign || isTrashedWithParent(object)) {
            return "skipped";
        }

        // keep a deletion that is still to send
        const isMade = row.values === null;
        const isDeletable = declaration.methods.delete !== undefined;
        const isUnsent = row.goneAt === null || sent !== undefined;
        if (isTrashed(object) && isUnsent && (isOwn || isMade) && isDeletable) {
            await RecordReconciliation.#manage(this.#step.transaction, type, object, manager);

            return await this.#store(item, reference, "changed");
        }

        // merge both sides with their last common values
        const ours = await readValues(transaction.view(), type, object);
        const writable = mapping.writable(item.fields);
        const fixed = Object.keys(theirs).filter((name) => !writable.includes(name));
        const isRestored =
            row.goneAt !== null && !isTrashed(object) && declaration.methods.restore !== undefined;
        const last =
            isMade || isRestored
                ? // take the fields that only the provider can change
                  { ...theirs, ...pick(ours, fixed) }
                : await mapping.objectValues(present(row.values, "the values of a record"), lookup);
        const base = { ...last, ...sent };
        const fields = Object.keys(theirs).filter((name) => !columns.detachedFields.includes(name));
        const isLater =
            item.updatedAt !== null && RecordReconciliation.#editedAt(object, row) > item.updatedAt;
        const merge = new RecordMerge(
            mapping,
            { base, ours, theirs },
            {
                fields,
                writable,
                // prefer the provider's answer
                isOurs: sent !== undefined || isLater,
            },
        );

        // skip a detached object with changes
        const isUntouched =
            !isTrashed(object) &&
            Object.keys(base).every((name) => mapping.isEqual(name, ours[name], base[name]));
        if (!isOwn && !isMade && !isUntouched) {
            return "skipped";
        }
        await RecordReconciliation.#manage(this.#step.transaction, type, object, manager);

        // record the values that won over the provider
        if (sent === undefined) {
            await TrackedHistory.override(transaction, {
                object: type,
                parent: reference,
                caller: await this.#step.authorize(),
                requestId: this.#step.requestId,
                fields: merge.overrides,
                now: this.#source.now,
                environment: this.#source.store.environment,
            });
        }

        // update the object
        await this.#write(manager, [
            ...(isTrashed(object) ? [type.call("restore", target)] : []),
            ...this.#calls(type, target, merge.objectValues),
        ]);
        const isLeft = Object.keys(merge.recordValues).length > 0;

        return await this.#store(item, reference, isLeft ? "changed" : "equal");
    }

    /**
     * Read the change to send, "waiting" for another record, absent for none.
     *
     * It refuses a change that refers to an object without a record.
     */
    async change(mayWait: boolean): Promise<RecordChange | "waiting" | undefined> {
        // check the person's access
        await this.#step.authorize();
        const { transaction, lookup, calls } = this.#step;
        const row = this.#requireRow();
        const { row: owner } = this.#source;
        const change = await RecordReconciliation.compare(row, {
            view: transaction.view(),
            lookup,
            type: this.#source.store.requireType(row.parent),
        });
        const { key, version } = row;
        const isUnreadable = owner.unreadable.some((each) => each.key === key);
        if (change === undefined) {
            calls.push(record.call("replace", { ...record.target(row), ...EQUAL }));

            return undefined;
        }
        // refuse a change of an unreadable record
        else if (isUnreadable) {
            this.refuse("unreadable", "values" in change ? change.values : null);

            return undefined;
        } else if (change.method === "delete") {
            return { method: "delete", input: { key, version }, values: null };
        } else if (change.method === "restore") {
            return { method: "restore", input: { key }, values: null };
        }

        // wait for the time of a planned creation
        const { method, mapping, plannedAt } = change;
        const { time } = this.#source;
        const target = record.target(row);
        if (plannedAt !== null && plannedAt > time) {
            calls.push(record.call("replace", { ...target, ...EQUAL, changedAt: plannedAt }));

            return undefined;
        }

        // refuse a creation where the person may only read
        const values = row.progress?.values ?? change.values;
        if (method === "create" && !owner.isCreatable) {
            this.refuse("readonly", values);

            return undefined;
        }

        // wait a second for the row of a new parent, and refuse a change that waits too long
        const isOutside = method === "create" && change.parent.id !== owner.parent.id;
        const parentKey = isOutside ? await lookup.parentKey(change.parent) : undefined;
        const isNew = Math.max(plannedAt ?? 0, row.createdAt) > time - LATE;
        const isAwaited = isNew && lookup.isIncluded(change.parent);
        if (isOutside && parentKey === undefined && isAwaited) {
            const changedAt = time + RetryPolicy.interval(CONFIRMATION, 1, () => 1);
            calls.push(record.call("replace", { ...target, changedAt }));

            return undefined;
        }

        // wait for referenced records
        const parent = isOutside ? { id: change.parent.id, key: parentKey } : undefined;
        const references = await Promise.all(
            (await mapping.objects(values)).map(async (id) => ({ id, key: await lookup.key(id) })),
        );
        for (const { id, key: found } of [
            ...(parent === undefined ? [] : [parent]),
            ...references,
        ]) {
            if (found === undefined) {
                if (mayWait && (await lookup.isChanged(id))) {
                    return "waiting";
                }
                this.refuse("reference", values);

                return undefined;
            }
        }

        // convert the values for the provider
        const recordValues = await mapping.recordValues(values, lookup);
        if (method === "update") {
            return { method, input: { key, version, values: recordValues }, values };
        }

        // omit missing values of a new record
        const filled = Object.entries(recordValues).filter(([, value]) => value !== null);
        const input = {
            key,
            parent: parent?.key ?? null,
            values: Object.fromEntries(filled),
            ...(row.progress === null ? {} : { progress: row.progress.state }),
        };

        return { method, input, values };
    }

    /** Find the change that a record needs, absent for none. */
    static async compare(
        row: RecordRow,
        context: {
            /** The view of the database. */
            readonly view: Snapshot;
            /** The links between records and objects. */
            readonly lookup: RecordLookup;
            /** The object type. */
            readonly type: ObjectType;
        },
    ): Promise<ObjectChange | undefined> {
        // skip deleted and detached objects
        const { view, lookup, type } = context;
        const { declaration } = lookup;
        const { methods } = declaration;
        const mapping = declaration.mapping(row.type);
        const object = await readRow(view, type, row.parent.id);
        const isManaged = object !== undefined && isManagedBy(type, object, row.source.id);
        if (mapping === undefined || object === undefined || (row.values !== null && !isManaged)) {
            return undefined;
        }

        // delete the record of a deleted object
        const isThere = row.values !== null && row.goneAt === null;
        if (isTrashed(object)) {
            return isThere && !isTrashedWithParent(object) && methods.delete !== undefined
                ? { method: "delete" }
                : undefined;
        }

        // restore a deleted record, which its parent's one brings back
        if (row.values !== null && row.goneAt !== null && methods.restore !== undefined) {
            const isInside = await RecordReconciliation.#isInsideDeleted(view, row, object);

            return isInside ? undefined : { method: "restore" };
        }

        // create the record of a new or restored object
        const ours = await readValues(view, type, object);
        const parent = ObjectReference.parse(object["parent"]);
        if (row.values === null || row.goneAt !== null) {
            // continue a creation under way, and send a planned object once
            const plannedAt = row.progress === null ? mapping.plannedAt(object) : null;
            const isDraft = mapping.isPlanned && row.progress === null && plannedAt === null;
            const isSent = mapping.isPlanned && row.values !== null;
            const values = pick(ours, mapping.fields);

            return !mapping.isCreatable || isDraft || isSent
                ? undefined
                : { method: "create", values, mapping, parent, plannedAt };
        }

        // update changed fields
        const base = await mapping.objectValues(row.values, lookup);
        const fields = mapping
            .writable(null)
            .filter((field) => type.isChangeable(object, { field }));
        const { recordValues: values } = new RecordMerge(
            mapping,
            { base, ours, theirs: base },
            { fields, writable: fields, isOurs: true },
        );

        return Object.keys(values).length === 0
            ? undefined
            : { method: "update", values, mapping, parent, plannedAt: null };
    }

    /** Report whether an object is in the trash, or inside a deleted record. */
    static async isDeleted(view: Snapshot, row: RecordRow, object: Row): Promise<boolean> {
        return (
            isTrashed(object) || (await RecordReconciliation.#isInsideDeleted(view, row, object))
        );
    }

    /** Report whether the record of an object's parent is deleted. */
    static async #isInsideDeleted(view: Snapshot, row: RecordRow, object: Row): Promise<boolean> {
        const parent = await view.read(record.table).findFirst({
            where: { source: { id: row.source.id }, parent: { id: parentIdOf(object) } },
        });

        return parent !== undefined && parent.goneAt !== null;
    }

    /** Store the provider's answer to a change, null for a deleted record. */
    async accept(
        method: RecordChange["method"],
        answer: CollectionRecord | null,
        sent: JsonObject | null,
    ): Promise<void> {
        // store the record
        const row = this.#requireRow();
        if (answer !== null) {
            await this.receive(answer, sent ?? {});
        }
        // compare the object again, which a person may have restored during its deletion
        else if (method === "delete") {
            const { now: goneAt, store } = this.#source;
            const { transaction, lookup, calls } = this.#step;
            const change = await RecordReconciliation.compare(
                { ...row, goneAt },
                { view: transaction.view(), lookup, type: store.requireType(row.parent) },
            );
            const changedAt = change === undefined ? null : goneAt;
            calls.push(
                record.call("replace", { ...record.target(row), ...EQUAL, goneAt, changedAt }),
            );
        }
        // delete the object of a record that the provider deleted before the change
        else {
            const settled = { ...row, ...EQUAL };
            await new RecordReconciliation(this.#source, this.#step, settled).remove(new Set());
        }
    }

    /** Store the progress of a creation. */
    progress(state: JsonObject, values: JsonObject): void {
        const row = this.#requireRow();
        const progress = { state, values, failures: 0 };
        this.#step.calls.push(record.call("replace", { ...record.target(row), progress }));
    }

    /** Look for an unconfirmed record again later, or store the refusal after a minute. */
    wait(sent: JsonObject | null): void {
        // count the attempt
        const row = this.#requireRow();
        const progress = present(row.progress, "the progress of a creation");
        const failures = progress.failures + 1;
        const { calls } = this.#step;
        const interval = RetryPolicy.interval(CONFIRMATION, failures, () => 1);
        calls.push(
            record.call("replace", {
                ...record.target(row),
                progress: { ...progress, failures },
                ...(RetryPolicy.isRetried(CONFIRMATION, failures)
                    ? { changedAt: this.#source.time + interval }
                    : this.#refusal("unconfirmed", sent)),
            }),
        );
    }

    /** Store a refusal with the refused values, and end a creation that the provider refused. */
    refuse(reason: RefusalReason, sent: JsonObject | null, isEnded = false): void {
        this.#step.calls.push(
            record.call("replace", {
                ...record.target(this.#requireRow()),
                ...this.#refusal(reason, sent),
                ...(isEnded ? { progress: null } : {}),
            }),
        );
    }

    /** Build the state of a refused change. */
    #refusal(refusedReason: RefusalReason, refusedValues: JsonObject | null) {
        return { ...EQUAL, refusedAt: this.#source.now, refusedReason, refusedValues };
    }

    /** Delete the object of a deleted record, unless its parent is deleted too. */
    async remove(parents: ReadonlySet<string>): Promise<void> {
        // mark the record as deleted
        const row = this.#requireRow();
        const { now: goneAt } = this.#source;
        this.#step.calls.push(
            record.call("replace", { ...record.target(row), goneAt, changedAt: null }),
        );

        // skip deleted and detached objects
        const type = this.#source.store.requireType(row.parent);
        const view = this.#step.transaction.view();
        const object = await readRow(view, type, row.parent.id);
        if (
            object === undefined ||
            parents.has(parentIdOf(object)) ||
            (await RecordReconciliation.isDeleted(view, row, object))
        ) {
            return;
        }
        const columns = managedBy(type, object);
        const manager = Manager.isManaged(columns) ? Manager.read(columns) : null;
        if (manager === null) {
            return;
        }

        // release a changed object
        if (row.changedAt !== null) {
            await RecordReconciliation.#manage(this.#step.transaction, type, object, null);
        }
        // delete an unchanged object
        else {
            const target = { ...type.in(row.scope), id: row.parent.id };
            await this.#write(manager, [type.call("delete", target)]);
        }
    }

    /** Release the object of a record to the space, and build the calls on the record. */
    static async release(
        store: ObjectStore,
        transaction: Transaction,
        row: RecordRow,
    ): Promise<readonly Call[]> {
        // skip deleted and detached objects
        const type = store.requireType(row.parent);
        const object = await readRow(transaction.view(), type, row.parent.id);
        if (object !== undefined && Manager.isManaged(managedBy(type, object))) {
            await RecordReconciliation.#manage(transaction, type, object, null);
        }

        // forget an unsent deletion, which blocks the purge of its object
        const isUnsent = row.changedAt !== null || row.refusedAt !== null;

        return object !== undefined && isTrashed(object) && isUnsent
            ? [record.call("replace", { ...record.target(row), ...EQUAL })]
            : [];
    }

    /** Require the row of a known record. */
    #requireRow(): RecordRow {
        return present(this.#row, "the row of a record");
    }

    /** Store the provider's record, and return the result. */
    async #store<Outcome extends "equal" | "changed">(
        item: CollectionRecord,
        object: ObjectReference,
        outcome: Outcome,
    ): Promise<Outcome> {
        // create the row of a new record, or replace the one of its creation
        const { type, key, values, version } = item;
        const row = this.#row;
        const { calls, lookup } = this.#step;
        if (row?.key !== key) {
            if (row !== undefined) {
                calls.push(record.call("delete", record.target(row)));
            }
            const { scope, id } = this.#source.row;
            calls.push(
                record.call("create", {
                    ...record.in(scope),
                    id: await lookup.id({ $type: type, key }),
                    parent: object,
                    source: source.reference(scope, id),
                    type,
                    key,
                    values,
                    version,
                    listedAt: this.#source.now,
                    ...(outcome === "changed" ? { changedAt: this.#source.now } : {}),
                }),
            );
        }
        // update the row, keeping a refusal
        else {
            const changedAt = row.refusedAt === null ? (row.changedAt ?? this.#source.now) : null;
            const state = outcome === "changed" ? { changedAt } : EQUAL;
            calls.push(
                record.call("replace", {
                    ...record.target(row),
                    values,
                    version,
                    listedAt: this.#source.now,
                    goneAt: null,
                    progress: null,
                    ...state,
                }),
            );
        }

        return outcome;
    }

    /**
     * Describe the source as the manager of an object.
     *
     * No stack has this pair of installation and package, so no stack removes the object.
     */
    async #manager(
        mapping: RecordMapping,
        item: CollectionRecord,
        names: readonly string[],
    ): Promise<Manager> {
        // manage the fields that people cannot change
        const { row, store } = this.#source;
        const { declaration } = this.#step.lookup;
        const writable = mapping.writable(item.fields);

        return Manager.schema.parse({
            installationId: store.as(source).subject.id,
            packageId: row.parent.packageId,
            name: await this.#step.lookup.id({ $type: item.type, key: item.key }),
            object: {
                id: row.id,
                fields: names.filter((name) => !writable.includes(name)),
                isDeletable: declaration.methods.delete !== undefined && item.isDeletable,
            },
        });
    }

    /** Set the manager of an object. */
    static async #manage(
        transaction: Transaction,
        type: ObjectType,
        object: Row,
        manager: Manager | null,
    ): Promise<void> {
        // skip the same manager
        const { managerObject, managerName } = managedBy(type, object);
        const isSame =
            managerName === (manager?.name ?? null) &&
            canonicalize(managerObject) === canonicalize(manager?.object ?? null);
        if (isSame) {
            return;
        }

        // keep the detached fields of a managed object
        const { detachedFields, ...columns } = Manager.values(manager);
        await transaction.write({
            table: type.table,
            before: object,
            after: {
                ...object,
                ...columns,
                ...(manager === null ? { detachedFields } : {}),
                revision: REVISION.parse(object["revision"]) + 1,
            },
        });
    }

    /** Run calls on the object as its manager. */
    async #write(manager: Manager, calls: readonly Call[]): Promise<void> {
        if (calls.length > 0) {
            await this.#source.write(this.#step, calls, manager);
        }
    }

    /** Build the calls that update an object's fields and texts. */
    #calls(type: ObjectType, target: JsonObject, values: JsonObject): Call[] {
        // separate fields and texts
        const updatable = InputSchema.fields(type.input("update")).shape;
        const fields = Object.entries(values).filter(([name]) => Object.hasOwn(updatable, name));
        const texts = Object.entries(values).filter(([name]) => type.text.includes(name));

        return [
            ...(fields.length === 0
                ? []
                : [type.call("update", { ...target, ...Object.fromEntries(fields) })]),
            ...texts.map(([field, text]) =>
                type.call("replace", {
                    ...target,
                    field,
                    text: present(text, `the text of '${field}'`),
                    run: Identifier.create(textChunk.identity, this.#source.store.environment),
                }),
            ),
        ];
    }

    /**
     * Read when a person last changed an object.
     *
     * A source writes an object before its record, so a later time is a person's change.
     */
    static #editedAt(object: Row, row: RecordRow): number {
        const updatedAt = schema.number().parse(object["updatedAt"]);

        return updatedAt > row.updatedAt
            ? updatedAt
            : (row.changedAt ?? row.refusedAt ?? updatedAt);
    }
}

/** Report whether a source manages an object. */
function isManagedBy(type: ObjectType, object: Row, sourceId: string): boolean {
    if (!type.isDeclarable()) {
        return false;
    }
    const columns: ManagerColumns = Table.record(type.table, object);

    return Manager.isManaged(columns) && Manager.read(columns)?.object?.id === sourceId;
}
