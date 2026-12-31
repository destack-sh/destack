import { Duration, present, Retention, schema } from "@destack/schema";
import {
    type ColumnBuilder,
    integer,
    Now,
    type Row,
    type SelectRecord,
    type Table,
} from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { ObjectError } from "../error/error.ts";
import type { MethodCall } from "../method/call.ts";
import { defineMethod, Method } from "../method/method.ts";
import { type IdAddress, method, MethodBuilder } from "../method/builder.ts";
import { Step } from "../method/step.ts";
import { type FieldColumn, field } from "../field/field.ts";
import type { TraitTable } from "../object/table.ts";
import {
    Empty,
    type MethodProcedure,
    type ObjectSchema,
    type Procedure,
    type ReplayFields,
    type RowSchema,
    type TargetFields,
} from "../method/procedure.ts";
import { ObjectKey, type ObjectType } from "../object/object.ts";
import { type Trait, type TraitBehavior, callableTrait } from "./trait.ts";
import type { ObjectReconciliation } from "../object/controller.ts";

/** The options of a trash. */
export type TrashableDefinition<Permissions extends string = string> = {
    /** How long deleted objects stay restorable. */
    readonly within: Duration;
    /** The permission deleting and by default restoring and purging the objects. */
    readonly by: Permissions;
    /** The object permission whose holders restore the objects, `by` when absent. */
    readonly restore?: Permissions;
    /** The object permission whose holders purge the objects, `by` when absent. */
    readonly purge?: Permissions;
    /** What a purge retains, the record or nothing. */
    readonly retain?: "record";
    /** The external work a purge prepares before its transaction, such as releasing storage. */
    readonly prepared?: schema.Schema;
};

/** The options a type declares a trash with, its window a month when absent. */
type TrashOptions = Omit<TrashableDefinition, "within"> &
    Partial<Pick<TrashableDefinition, "within">>;

/** The columns recording the deletion and the purge of a retained record's content. */
export type DeletionBuilderMap<Deletion> = Deletion extends TrashableDefinition
    ? DeletionColumns &
          (Deletion extends {
              readonly retain: "record";
          }
              ? { purgedAt: ColumnBuilder<FieldColumn<number, false, false>> }
              : {})
    : {};

/** The methods a trash derives. */
export type TrashableMethodMap<Deletion> = Deletion extends TrashableDefinition
    ? {
          readonly delete: Method<{
              kind: "delete";
              permission: Deletion["by"];
              mutates: true;
              address: IdAddress;
          }>;
          readonly restore: Method<{
              kind: "restore";
              permission: RestorePermission<Deletion>;
              mutates: true;
          }>;
          readonly purge: Method<{
              kind: "purge";
              permission: PurgePermission<Deletion>;
              prepared: PurgePrepared<Deletion>;
              mutates: true;
          }>;
      } & (Deletion extends { readonly retain: "record" }
          ? {
                readonly discard: Method<{
                    kind: "custom";
                    permission: PurgePermission<Deletion>;
                    output: typeof Empty;
                    mutates: true;
                }>;
            }
          : {})
    : {};

/** The permission restoring needs: the one `restore` sets, else `by`. */
type RestorePermission<Deletion extends TrashableDefinition> = Deletion extends {
    readonly restore: infer Restore extends string;
}
    ? Restore
    : Deletion["by"];

/** The permission purging needs: the one `purge` sets, else `by`. */
type PurgePermission<Deletion extends TrashableDefinition> = Deletion extends {
    readonly purge: infer Purge extends string;
}
    ? Purge
    : Deletion["by"];

/** The external work a purge prepares: the schema `prepared` sets, else none. */
type PurgePrepared<Deletion extends TrashableDefinition> = Deletion extends {
    readonly prepared: infer Prepared extends schema.Schema;
}
    ? Prepared
    : never;

/** The most deletions one purge mutation removes: about a millisecond of deletes. */
const PURGE_ROWS = 100;

/** The subject that deleted a record, absent until then. */
const DELETION_FIELDS = {
    /** The subject whose call deleted the record. */
    deletedBy: field.subject().optional().readOnly(),
};

