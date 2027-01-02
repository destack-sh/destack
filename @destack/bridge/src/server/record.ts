import { type AccessContext, Manager, type ManagerColumns } from "@destack/access";
import { type Row, Table } from "@destack/db";
import type { Snapshot, Transaction } from "@destack/db/database";
import {
    file,
    InputSchema,
    ObjectFile,
    type ObjectType,
    type RecordTimes,
    textChunk,
} from "@destack/object";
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
import { Creation, record, type RecordRow } from "../object/record.ts";
import { source } from "../object/source.ts";
import type { RecordFile } from "../record/file.ts";
import type { RecordLookup } from "./lookup.ts";
import { pick, readValues, type RecordMapping } from "./mapping.ts";
import { RecordMerge } from "./merge.ts";
import type { SourceReconciliation } from "./reconciliation.ts";
import { isTrashed, isTrashedWithParent, managedBy, parentOf, readRow } from "./row.ts";

/**
 * The checks for an unconfirmed record.
 *
 * They wait 1, 2, 4, 8, 16 and 32 seconds, about a minute in total.
 */
export const CONFIRMATION = RetryPolicy.of({ maximumAttempts: 7 });

/**
 * The longest delay of a planned creation: five minutes, the time between two listings.
 *
 * After a longer delay, a person decides whether to send it.
 */
export const LATE = 5 * 60_000;

/** The state of a record that is equal to its object. */
export const EQUAL = {
    plannedAt: null,
    changedAt: null,
    refusedAt: null,
    refusedReason: null,
    refusedValues: null,
} as const;

/** The revision number of a row. */
const REVISION = schema.number().int();

/** A change to send, with the object's values, null for `delete` and `restore`. */
export type RecordChange = {
    /** The values. */
    readonly values: JsonObject | null;
    /** The files that a creation sends, by key. */
    readonly files?: ReadonlyMap<string, ObjectFile>;
    /** The values of the objects that a creation includes, with files for the HTML. */
    readonly included?: readonly IncludedObject[];
} & (
    | { readonly method: "create"; readonly input: Omit<CreateInput, "address"> }
    | { readonly method: "update"; readonly input: Omit<UpdateInput, "address"> }
    | { readonly method: "delete"; readonly input: Omit<DeleteInput, "address"> }
    | { readonly method: "restore"; readonly input: Omit<RestoreInput, "address"> }
);

/** The change that a record still needs. */
type ObjectChange =
    | { readonly method: "delete" }
    | { readonly method: "restore" }
    | { readonly method: "stop" }
    | {
          readonly method: "create" | "update";
          /** The values of the object. */
          readonly values: JsonObject;
          /** The mapping between the record and the object. */
          readonly mapping: RecordMapping;
          /** The object's parent, absent at the top. */
          readonly parent: ObjectReference | undefined;
          /** The planned time, null to send it at once. */
          readonly plannedAt: number | null;
      };

/** A file that a creation sends. */
interface CreationFile {
    /** The identifier. */
    readonly id: string;
    /** The name. */
    readonly name: string;
    /** The file. */
    readonly content: ObjectFile;
    /** The Content-ID in the HTML of an included object, absent for the object's own file. */
    readonly contentId?: string | undefined;
}

