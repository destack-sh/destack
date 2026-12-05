import { found, type Identifier, schema } from "@destack/schema";
import type { Snapshot, Transaction, RowChange } from "@destack/db/database";
import { type Row, TABLE } from "@destack/db";
import type { Permission, Manager } from "@destack/access";
import { type ObjectReference, Scope } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import type { ObjectType } from "../object/object.ts";
import type { Authorization } from "../server/authorization.ts";
import type { ObjectStore } from "../server/store.ts";
import type { MethodResult, MethodContext } from "./context.ts";
import { Method, type MethodConfiguration, type MethodDeclaration } from "./method.ts";

/** The scope and identifier of a removed object's row. */
const REMOVED = schema.looseObject({ scope: schema.string(), id: schema.string() });

/** Where a call executes: a store's transaction at the home, or predicting the home. */
export type Execution = {
    /** The store executing the call. */
    readonly kind: "store";
    /** The store, which runs further calls and writes the event log. */
    readonly store: ObjectStore;
    /** The transaction of the call's writes, committed or recorded as a prediction. */
    readonly transaction: Transaction;
    /** The snapshot a call reads at a requested position or branch, absent for its transaction. */
    readonly view?: Snapshot;
    /** The identifier the call's record takes. */
    readonly callId: Identifier<"call">;
    /** The call that ran this one inside its transaction, absent for a sent call. */
    readonly parentId?: Identifier<"call">;
} & (
    | {
          /** The home executes the call. */
          readonly isPredicted: false;
          /** The authorization of the call's caller. */
          readonly authorization: Authorization;
      }
    | {
          /** The store predicts its home's execution, whose authorization decides the call. */
          readonly isPredicted: true;
      }
);

/** A store executing a call at the home, with the caller's authorization. */
export type StoreExecution = Extract<Execution, { readonly isPredicted: false }>;

/** Where a call executes: its view and its writes. */
export const Execution = {
    /** Read the store executing a method only its home executes, refusing a prediction. */
    store(execution: Execution, context: Pick<MethodContext, "object" | "name">): StoreExecution {
        if (execution.isPredicted) {
            throw new TypeError(
                `'${context.object.name}.${context.name}' can only execute at its home`,
            );
        }

        return execution;
    },

    /** Read the snapshot an execution's reads see: its transaction's, or the requested view. */
    snapshot(execution: Execution): Snapshot {
        return execution.view ?? execution.transaction.view();
    },

    /** Write rows through the store's transaction, clearing removed access at the home. */
    async write(
        execution: Execution,
        context: Pick<MethodContext, "objects" | "now">,
        ...changes: readonly RowChange[]
    ): Promise<void> {
        // keep each row's references within their shared fields
        const { transaction } = execution;
        const constrained = await Promise.all(
            changes.map(async (change) => {
                const type = context.objects.find((object) => object.table === change.table);

                return type === undefined
                    ? change
                    : type.constrain(
                          change,
                          transaction.view(),
                          execution.isPredicted ? "keep" : "refuse",
                      );
            }),
        );

        // write a prediction as it is, leaving reference checks and removed access to the home
        if (execution.isPredicted) {
            await transaction.write(...constrained);

            return;
        }

        // require the objects the changes refer to anew in the store's space to exist
        const targets = constrained.flatMap(
            (change) =>
                context.objects.find((object) => object.table === change.table)?.targets(change) ??
                [],
        );
        await Execution.requireTargets(
            targets,
            context.objects,
            execution.store.space,
            transaction.view(),
        );
        await transaction.write(...constrained);

        // clear the access of removed scopes and principals
        const { authorization } = execution;
        for (const change of constrained) {
            const type = context.objects.find((object) => object.table === change.table);

            // delete a removed scope's access and a removed principal's standing
            if (type !== undefined && change.before !== null && change.after === null) {
                const { scope, id } = REMOVED.parse(change.before);
                const removed = type.reference(scope, id);
                if (type.policy.definition.scope === true) {
                    await authorization.remove(removed);
                }
                if (type.represents !== undefined) {
                    await authorization.authorizer.cascade(transaction, removed);
                }
            }
        }
    },

    /** Require the objects references point at in a space to exist, as a foreign key does. */
    async requireTargets(
        targets: readonly ObjectReference[],
        objects: readonly ObjectType[],
        space: string | undefined,
        view: Pick<Snapshot, "read">,
    ): Promise<void> {
        // keep the targets in the space, whose scopes chain to it
        const chains = await Scope.chains(
            view,
            targets.map(({ scope }) => scope),
        );
        const inSpace = targets.filter(
            ({ scope }) =>
                scope === space || found(chains, scope).some(({ object }) => object.id === space),
        );

        // refuse a target of a type the store lacks, or a stored target its table lacks
        for (const target of inSpace) {
            const type = objects.find((object) => object.policy.is(target));
            const isMissing =
                type === undefined ||
                (type.storage === "durable" &&
                    (await view.read(type.table).findFirst({ where: { id: target.id } })) ===
                        undefined);
            if (isMissing) {
                throw ObjectError.of(
                    "REFERENCE_NOT_FOUND",
                    `${target.type} '${target.id}' not found`,
                );
            }
        }
    },

    /** Keep the rows the caller holds a permission on, every row in a prediction. */
    async permitted<Recorded extends Row>(
        execution: Execution,
        object: ObjectType,
        permission: Permission,
        records: readonly Recorded[],
    ): Promise<readonly Recorded[]> {
        // keep every record in a prediction
        if (execution.isPredicted) {
            return records;
        }

        // check the records as their rows store them, and keep the permitted ones
        const table = object.table[TABLE];
        const rows = records.map((record) => table.row(record));
        const { rows: kept } = await execution.authorization.filter(object, permission, rows);
        const ids = new Set(kept.map((row) => row["id"]));

        return records.filter((record) => ids.has(record["id"]));
    },

    /** Read the manager the call writes for at the home, none in a prediction. */
    manager(execution: Execution): Manager | null {
        return execution.isPredicted ? null : execution.authorization.manager;
    },

    /** Replace a method's behaviour by object's code, which reads where a call executes. */
    handle<Configuration extends MethodConfiguration>(
        method: MethodDeclaration<Configuration>,
        handler: (
            context: MethodContext<Configuration>,
            execution: Execution,
        ) => Promise<MethodResult<Configuration>>,
    ): MethodDeclaration<Configuration> {
        const { source: _source, ...unsourced } = method;

        return Method.declaration({
            ...unsourced,
            handler: (context: MethodContext, execution: Execution) =>
                handler(Method.requirePrepared(unsourced, context), execution),
        });
    },
};