/** Objects deleted to a trash, restorable within a window and purged after it. */
const trashableTrait: TraitBehavior<TrashableDefinition> = {
    key: "trashable",
    storages: ["durable"],
    options: (definition) => definition.trashable,
    fields: () => DELETION_FIELDS,
    columns: (options) => ({
        ...Trashable.columns(),
        ...(options.retain === "record"
            ? {
                  /** The time a purge destroyed the retained record's content, null before. */
                  purgedAt: integer("purged_at"),
              }
            : {}),
    }),
    constraints: () => [],
    methods: (options) => ({
        delete: method.delete({ permission: options.by }),
        restore: Trashable.restoration("restore", options.restore ?? options.by, options),
        purge: Trashable.restoration("purge", options.purge ?? options.by, options),
        ...(options.retain === "record"
            ? { discard: Trashable.discard(options.purge ?? options.by) }
            : {}),
    }),
    // purge each scope's deletions as their windows end, a batch per mutation
    controllers: (options, object) => {
        // find the method purging the type's objects, whatever its name
        const [purge] = present(
            Object.entries(object.methods).find(([, declared]) => declared.kind === "purge"),
            `the purge method of ${object.name}`,
        );

        // purge each object after its window
        const trigger = {
            name: "purge",
            when: {
                deletedAt: { lte: new Now().minus(options.within) },
                ...(options.retain === "record" ? { purgedAt: { isNull: true } } : {}),
            },
            by: ["scope"],
        } as const;

        // purge every object where no parent's purge replaces its own
        const parent = Trashable.remover(object);
        const isRemoval =
            options.prepared === undefined && object.method(purge).phases === undefined;
        if (parent === undefined || options.retain !== undefined || !isRemoval) {
            return [{ ...trigger, call: purge, batch: PURGE_ROWS }];
        }

        // leave a child to its parent's purge
        const isMarked = object.parent?.delete === "trash";

        return [
            {
                ...trigger,
                when: { ...trigger.when, ...(isMarked ? { isTrashedWithParent: false } : {}) },
                reconcile: (reconciliation) =>
                    Trashable.purgeDue(object, purge, parent, reconciliation),
            },
        ];
    },
    validate: (options, object) => {
        // refuse controlled objects
        if (object.declared.controlled !== undefined) {
            throw new TypeError(
                `object ${object.name} cannot be trashable: its controller finishes its deletion`,
            );
        }

        // validate the window and retention
        Duration.require(options.within, `recovery window of ${object.name}`);
        if (options.retain !== undefined && options.retain !== "record") {
            throw new TypeError(`purges of ${object.name} must retain the record or nothing`);
        }
    },
};

/** Declare a trash with its window. */
const declareTrash = callableTrait("trashable", trashableTrait);

/** Delete objects to a trash, restorable for a month unless the type sets another window. */
export const trashable = Object.assign(
    <const Given extends TrashOptions>(
        options: Given,
    ): Trait<"trashable", NoInfer<Given> & Pick<TrashableDefinition, "within">> =>
        declareTrash({ within: Retention.month, ...options }),
    trashableTrait,
);

/** The procedures a trash derives besides deleting. */
export type TrashableProcedures<Object extends ObjectType> = {
    restore: Procedure<
        schema.Object<TargetFields<Object> & ReplayFields<Object>>,
        RowSchema<Object>
    >;
    purge: Procedure<schema.Object<TargetFields<Object> & ReplayFields<Object>>, schema.Object<{}>>;
};

/** The method declarations of trashable objects whose purge retains the record. */
const retainedMethod = new MethodBuilder<RetainedTable>();

/** A trashable object type's table, with its deletion columns. */
export type TrashableTable = TraitTable<{ readonly trashable: TrashableDefinition }>;

/** A trashable object type's table that retains purged records, with its purge column. */
type RetainedTable = TraitTable<{
    readonly trashable: TrashableDefinition & { readonly retain: "record" };
}>;

/** The signature of a restoration: a restore or a purge, with the purge's prepared work. */
type RestorationConfiguration = {
    kind: "restore" | "purge";
    permission: string;
    prepared: schema.Schema;
    mutates: true;
};

