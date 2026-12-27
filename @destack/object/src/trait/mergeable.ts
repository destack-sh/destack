import {
    defineTable,
    identifier,
    index,
    integer,
    json,
    Row,
    type Select,
    type SelectRecord,
    Table,
    TABLE,
    text,
} from "@destack/db";
import type { RowChange, Snapshot, Transaction } from "@destack/db/database";
import { argument, t } from "@destack/locale";
import { type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { ActionInput } from "../declare/input.ts";
import { CallError } from "../error/call.ts";
import { ObjectError, refuseInput } from "../error/error.ts";
import { MethodBuilder } from "../method/builder.ts";
import type { MethodCall } from "../method/call.ts";
import type { Method } from "../method/method.ts";
import { MATCH } from "../method/record.ts";
import { Step } from "../method/step.ts";
import type { ObjectType } from "../object/object.ts";
import type { ObjectStore } from "../server/store.ts";
import { TextEdit } from "../sequence/edit.ts";
import { TextNode } from "../sequence/element.ts";
import type { TextSpan } from "../sequence/mark.ts";
import { TextRope } from "../sequence/rope.ts";
import type { TextSchema } from "../sequence/schema.ts";
import { Chunk } from "../text/chunk.ts";
import { textChunkTable, textNodeTable } from "../text/table.ts";
import { callableTrait, type TraitBehavior, type TraitPermission } from "./trait.ts";
import { Trashable, type TrashableTable } from "./trashable.ts";

/** What merging takes: the duplicate, and the fields that keep its values. */
const MERGE_INPUT = schema.object({
    /** The duplicate, which a merge moves to the trash. */
    duplicate: ObjectReference,
    /** The fields to take from the duplicate though the object has a value. */
    take: schema.array(schema.string()).exactOptional(),
});

/** A stored object's scope and identifier. */
const SCOPED = schema.looseObject({ scope: schema.string(), id: schema.string() });

/** A reference to an object, with its type where it has one. */
const REFERENCE = schema.looseObject({ id: schema.string() });

/** The field a merge records the trashing of the duplicate under. */
const DELETED = "deletedAt";

/** The most objects one read releases, whose three conditions each stay below 1000 terms. */
const RELEASE_BATCH = 300;

/** The entries of a list field. */
const LIST = schema.array(schema.json());

/** The fields merges changed, which separating the duplicate writes back. */
export const mergeChange = defineTable(
    "merge_change",
    {
        /** The scope of the merged objects. */
        scope: text("scope").primaryKey(),
        /** The merged duplicate. */
        duplicateId: text("duplicate_id").primaryKey(),
        /** The place of the change among the merge's. */
        position: integer("position").primaryKey(),
        /** The object the duplicate was merged into. */
        mergedId: text("merged_id").notNull(),
        /** The package of the changed object's type. */
        packageId: identifier("package_id", "package").notNull(),
        /** The changed object's type. */
        type: text("type").notNull(),
        /** The changed object. */
        objectId: text("object_id").notNull(),
        /** The changed field. */
        field: text("field").notNull(),
        /** The value before the merge. */
        before: json("before", schema.json()),
        /** The value the merge wrote. */
        after: json("after", schema.json()),
        /** The edits taking a text back, none for a field of one value. */
        edits: json("edits", schema.array(TextEdit)).notNull(),
    },
    {
        constraints: (columns) => [
            index("merge_change_merged").on(columns.mergedId),
            index("merge_change_object").on(columns.objectId),
        ],
        log: {},
    },
);

/** The methods merging objects derives. */
export type MergeableMethodMap<Permission> = [Permission] extends [string]
    ? {
          readonly merge: Method<{
              kind: "custom";
              permission: Permission;
              input: typeof MERGE_INPUT;
              mutates: true;
          }>;
          readonly unmerge: Method<{
              kind: "custom";
              permission: Permission;
              input: typeof MERGE_INPUT;
              mutates: true;
          }>;
      }
    : {};

/** Objects whose duplicates merge into one. */
const mergeableTrait: TraitBehavior<TraitPermission> = {
    key: "mergeable",
    storages: ["durable"],
    options: (definition) => definition.mergeable,
    columns: () => ({}),
    constraints: () => [],
    methods: ({ by }, { restore }) => ({
        merge: Merge.merging(by),
        unmerge: Merge.separating(by),
        ...(restore === undefined || restore === false
            ? {}
            : { restore: Merge.restoring(restore.permission, by) }),
    }),
    validate: (_options, object) => {
        // require a trash, which takes the duplicate
        if (object.lifecycle.trashable === undefined) {
            throw new TypeError(`object ${object.name} merges duplicates, so it must be trashable`);
        }
    },
};

/** Merge duplicates into one object, separable while the duplicate is in the trash. */
export const mergeable = callableTrait("mergeable", mergeableTrait);

/** The method declarations of objects with a trash. */
const method = new MethodBuilder<TrashableTable>();

/** A mutation of one loaded object with a trash. */
type TargetCall = MethodCall<{ readonly table: TrashableTable }, unknown>;

/** The values one object takes in a merge. */
interface MergeWrite {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object's record before. */
    readonly record: Row;
    /** The values it takes, by field. */
    readonly values: Row;
}

/** A text a merge changed, as its record keeps it. */
type TextChange = Omit<
    Select<typeof mergeChange>,
    "scope" | "duplicateId" | "mergedId" | "position"
>;

/** A merge of a duplicate into the target of a call. */
export class Merge {
    /** The call on the object that stays. */
    readonly #call: TargetCall;
    /** The object that stays. */
    readonly #id: string;
    /** The duplicate. */
    readonly #duplicateId: string;

    /** Merge a duplicate into a call's target, refusing the target and other types and scopes. */
    constructor(call: TargetCall, duplicate: ObjectReference) {
        // take the two objects
        this.#call = call;
        this.#id = schema.string().parse(Row.parse(call.target)["id"]);
        this.#duplicateId = duplicate.id;

        // refuse anything but another object of the type and scope
        const expected = call.object.reference(call.scope, duplicate.id);
        const isAlike = ObjectReference.key(duplicate) === ObjectReference.key(expected);
        if (duplicate.id === this.#id || !isAlike) {
            throw refuseInput({ duplicate }, [
                { path: ["duplicate"], message: `another ${call.object.name} of the same scope` },
            ]);
        }
    }

    /** Find the object a duplicate was merged into last, following merges of merges. */
    static async into(
        view: Pick<Snapshot, "read">,
        scope: string,
        duplicateId: string,
    ): Promise<string> {
        // follow each merge to the object that stayed, which none merges into its own duplicate
        const where = { scope, duplicateId, field: DELETED };
        const found = await view.read(mergeChange).findFirst({ where });

        return found === undefined ? duplicateId : await Merge.into(view, scope, found.mergedId);
    }

    /** Enlist a store's removed rows in their transaction's commit, to release their merges. */
    static enlist(
        transaction: Transaction,
        store: Pick<ObjectStore, "objects" | "principal">,
    ): void {
        transaction.enlist(`destack.object.merge:${store.principal.id}`, {
            prepare: () => Merge.removed(transaction, store.objects),
            confirm: async () => {},
            cancel: async () => {},
        });
    }

    /** Release the merges of every object a transaction removed or purged, before it commits. */
    static async removed(transaction: Transaction, types: readonly ObjectType[]): Promise<void> {
        // skip the rows of texts, which merges record as edits of their object
        const tables = new Set(types.map((type) => type.table[TABLE].sqlName));
        tables.delete(textChunkTable[TABLE].sqlName);
        tables.delete(textNodeTable[TABLE].sqlName);

        // gather the objects by scope
        const removed = new Map<string, Set<string>>();
        for (const { table, before, after } of transaction.changes.changes) {
            const isGone = after === null || Trashable.isPurged(after);
            if (before === null || !isGone || !tables.has(table[TABLE].sqlName)) {
                continue;
            }
            const { scope, id } = SCOPED.parse(before);
            removed.set(scope, (removed.get(scope) ?? new Set()).add(id));
        }

        // release them, a batch at a time
        for (const [scope, ids] of removed) {
            const all = [...ids];
            for (let start = 0; start < all.length; start += RELEASE_BATCH) {
                const batch = new Set(all.slice(start, start + RELEASE_BATCH));
                await Merge.release(transaction, scope, batch);
            }
        }
    }

    /** Delete what merges recorded of removed objects, keeping the way to an object that stays. */
    static async release(
        transaction: Transaction,
        scope: string,
        removed: ReadonlySet<string>,
    ): Promise<void> {
        // read the changes of them and of their merges
        const ids = { in: [...removed] };
        const rows = await transaction
            .view()
            .read(mergeChange)
            .findMany({
                where: { scope, OR: [{ objectId: ids }, { duplicateId: ids }, { mergedId: ids }] },
            });
        if (rows.length === 0) {
            return;
        }

        // follow a removed object to the one it was merged into
        const next = new Map(
            rows
                .filter(({ field }) => field === DELETED)
                .map(({ duplicateId, mergedId }) => [duplicateId, mergedId]),
        );
        const follow = (id: string | undefined): string | undefined =>
            id !== undefined && removed.has(id) ? follow(next.get(id)) : id;

        // delete each value and text, and lead each duplicate to the object that stays
        const changes = rows.flatMap((before): RowChange[] => {
            const mergedId = before.field === DELETED ? follow(before.mergedId) : undefined;
            const after = mergedId === undefined ? null : { ...before, mergedId };

            return mergedId === before.mergedId ? [] : [{ table: mergeChange, before, after }];
        });
        await transaction.write(...changes);
    }

    /** Ask for the duplicate, another object of the type. */
    static input(object: ObjectType): ActionInput {
        return new ActionInput({
            name: "duplicate",
            presence: "required",
            label: t.context("label")`duplicate`,
            type: {
                kind: "object",
                types: [object.typeReference],
                source: "picked",
                where: undefined,
                within: undefined,
                isSeveral: false,
                typesByChoice: undefined,
                under: undefined,
                initial: undefined,
                permission: undefined,
            },
        });
    }

    /** Ask for the fields to take from the duplicate. */
    static fields(): ActionInput {
        return new ActionInput({
            name: "take",
            presence: "optional",
            label: t.context("label")`values to take`,
            type: { kind: "fields", from: "duplicate" },
        });
    }

    /** List the fields people see whose values differ, of which a merge keeps one. */
    static differing(object: ObjectType, kept: JsonObject, duplicate: JsonObject): string[] {
        return object.written.filter((name) => {
            // leave out texts and lists, which a merge joins, and guarded fields
            const [value, other] = [kept[name], duplicate[name]];
            const isJoined =
                object.text.includes(name) || (Array.isArray(value) && Array.isArray(other));
            const isGuarded = object.fields[name]?.access?.write !== undefined;
            const isShown = object.label(name) !== undefined && !isGuarded;

            return (
                isShown &&
                !isJoined &&
                !isEmpty(value) &&
                !isEmpty(other) &&
                !Step.same(value, other)
            );
        });
    }

    /** Declare the method merging a duplicate into its target. */
    static merging<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`Merge`,
                success: t`${argument("objects")} merged`,
                failure: t`Could not merge ${argument("objects")}`,
                event: t`merged a duplicate into ${argument("objects")}`,
                icon: "merge",
                permission,
                isPredicted: false,
                input: MERGE_INPUT,
                inverse: (step: Step) => [Step.record(step, "unmerge", step.input)],
            })
            .replace(async (call) =>
                new Merge(call, call.input.duplicate).merge(call.input.take ?? []),
            );
    }

    /** Declare the method separating a merged duplicate from its target. */
    static separating<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`Separate`,
                icon: "split",
                success: t`${argument("objects")} separated`,
                failure: t`Could not separate ${argument("objects")}`,
                event: t`separated a duplicate from ${argument("objects")}`,
                permission,
                isPredicted: false,
                input: MERGE_INPUT,
                inverse: (step: Step) => [Step.record(step, "merge", step.input)],
            })
            .replace(async (call) => {
                const merge = new Merge(call, call.input.duplicate);
                await merge.separate();

                return merge.kept();
            });
    }

    /** Declare the restoration that separates a merged duplicate from the object it went into. */
    static restoring(restoration: string, permission: string): Method {
        return Trashable.recovery(restoration, false, async (call) => {
            // separate it from the object it went into, where that remains
            const merge = await Merge.of(call, permission);
            if (merge !== undefined) {
                return await merge.separate();
            }

            // restore it by itself, forgetting a merge into an object purged since
            await Merge.forget(call);

            return await Trashable.restore(call);
        });
    }

    /** Read the merge that trashed a call's target, absent for one trashed by itself. */
    static async of(call: TargetCall, permission: string): Promise<Merge | undefined> {
        // find the object it went into
        const { object, scope, id } = call;
        const change = await call.transaction
            .view()
            .read(mergeChange)
            .findFirst({ where: { scope, duplicateId: id } });
        const kept =
            change === undefined
                ? undefined
                : await call
                      .read<Table>(object.table)
                      .findFirst({ where: { scope, id: change.mergedId } });
        if (change === undefined || kept === undefined) {
            return undefined;
        }

        // require the permission of the merge on it
        const reference = object.reference(scope, change.mergedId);
        await call.authorization.require(object.permission(permission), reference);

        // act on it with the duplicate
        const target = call.at(Table.complete(object.table, Row.parse(kept)));

        return new Merge(target, object.reference(scope, id));
    }

    /** Forget the merges of a call's target, so its address opens it again. */
    static async forget(call: TargetCall): Promise<void> {
        // delete what each merge recorded
        const { scope, id: duplicateId } = call;
        const view = call.transaction.view();
        const changes = await view.read(mergeChange).findMany({ where: { scope, duplicateId } });
        await call.write(
            ...changes.map((before): RowChange => ({ table: mergeChange, before, after: null })),
        );
    }

    /** Fill the target from the duplicate, move what refers to it, and trash it. */
    async merge(take: readonly string[]): Promise<SelectRecord<TrashableTable>> {
        // require the duplicate in use, and fields people change
        const call = this.#call;
        const { object } = call;
        const duplicate = await this.#duplicate();
        const phase = object.lifecycle.phase(duplicate, call.now);
        const unknown = take.find((name) => !object.written.includes(name));
        if (phase === "trashed") {
            throw object.refusal(this.#duplicateId, phase);
        } else if (unknown !== undefined) {
            throw refuseInput({ take: [...take] }, [
                { path: ["take"], message: `fields people change, not '${unknown}'` },
            ]);
        }

        // fill the target, then move what refers to the duplicate
        const record = Row.parse(call.target);
        const filled = this.#filled(record, duplicate, take);
        await this.#requireFields(Object.keys(filled));
        const values = { ...filled, ...(await this.#raised(record, duplicate)) };
        const writes: MergeWrite[] = [{ type: object, record, values }];
        for (const type of call.objects.filter((each) => each.storage === "durable")) {
            writes.push(...(await this.#moved(type)));
        }
        for (const write of writes) {
            await this.#write(write);
        }
        const texts = [...(await this.#joined(take)), ...(await this.#mentioned())];

        // record what each write replaced
        const changes = writes.flatMap(({ type, record: before, values: taken }) => {
            const [former, written] = [before, taken].map((each) =>
                type.table[TABLE].encodeRecord(each),
            );

            return Object.keys(taken).map((name) => ({
                packageId: type.package.id,
                type: type.name,
                objectId: schema.string().parse(before["id"]),
                field: name,
                before: former?.[name] ?? null,
                after: written?.[name] ?? null,
                edits: [],
            }));
        });

        // move the duplicate to the trash, which every merge records first
        const current = present(await this.#find(object, this.#duplicateId), "the duplicate");
        await call.at(Table.complete(call.object.table, current)).deleteObject();
        const trashed = {
            packageId: object.package.id,
            type: object.name,
            objectId: this.#duplicateId,
            field: DELETED,
            before: null,
            after: call.now,
            edits: [],
        };
        const merged = { scope: call.scope, duplicateId: this.#duplicateId, mergedId: this.#id };
        await call.write(
            ...[trashed, ...changes, ...texts].map((change, position): RowChange => ({
                table: mergeChange,
                before: null,
                after: { ...merged, ...change, position },
            })),
        );

        return this.kept();
    }

    /** Restore the duplicate, and write back what the merge changed and nobody has since. */
    async separate(): Promise<SelectRecord<TrashableTable>> {
        // read the merge's changes, newest first, refusing a duplicate of another object
        const call = this.#call;
        const { object } = call;
        const duplicate = await this.#duplicate();
        const merged = { scope: call.scope, duplicateId: this.#duplicateId, mergedId: this.#id };
        const changes = await call.transaction
            .view()
            .read(mergeChange)
            .findMany({ where: merged, orderBy: { position: "desc" } });
        if (changes.length === 0) {
            throw refuseInput({ duplicate: object.reference(call.scope, this.#duplicateId) }, [
                { path: ["duplicate"], message: `a duplicate merged into this ${object.name}` },
            ]);
        }

        // restore the duplicate
        const restored = await Trashable.restore(
            call.at(Table.complete(call.object.table, duplicate)),
        );

        // write each value back where the merge's still stands
        for (const change of changes.filter((each) => each.field !== DELETED)) {
            const type = call.objects.find(
                (each) => each.package.id === change.packageId && each.name === change.type,
            );
            const record = type === undefined ? undefined : await this.#find(type, change.objectId);
            if (type === undefined || record === undefined) {
                continue;
            }

            // take a text's edits back, which leaves what people wrote since
            const { field: name, before, after, edits } = change;
            if (edits.length > 0) {
                await this.#edit(type, change.objectId, name, edits);
                continue;
            }

            // write a value back where the merge's still stands
            const current = type.table[TABLE].encodeRecord(record)[name];
            if (Step.same(current, after)) {
                const values = Row.parse(Table.parse(type.table, { [name]: before }));
                await this.#write({ type, record, values });
            }
        }

        // forget the merge
        await call.write(
            ...changes.map((before): RowChange => ({ table: mergeChange, before, after: null })),
        );

        return restored;
    }

    /** Read the object that stays as the call has it. */
    async kept(): Promise<SelectRecord<TrashableTable>> {
        const { object } = this.#call;
        const row = present(await this.#find(object, this.#id), `the ${object.name} that stays`);

        return Table.complete(object.table, row);
    }

    /** Find an object's record in the call's scope as the call has it. */
    async #find(type: ObjectType, id: string): Promise<Row | undefined> {
        const where = { scope: this.#call.scope, id };
        const found = await this.#call.read<Table>(type.table).findFirst({ where });

        return found === undefined ? undefined : Row.parse(found);
    }

    /** Read the duplicate, which the caller must be allowed to merge too. */
    async #duplicate(): Promise<Row> {
        // read it, hiding one the caller cannot read as missing
        const { object, scope, authorization } = this.#call;
        const reference = object.reference(scope, this.#duplicateId);
        const found = await this.#find(object, this.#duplicateId);
        const { reading } = object;
        const isReadable =
            reading === undefined || (await authorization.check(reading, reference)).isAllowed;
        if (found === undefined || !isReadable) {
            throw CallError.missing(object.name, this.#duplicateId);
        }

        // require the permission of the merge on it
        await authorization.require(this.#call.permission(), reference);

        return found;
    }

    /** Fill the target's empty fields and the taken ones from the duplicate, joining lists. */
    #filled(target: Row, duplicate: Row, take: readonly string[]): Row {
        // compare each field people change
        const values: Record<string, Row[string]> = {};
        for (const name of this.#call.object.written) {
            const [kept, other] = [target[name], duplicate[name]];

            // leave the value where the duplicate has none
            if (other === undefined || isEmpty(other)) {
                continue;
            }
            // take the duplicate's value over an empty one, or where asked
            else if (isEmpty(kept) || take.includes(name)) {
                values[name] = other;
            }
            // add the entries of a list the target lacks
            else {
                const [list, more] = [LIST.safeParse(kept).data, LIST.safeParse(other).data];
                const added = (more ?? []).filter(
                    (entry) => list?.some((each) => Step.same(each, entry)) === false,
                );
                if (list !== undefined && added.length > 0) {
                    values[name] = this.#joinedList(name, [...list, ...added]);
                }
            }
        }

        return values;
    }

    /** Move a target below the duplicate to the duplicate's parent, whose children it takes. */
    async #raised(target: Row, duplicate: Row): Promise<Row> {
        // look for the duplicate among the target's ancestors
        const { object } = this.#call;
        let above = object.declared.nested?.in === "self" ? target["parent"] : null;
        while (above !== null && above !== undefined) {
            const { id } = REFERENCE.parse(above);
            if (id === this.#duplicateId) {
                return { parent: duplicate["parent"] ?? null };
            }
            above = (await this.#find(object, id))?.["parent"];
        }

        return {};
    }

    /** Check a joined list against its field, such as the most entries it takes. */
    #joinedList(name: string, list: JsonValue[]): JsonValue[] {
        // validate the list as input
        const { object } = this.#call;
        const field = present(object.fields[name], `the field '${name}'`);
        const checked = field.input.safeParse(list);

        // refuse one the field does not take, at the field
        if (!checked.success) {
            const issues = checked.error.issues.map((issue) => ({
                ...issue,
                path: [name, ...issue.path],
            }));
            throw refuseInput({ [name]: list }, issues);
        }

        return list;
    }

    /** Require reading fields of the duplicate and writing them on the target, where guarded. */
    async #requireFields(names: readonly string[]): Promise<void> {
        // check each field's guards
        const { object, scope, authorization } = this.#call;
        for (const name of names) {
            // read each guard on the object it protects
            const [column = name] = object.table[TABLE].stored([name]);
            const guards = [
                {
                    permission: object.guards[column],
                    id: this.#duplicateId,
                    message: `field '${name}' is forbidden: not readable`,
                },
                {
                    permission: object.fields[name]?.access?.write,
                    id: this.#id,
                    message: `field '${name}' is forbidden: not writable`,
                },
            ];

            // refuse a field the caller lacks the permission of
            for (const { permission, id, message } of guards) {
                const isAllowed =
                    permission === undefined ||
                    (
                        await authorization.check(
                            object.permission(permission),
                            object.reference(scope, id),
                        )
                    ).isAllowed;
                if (!isAllowed) {
                    throw ObjectError.of("FIELD_DENIED", message);
                }
            }
        }
    }

    /** Add the duplicate's texts below the target's, or in place of the taken ones. */
    async #joined(take: readonly string[]): Promise<TextChange[]> {
        // read each text of the two
        const { object, scope } = this.#call;
        const view = this.#call.transaction.view();
        const changes: TextChange[] = [];
        for (const name of object.text) {
            const read = async (id: string) =>
                await Chunk.sequence(view, scope, object.reference(scope, id), name);
            const [kept, other] = [await read(this.#id), await read(this.#duplicateId)];
            const allowed = present(object.fields[name]?.textSchema, `the text '${name}'`);
            const spans = other.spans(allowed);
            if (spans.length === 0) {
                continue;
            }

            // write the duplicate's into a run of its own
            await this.#requireFields([name]);
            const run = await this.#call.deriveId("merge");
            const isReplaced = take.includes(name) || kept.spans(allowed).length === 0;
            const rope = new TextRope([kept]);
            const edits = isReplaced
                ? rope.replace(spans, allowed, run)
                : rope.splice([{ text: startLine(spans, allowed) }], allowed, run);
            changes.push({
                packageId: object.package.id,
                type: object.name,
                objectId: this.#id,
                field: name,
                before: null,
                after: null,
                edits: await this.#edit(object, this.#id, name, edits),
            });
        }

        return changes;
    }

    /** Turn mentions and embeds of the duplicate in any text into the target's. */
    async #mentioned(): Promise<TextChange[]> {
        // edit each text with one, which moves the link it makes
        const { object, scope } = this.#call;
        const [from, to] = [this.#duplicateId, this.#id].map((id) => object.reference(scope, id));
        const changes: TextChange[] = [];
        for (const { type, id, field, edits } of await Chunk.retarget(
            this.#call,
            present(from, "the duplicate"),
            present(to, "the target"),
        )) {
            changes.push({
                packageId: type.package.id,
                type: type.name,
                objectId: id,
                field,
                before: null,
                after: null,
                edits: await this.#edit(type, id, field, edits),
            });
        }

        return changes;
    }

    /** Move a type's references from the duplicate to the target, but those already there. */
    async #moved(type: ObjectType): Promise<MergeWrite[]> {
        // look through each reference of the type, gathering the values of each object
        const call = this.#call;
        const writes = new Map<string, MergeWrite>();
        for (const [name, field] of Object.entries(type.fields)) {
            const isParent = name === "parent" && type.isAttachment;
            if (!field.isObjectReference || (isParent && !this.#isAttached(type))) {
                continue;
            }

            // move those to the duplicate, the ones with a key of the target's left behind
            const where = { scope: call.scope, [name]: { id: this.#duplicateId } };
            for (const found of await call.read<Table>(type.table).findMany({ where })) {
                const record = Row.parse(found);
                const { id } = REFERENCE.parse(record);
                const reference = REFERENCE.parse(record[name]);
                const moved = { ...writes.get(id)?.values, [name]: { ...reference, id: this.#id } };
                const isLeft =
                    Chunk.isTextLink(type, record) ||
                    this.#isCircular(type, record) ||
                    (await this.#isTaken(type, { ...record, ...moved }));
                if (!isLeft) {
                    writes.set(id, { type, record, values: moved });
                }
            }
        }

        return [...writes.values()];
    }

    /** Decide whether moving a row's reference would refer the target to itself. */
    #isCircular(type: ObjectType, record: Row): boolean {
        // compare the target with the row, and an attachment's references with it
        const isTarget = type.same(this.#call.object) && record["id"] === this.#id;
        const references = Object.entries(type.fields)
            .filter(([, field]) => field.isObjectReference)
            .map(([name]) => REFERENCE.safeParse(record[name]).data?.id);

        return isTarget || (type.isAttachment && references.includes(this.#id));
    }

    /** Decide whether people attach a type, unlike a revision or a preview. */
    #isAttached(type: ObjectType): boolean {
        // take those a trait's readers add, and those the object declares
        const { attachments } = this.#call.object;

        return type.on === undefined
            ? attachments.some(({ object }) => object.same(type))
            : type.on.every((on) => on.by === "read");
    }

    /** Decide whether another object has a row's unique key already. */
    async #isTaken(type: ObjectType, record: Row): Promise<boolean> {
        // compare each unique key of the type
        const row = type.table[TABLE].row(record);
        for (const [name, constraint] of Object.entries(type.declared.constraints ?? {})) {
            if (constraint.kind !== "unique") {
                continue;
            }

            // look for the key's holder
            const { on } = type.uniqueKey(name);
            const key = MATCH.parse(
                Object.fromEntries(on.map((column) => [column, row[column] ?? null])),
            );
            const definition = type.table[TABLE];
            const where = {
                AND: Object.entries(key).map(([column, value]) =>
                    definition.compare(column, value ?? { isNull: true }),
                ),
            };
            const holder = await this.#call.read<Table>(type.table).findFirst({ where });
            if (holder !== undefined) {
                return true;
            }
        }

        return false;
    }

    /** Edit an object's text as its next revision, answering the edits that undo it. */
    async #edit(
        type: ObjectType,
        id: string,
        field: string,
        edits: readonly TextEdit[],
    ): Promise<TextEdit[]> {
        // edit the text
        const call: MethodCall<{ readonly table: Table }, unknown> = this.#call;
        const owner = call.with({ object: type });
        const inverse = await Chunk.apply(owner, id, field, edits);

        // stamp the object, whose own permissions a merge leaves aside
        const record = present(await this.#find(type, id), `the ${type.name} of a text`);
        const target = owner.at(Table.complete(type.table, record));
        const after = { ...record, ...target.revised({}) };
        await call.write({ table: type.table, before: record, after });

        return inverse;
    }

    /** Write an object's values as its next revision, as the permission to merge allows. */
    async #write({ type, record, values }: MergeWrite): Promise<void> {
        const call: MethodCall<{ readonly table: Table }, unknown> = this.#call;
        const target = call.with({ object: type }).at(Table.complete(type.table, record));

        // update an object of the merged type within the caller's grant
        if (type.same(call.object)) {
            await target.update(values);
        }
        // move any other object, whose own permissions a merge leaves aside
        else if (Object.keys(values).length > 0) {
            const after = { ...record, ...target.revised(values) };
            await call.write({ table: type.table, before: record, after });
        }
    }
}

/** Start spans on a line of their own, or after a space in a text of one line. */
function startLine(spans: readonly TextSpan[], allowed: TextSchema): readonly TextSpan[] {
    // keep spans that start with a line
    const [first] = spans;
    if (first !== undefined && "node" in first && TextNode.isBlock(first.node)) {
        return spans;
    }
    // add a paragraph where the text has blocks
    else if (allowed.block("paragraph") !== undefined) {
        return [{ node: { type: "paragraph", value: null, depth: 0 } }, ...spans];
    }
    // else set them apart by a space
    else {
        return [{ text: " " }, ...spans];
    }
}

/** Decide whether a field has no value: none, no text or no entries. */
function isEmpty(value: unknown): boolean {
    return (
        value === undefined ||
        value === null ||
        value === "" ||
        (Array.isArray(value) && value.length === 0)
    );
}