/** An object that a new one includes. */
interface IncludedObject {
    /** The mapping between the object and the record. */
    readonly mapping: RecordMapping;
    /** The values for the provider, with files for the HTML. */
    readonly values: JsonObject;
    /** The files that the HTML shows. */
    readonly files: readonly CreationFile[];
}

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
                // skip a record below a purged object with an unsent deletion
                return (await lookup.isChanged(each.id)) ? "skipped" : "waiting";
            }
        }

        // create the object of a new record
        const { object: type } = mapping;
        const reference = row?.parent ?? (await lookup.object({ $type: item.type, key: item.key }));
        const { id } = reference;
        const isOpen = row !== undefined && new Creation(row).isOpen;
        const isPlanned = isOpen && mapping.isPlanned;
        const object = await readRow(transaction.view(), type, id);

        // leave the texts and the files of an object that was sent from here
        const isSent =
            object !== undefined &&
            mapping.isPlanned &&
            item.creation !== null &&
            item.creation === (await lookup.keyFor(id));
        const valuesOf = async (values: JsonObject) => {
            const read = await mapping.objectValues(values, lookup);

            return isSent ? mapping.sameValues(read) : read;
        };
        const known = sent ?? row?.progress?.values ?? {};
        const theirs = {
            // take the sent values of a planned object
            ...(isPlanned ? mapping.pick(known) : {}),
            ...(await valuesOf(item.values)),
        };
        const manager = await this.#manager(mapping, item, Object.keys(theirs));
        const target = { ...type.in(owner.scope), id };
        if (object === undefined) {
            // skip a purged object with an unsent deletion
            if (row !== undefined && row.values !== null && row.changedAt !== null) {
                return "skipped";
            }
            const place = mapping.place(owner.parent.id, parent);
            await this.#write(
                manager,
                [type.call("create", { ...theirs, ...target, ...place })],
                RecordReconciliation.#timesOf(item, item.createdAt),
            );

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
        if (isForeign || (isTrashedWithParent(object) && !isPlanned)) {
            return "skipped";
        }

        // send a deletion again, except for a planned object that was already sent
        const isDeletable = declaration.methods.delete !== undefined;
        const isUnsent = row.goneAt === null || sent !== undefined;
        if (isTrashed(object) && !isPlanned && isUnsent && (isOwn || isOpen) && isDeletable) {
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
            isOpen || isRestored
                ? // take the fields that only the provider can change
                  { ...theirs, ...pick(ours, fixed) }
                : await valuesOf(present(row.values, "the values of a record"));
        const base = { ...last, ...sent, ...(isPlanned ? pick(ours, fixed) : {}) };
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
        if (!isOwn && !isOpen && !isUntouched) {
            return "skipped";
        }
        await RecordReconciliation.#manage(this.#step.transaction, type, object, manager);

        // record the values that won over the provider
        if (sent === undefined) {
            const { actors } = await this.#step.authorize();
            await TrackedHistory.override(transaction, {
                object: type,
                parent: reference,
                caller: { subject: this.#source.author, actors },
                requestId: this.#step.requestId,
                fields: merge.overrides,
                now: this.#source.now,
                environment: this.#source.store.environment,
            });
        }

        // restore the object, move to the new parent, and update
        const isRestorable = isTrashed(object) && !isTrashedWithParent(object);
        const isTop = mapping.rootIdOf(object) !== undefined && parentOf(object) === undefined;
        const calls = [
            ...(isRestorable ? [type.call("restore", target)] : []),
            ...(isTop && parent !== undefined
                ? [type.call("move", { ...target, parent: { id: parent.id } })]
                : []),
            ...this.#calls(type, target, merge.objectValues),
        ];
        await this.#write(manager, calls, RecordReconciliation.#timesOf(item, null));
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
            await this.#settle(EQUAL);

            return undefined;
        }
        // stop the creation of a deleted object
        else if (change.method === "stop") {
            await this.refuse("stopped", null);

            return undefined;
        }
        // refuse a change of an unreadable record
        else if (isUnreadable) {
            await this.refuse("unreadable", "values" in change ? change.values : null);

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
            const planned = { ...EQUAL, plannedAt, changedAt: plannedAt };
            calls.push(record.call("replace", { ...target, ...planned }));

            return undefined;
        }

        // refuse a creation where the person may only read
        const values = row.progress?.values ?? change.values;
        if (method === "create" && !owner.isCreatable) {
            await this.refuse("readonly", values);

            return undefined;
        }

        // wait for the parent's record, and for referenced records
        const isNested = method === "create" && change.parent?.id !== owner.parent.id;
        const above = isNested ? change.parent : undefined;
        const parent = above && { id: above.id, key: await lookup.key(above.id) };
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
                await this.refuse("reference", values);

                return undefined;
            }
        }

        // convert the values for the provider
        const recordValues = await mapping.recordValues(values, lookup);
        if (method === "update") {
            return { method, input: { key, version, values: recordValues }, values };
        }

        // omit missing values of a new record
        const filled = filledOf(recordValues);

        // read the included objects
        const { files: limit } = lookup.declaration.methods.create ?? {};
        const included = row.progress === null ? await this.#included(row, mapping) : [];
        if (typeof included === "string") {
            await this.refuse(included, values);

            return undefined;
        }

        // refuse files over the limit
        const own =
            limit === undefined || row.progress !== null ? [] : await this.#files(row.parent);
        const files = [...own, ...included.flatMap((each) => each.files)];
        const total = files.reduce((sum, { content }) => sum + content.size, 0);
        if (limit !== undefined && total > limit.size) {
            await this.refuse("size", values);

            return undefined;
        }

        // refer to each file by key
        const input = {
            key,
            parent: parent?.key ?? null,
            values: filled,
            files: files.map(({ id, name, content: { type, size }, contentId }) => ({
                key: id,
                name,
                type,
                size,
                ...(contentId === undefined ? {} : { contentId }),
            })),
            ...(row.progress === null ? {} : { progress: row.progress.state }),
        };

        return {
            method,
            input,
            values,
            files: new Map(files.map(({ id, content }) => [id, content])),
            included,
        };
    }

    /** Read the objects that a new one includes, the nearest first, or the refusal. */
    async #included(
        row: RecordRow,
        mapping: RecordMapping,
    ): Promise<readonly IncludedObject[] | "included" | "reference"> {
        // follow the objects from one to the next
        const { lookup, transaction } = this.#step;
        const view = transaction.view();
        const limit = lookup.declaration.methods.create?.included;
        const { object: type } = mapping;
        const found: IncludedObject[] = [];
        let left = limit?.size ?? 0;
        let next = mapping.included(
            present(await readRow(view, type, row.parent.id), "the object"),
        );
        while (next !== undefined) {
            // require one of the same source
            const object = next === null ? undefined : await readRow(view, type, next.id);
            if (
                next === null ||
                object === undefined ||
                mapping.rootIdOf(object) !== this.#source.row.parent.id
            ) {
                return "reference";
            }

            // stop at the limit
            const read = pick(await readValues(view, type, object), mapping.fields);
            const values = filledOf(await mapping.recordValues(read, lookup));
            left -= mapping.size(values);
            if (left < 0) {
                return "included";
            }

            // require the files that the HTML shows
            const files = await this.#shown(next, mapping.shown(values));
            if (files === undefined) {
                return "reference";
            }
            found.push({ mapping, values, files });
            next = mapping.included(object);
        }

        return found;
    }

    /** Read the files that an included object shows, absent when one is missing. */
    async #shown(
        object: ObjectReference,
        shown: readonly RecordFile[],
    ): Promise<readonly CreationFile[] | undefined> {
        // read the files by identifier
        const ids = await this.#step.lookup.files(
            object.id,
            shown.map(({ key }) => key),
        );
        const files = shown.length === 0 ? [] : await this.#files(object);

        // join each file with the Content-ID
        const found = shown.flatMap(({ key, contentId }) =>
            files.filter(({ id }) => id === ids.get(key)).map((each) => ({ ...each, contentId })),
        );

        return found.length === shown.length ? found : undefined;
    }

    /** Read the files of an object, the oldest first. */
    async #files(parent: ObjectReference): Promise<readonly CreationFile[]> {
        const { scope } = this.#source.row;
        const files = await this.#step.transaction
            .view()
            .read(file.table)
            .findMany({
                where: { scope, parent },
                orderBy: { createdAt: "asc", id: "asc" },
            });

        return files.map(({ id, name, content }) => ({
            id: String(id),
            name,
            content: ObjectFile.parse(content),
        }));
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
        // read the object
        const { view, lookup, type } = context;
        const { declaration } = lookup;
        const { methods } = declaration;
        const mapping = declaration.mapping(row.type);
        const object = await readRow(view, type, row.parent.id);
        if (mapping === undefined) {
            return undefined;
        }

        // send the deletion of a purged object
        const isThere = row.values !== null && row.goneAt === null;
        if (object === undefined) {
            const isUnsent = isThere && row.changedAt !== null && methods.delete !== undefined;

            return isUnsent ? { method: "delete" } : undefined;
        }

        // skip a detached object
        if (row.values !== null && !isManagedBy(type, object, row.source.id)) {
            return undefined;
        }

        // stop a planned creation, unless the first step is done
        const creation = new Creation(row);
        const isPending = mapping.isPlanned && creation.isPending;
        if (isTrashed(object) && isPending && !creation.isUnderway) {
            return { method: "stop" };
        }
        // delete the record of a deleted object
        else if (isTrashed(object) && !isPending) {
            return isThere && !isTrashedWithParent(object) && methods.delete !== undefined
                ? { method: "delete" }
                : undefined;
        }

        // restore a deleted record, unless its parent restores it
        if (row.values !== null && row.goneAt !== null && methods.restore !== undefined) {
            const isInside = await RecordReconciliation.#isInsideDeleted(view, row, object);

            return isInside ? undefined : { method: "restore" };
        }

        // create the record of a new or restored object
        const ours = await readValues(view, type, object);
        const parent = parentOf(object);
        if (row.values === null || row.goneAt !== null) {
            // continue a creation, or plan a new one
            const plannedAt = creation.isUnderway ? null : mapping.plannedAt(object);
            const isDraft = mapping.isPlanned && !creation.isUnderway && plannedAt === null;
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

    /** Report whether an object or the record of its parent is deleted. */
    static async isDeleted(view: Snapshot, row: RecordRow, object: Row): Promise<boolean> {
        return (
            isTrashed(object) || (await RecordReconciliation.#isInsideDeleted(view, row, object))
        );
    }

    /** Report whether the record of an object's parent is deleted. */
    static async #isInsideDeleted(view: Snapshot, row: RecordRow, object: Row): Promise<boolean> {
        // skip an object without a parent
        const above = parentOf(object);
        if (above === undefined) {
            return false;
        }

        // read the record of the parent
        const parent = await view.read(record.table).findFirst({
            where: { source: { id: row.source.id }, parent: { id: above.id } },
        });

        return parent !== undefined && parent.goneAt !== null;
    }

    /** Store the provider's answer to a change. */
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
        // compare the object again after its deletion
        else if (method === "delete") {
            const { now: goneAt, store } = this.#source;
            const { transaction, lookup } = this.#step;
            const change = await RecordReconciliation.compare(
                { ...row, goneAt },
                { view: transaction.view(), lookup, type: store.requireType(row.parent) },
            );
            const changedAt = change === undefined ? null : goneAt;
            await this.#settle({ ...EQUAL, goneAt, changedAt });
        }
        // delete the object of a deleted record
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

    /** Check an unconfirmed record again later, or refuse it after the last check. */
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

    /** Store a refusal, and end a refused creation. */
    async refuse(reason: RefusalReason, sent: JsonObject | null, isEnded = false): Promise<void> {
        await this.#settle({
            ...this.#refusal(reason, sent),
            ...(isEnded ? { progress: null } : {}),
        });
    }

    /** Store the state of a record, or delete it after a purge of its object. */
    async #settle(
        state: Partial<Pick<RecordRow, keyof typeof EQUAL | "goneAt" | "progress">>,
    ): Promise<void> {
        // write the state, or delete the record
        const row = this.#requireRow();
        const { transaction, calls } = this.#step;
        const type = this.#source.store.requireType(row.parent);
        const object = await readRow(transaction.view(), type, row.parent.id);
        calls.push(
            object === undefined
                ? record.call("delete", record.target(row))
                : record.call("replace", { ...record.target(row), ...state }),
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
        await this.#settle({ goneAt: this.#source.now, changedAt: null });

        // skip deleted and detached objects
        const type = this.#source.store.requireType(row.parent);
        const view = this.#step.transaction.view();
        const object = await readRow(view, type, row.parent.id);
        const above = object && parentOf(object);
        if (
            object === undefined ||
            (above !== undefined && parents.has(above.id)) ||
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

    /** Release the object of a record, and return the calls on the record. */
    static async release(
        store: ObjectStore,
        transaction: Transaction,
        row: RecordRow,
    ): Promise<readonly Call[]> {
        // delete the record of a purged object
        const type = store.requireType(row.parent);
        const object = await readRow(transaction.view(), type, row.parent.id);
        if (object === undefined) {
            return [record.call("delete", record.target(row))];
        }

        // release a managed object
        if (Manager.isManaged(managedBy(type, object))) {
            await RecordReconciliation.#manage(transaction, type, object, null);
        }

        return [];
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
        // create the row, or replace the one of its creation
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
        // update the row, except its refusal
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
                    plannedAt: null,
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

        // retain the detached fields of a managed object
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
    async #write(manager: Manager, calls: readonly Call[], times?: RecordTimes): Promise<void> {
        if (calls.length > 0) {
            await this.#source.write(this.#step, calls, manager, times);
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

    /** Read when a record changed at the provider, otherwise at a fallback, absent for unknown. */
    static #timesOf(item: CollectionRecord, fallback: number | null): RecordTimes | undefined {
        const updatedAt = item.updatedAt ?? fallback;

        return updatedAt === null
            ? undefined
            : { createdAt: item.createdAt ?? updatedAt, updatedAt };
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

/** Leave out the missing values. */
function filledOf(values: JsonObject): JsonObject {
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
}

/** Report whether a source manages an object. */
function isManagedBy(type: ObjectType, object: Row, sourceId: string): boolean {
    if (!type.isDeclarable()) {
        return false;
    }
    const columns: ManagerColumns = Table.record(type.table, object);

    return Manager.isManaged(columns) && Manager.read(columns)?.object?.id === sourceId;
}
