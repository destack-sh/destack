import { Predicate, type Select, TABLE, defineTable, identifier, index, text } from "@destack/db";
import type { RowChange, Snapshot, Transaction } from "@destack/db/database";
import { schema } from "@destack/schema";
import type { ObjectType } from "./object.ts";
import type { ObjectStore } from "../server/store.ts";
import { ObjectError } from "../error/error.ts";

/** The most values one read releases former keys for, half the 1000 terms of a condition. */
const RELEASE_BATCH = 500;

/** The keys and identifiers objects held before, each resolving until another object takes it. */
export const formerKey = defineTable(
    "former_key",
    {
        /** The scope the key was unique within. */
        scope: text("scope").primaryKey(),
        /** The package declaring the keyed type. */
        packageId: identifier("package_id", "package").primaryKey(),
        /** The keyed type. */
        type: text("type").primaryKey(),
        /** The former key, or the former identifier of a numbered object. */
        key: text("key").primaryKey(),
        /** The object that held it. */
        objectId: text("object_id").notNull(),
    },
    {
        constraints: (columns) => [index("former_key_object").on(columns.objectId)],
        log: {},
        restore: "missing",
    },
);

/** The scope and type former keys are unique within. */
type FormerOwner = Pick<Select<typeof formerKey>, "scope" | "packageId" | "type">;

/** The rows of one type and scope a transaction wrote, whose former keys the store follows. */
interface FormerWrite {
    /** The scope and type the keys are unique within. */
    readonly owner: FormerOwner;
    /** The type. */
    readonly type: ObjectType;
    /** The written rows. */
    readonly changes: RowChange[];
}

/** The keys and identifiers objects held before, as the store records and resolves them. */
export const FormerKey = {
    /** Enlist a store's written rows in their transaction's commit, to keep their former keys. */
    enlist(transaction: Transaction, store: Pick<ObjectStore, "objects" | "principal">): void {
        transaction.enlist(`destack.object.former:${store.principal.id}`, {
            prepare: () => FormerKey.written(transaction, store.objects),
            confirm: async () => {},
            cancel: async () => {},
        });
    },

    /** Report whether a type's objects keep the keys or identifiers they held before. */
    isKept(type: ObjectType): boolean {
        return type.keyRenamed === "former" || type.numbering?.identifier === "live";
    },

    /** Follow every row of a type keeping former keys a transaction wrote, before it commits. */
    async written(transaction: Transaction, types: readonly ObjectType[]): Promise<void> {
        // gather the written rows of each type keeping former keys, once all calls wrote them
        const kept = new Map(
            types
                .filter((type) => FormerKey.isKept(type))
                .map((type) => [type.table[TABLE].sqlName, type]),
        );
        const written = new Map<string, FormerWrite>();
        for (const change of transaction.changes.changes) {
            // read the change's type and scope, none for a type keeping no former keys
            const type = kept.get(change.table[TABLE].sqlName);
            const row = change.after ?? change.before;
            if (type === undefined || row === null) {
                continue;
            }
            const owner = { scope: schema.string().parse(row["scope"]), ...FormerKey.of(type) };

            // gather it with the others of its type and scope
            const grouping = JSON.stringify(owner);
            const group = written.get(grouping) ?? { owner, type, changes: [] };
            group.changes.push(change);
            written.set(grouping, group);
        }

        // follow each group at once, as a project's rename rewrites all its tasks
        for (const group of written.values()) {
            await FormerKey.follow(transaction, group);
        }
    },

    /** Follow a type's written rows: keep their former keys, release taken and removed ones. */
    async follow(transaction: Transaction, written: FormerWrite): Promise<void> {
        // read what each object takes, gives up and drops
        const { owner, type, changes } = written;
        const taken: string[] = [];
        const removed: string[] = [];
        const kept: { readonly key: string; readonly objectId: string }[] = [];
        for (const { before, after } of changes) {
            const held = before === null ? [] : FormerKey.names(type, before);
            const holding = after === null ? [] : FormerKey.names(type, after);
            const row = after ?? before;
            const objectId = schema.string().parse(row?.["id"]);

            // take the new names, and keep the old ones of an object that stays
            taken.push(...holding.filter((name) => !held.includes(name)));
            if (after === null) {
                removed.push(objectId);
            } else {
                const former = held.filter((name) => !holding.includes(name));
                kept.push(...former.map((key) => ({ key, objectId })));
            }
        }

        // free the taken names and those of removed objects, then keep the former ones
        await FormerKey.release(transaction, owner, "key", taken);
        await FormerKey.release(transaction, owner, "objectId", removed);
        if (kept.length > 0) {
            await transaction.write(
                ...kept.map((former) => ({
                    table: formerKey,
                    before: null,
                    after: { ...owner, ...former },
                })),
            );
        }
    },

    /** Read the names an object's row holds: its key, and its live identifier. */
    names(type: ObjectType, row: Readonly<Record<string, unknown>>): string[] {
        const key = type.keyRenamed === "former" ? type.readKey(row) : undefined;
        const live = type.numbering?.identifier === "live" ? row["identifier"] : undefined;

        return [key, live].filter((name) => typeof name === "string");
    },

    /** Find the object that held a key or an identifier before, in a scope if given. */
    async find(
        view: Pick<Snapshot, "read">,
        type: ObjectType,
        key: string,
        scope: string | undefined,
    ): Promise<{ readonly scope: string; readonly id: string } | undefined> {
        // match an identifier in any case, as a live one, and a key exactly
        const isNumbered = type.address.identify(key) === "number";
        const named = isNumbered ? { ilike: Predicate.literal(key) } : key;

        // read the holders, refusing a key several objects held
        const found = await view.read(formerKey).findMany({
            where: { ...(scope === undefined ? {} : { scope }), ...FormerKey.of(type), key: named },
        });
        const holders = new Set(found.map((each) => each.objectId));
        if (holders.size > 1) {
            throw ObjectError.of(
                "KEY_INVALID",
                `key '${key}' is invalid: several '${type.plural}' held it, so use an identifier`,
            );
        }
        const [held] = found;

        return held === undefined ? undefined : { scope: held.scope, id: held.objectId };
    },

    /** Read a type's columns in the table. */
    of(type: ObjectType): Pick<FormerOwner, "packageId" | "type"> {
        return { packageId: type.package.id, type: type.name };
    },

    /** Delete the former keys of an owner with any of the given values, a batch at a time. */
    async release(
        transaction: Transaction,
        owner: FormerOwner,
        column: "key" | "objectId",
        values: readonly string[],
    ): Promise<void> {
        for (let start = 0; start < values.length; start += RELEASE_BATCH) {
            // read the batch's former keys
            const batch = values.slice(start, start + RELEASE_BATCH);
            const where = { ...owner, [column]: { in: batch } };
            const rows = await transaction.view().read(formerKey).findMany({ where });

            // delete them at the rows read
            if (rows.length > 0) {
                await transaction.write(
                    ...rows.map((before) => ({ table: formerKey, before, after: null })),
                );
            }
        }
    },
};