/** The columns, methods and handlers of objects deleted to a trash. */
export const Trashable = {
    /** Declare the time a record was deleted. */
    columns: deletionColumns,

    /** The subject that deleted a record, absent until then. */
    fields: DELETION_FIELDS,

    /** Declare the method restoring a deleted object by a handler. */
    recovery(
        permission: string,
        isPredicted: boolean,
        handler: (
            context: MethodCall<{ readonly table: TrashableTable }, unknown>,
        ) => Promise<SelectRecord<TrashableTable>>,
    ): Method<RestorationConfiguration> {
        return defineMethod<RestorationConfiguration & { table: TrashableTable }>({
            ...restorationShape("restore", permission),
            isPredicted,
            result: "object",
            handler,
            inverse: (step: Step) => {
                // delete the restored object to its trash again
                const call = Step.call(step, "delete", Step.target(step));

                return call === undefined ? undefined : [call];
            },
        });
    },

    /** Restore a deleted object, or purge it for good. */
    restoration(
        kind: "restore" | "purge",
        permission: string,
        options: TrashableDefinition,
    ): Method<RestorationConfiguration> {
        // restore within the recovery window, undone by deleting again
        if (kind === "restore") {
            return Trashable.recovery(permission, true, (context) => Trashable.restore(context));
        }
        // purge a retained record by the type's handler, which destroys its content
        else if (options.retain === "record") {
            return defineMethod<RestorationConfiguration & { table: RetainedTable }>({
                ...restorationShape(kind, permission),
                isPredicted: false,
                result: "value",
                ...(options.prepared === undefined ? {} : { prepared: options.prepared }),
                handler: (context) => Trashable.purgeRetained(context),
                async execute(this: Method, context: MethodCall) {
                    // require the type to implement the purge
                    if (this.phases?.handle === undefined) {
                        throw new TypeError(
                            `object ${context.object.name} keeps purged records, so its purge must destroy their content`,
                        );
                    }

                    return Method.handle(this, context);
                },
            });
        }
        // purge any other object, removing it
        else {
            return defineMethod<RestorationConfiguration & { table: TrashableTable }>({
                ...restorationShape(kind, permission),
                isPredicted: true,
                result: "value",
                ...(options.prepared === undefined ? {} : { prepared: options.prepared }),
                handler: (context) => Trashable.purge(context),
            });
        }
    },

    /** Remove a purged record at the loaded revision, by holders of the purge permission. */
    discard<const Permission extends string>(permission: Permission) {
        return retainedMethod
            .mutation({
                permission,
                visibility: "package",
                output: Empty,
            })
            .handle(async (context) => {
                // require a purged record
                if (!Trashable.isPurged(context.target)) {
                    throw ObjectError.of(
                        "PURGE_BLOCKED",
                        `cannot discard ${context.object.name}: not purged`,
                    );
                }

                // delete it at the loaded revision
                await context.remove();

                return {};
            });
    },

    /** Find the parent type whose purge removes the objects with it, if any. */
    remover(object: ObjectType): ObjectType | undefined {
        const { parent } = object;
        const isRemoving = parent !== undefined && parent.delete !== "restrict";

        return isRemoving && parent.object !== "any" && !parent.object.isRetained()
            ? parent.object
            : undefined;
    },

    /** Purge the objects of a pass, leaving each to the purge of a parent whose window ended. */
    async purgeDue(
        object: ObjectType,
        purge: string,
        parent: ObjectType,
        {
            rows,
            database,
            now,
            mutate,
        }: Pick<ObjectReconciliation, "rows" | "database" | "now" | "mutate">,
    ): Promise<void> {
        // purge a batch per transaction, read again after a lost race
        const ids = rows.map((row) => ObjectKey.parse(row).id);
        for (let start = 0; start < ids.length; start += PURGE_ROWS) {
            await database.commit(async (transaction) => {
                // read the due objects and their due parents
                const view = transaction.view();
                const batch = ids.slice(start, start + PURGE_ROWS);
                const due = await Trashable.due(object, batch, now, view);
                const parents = due.flatMap((row) => object.parentReference(row)?.id ?? []);
                const removing = await Trashable.due(parent, [...new Set(parents)], now, view);
                const removed = new Set(removing.map((row) => ObjectKey.parse(row).id));

                // purge the objects no parent's purge removes
                const calls = due.flatMap((row) => {
                    const under = object.parentReference(row)?.id;

                    return under !== undefined && removed.has(under)
                        ? []
                        : [object.call(purge, object.target(ObjectKey.parse(row)))];
                });
                if (calls.length > 0) {
                    await mutate(calls, { transaction });
                }
            });
        }
    },

    /** Read the objects in the trash past their window, among some. */
    async due(
        object: ObjectType,
        ids: readonly string[],
        now: number,
        view: Pick<Snapshot, "read">,
    ): Promise<Row[]> {
        // read none of a type without a trash
        const { trashable: options } = object.lifecycle;
        if (options === undefined || ids.length === 0) {
            return [];
        }
        const end = now - Duration.milliseconds(options.within);

        return await view
            .read<Table>(object.table)
            .findMany({ where: { id: { in: [...ids] }, deletedAt: { lte: end } } });
    },

    /** Read the recovery of a call's served object type, which its host may set. */
    readRecovery(context: MethodCall): TrashableDefinition {
        return present(
            context.object.lifecycle.trashable,
            `the recovery of ${context.object.name}`,
        );
    },

    /** Clear a deletion that is still restorable. */
    async restore(
        context: MethodCall<{ readonly table: TrashableTable }, unknown>,
    ): Promise<SelectRecord<TrashableTable>> {
        // require an unpurged deletion within its window
        const { object } = context;
        const target = context.target;
        const requested = target.deletedAt;
        if (requested === null) {
            throw ObjectError.of("DELETION_BLOCKED", `cannot restore ${object.name}: not deleted`);
        } else if (Trashable.isPurged(target)) {
            throw ObjectError.of("PURGE_BLOCKED", `cannot restore ${object.name}: purged`);
        } else if (
            context.now - requested >=
            Duration.milliseconds(Trashable.readRecovery(context).within)
        ) {
            throw ObjectError.of(
                "RECOVERY_BLOCKED",
                `cannot restore ${object.name}: past its recovery window`,
            );
        }

        // restore it under a live parent, with the children trashed with it
        await context.requireParentReady(object.parentReference(target));
        const restored = await context.update({
            deletedAt: null,
            deletedBy: null,
        });
        await context.cascade(ObjectKey.parse(target).id, "restore");

        return restored;
    },

    /** Purge an object in the trash, removing it at the loaded revision. */
    async purge(
        context: MethodCall<{ readonly table: TrashableTable }, unknown>,
    ): Promise<Record<string, never>> {
        Trashable.requireTrashed(context);
        await context.remove();

        return {};
    },

    /** Purge a retained record in the trash, marking its content destroyed. */
    async purgeRetained(
        context: MethodCall<{ readonly table: RetainedTable }, unknown>,
    ): Promise<Record<string, never>> {
        Trashable.requireTrashed(context);
        await context.update({ purgedAt: context.now });

        return {};
    },

    /** Require an object in the trash, purged at most once. */
    requireTrashed(context: MethodCall<{ readonly table: TrashableTable }, unknown>): void {
        const { object } = context;
        const target = context.target;
        if (target.deletedAt === null) {
            throw ObjectError.of("DELETION_BLOCKED", `cannot purge ${object.name}: not deleted`);
        } else if (Trashable.isPurged(target)) {
            throw ObjectError.of("PURGE_BLOCKED", `cannot purge ${object.name}: already purged`);
        }
    },

    /** Decide whether a purge already destroyed a retained record's content. */
    isPurged(row: Row): boolean {
        return row["purgedAt"] !== undefined && row["purgedAt"] !== null;
    },
};

/** Declare what every restoration shares: its kind, permission, target and route. */
function restorationShape(kind: "restore" | "purge", permission: string) {
    return {
        kind,
        permission,
        mutates: true,
        target: "object",
        procedure: (_name: string, schemas: ObjectSchema): MethodProcedure => ({
            route: { method: "POST", path: `/{id}/${kind}` },
            input: schemas.target.extend(schemas.replay),
            output: kind === "restore" ? schemas.row : Empty,
        }),
    } as const;
}

/** Declare the time a record was deleted. */
function deletionColumns() {
    return {
        /** The time the record was deleted, null otherwise. */
        deletedAt: integer("deleted_at"),
    };
}

/** The fields of a record deleted to a trash. */
export type DeletionFields = typeof DELETION_FIELDS;

/** The fields recording a deletion, none for an object without a trash. */
export type DeletionFieldMap<Deletion> = Deletion extends TrashableDefinition ? DeletionFields : {};

/** The columns of a record deleted to a trash. */
export type DeletionColumns = ReturnType<typeof deletionColumns>;
