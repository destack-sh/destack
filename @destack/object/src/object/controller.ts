import { type Call, RequestId, Scope } from "@destack/sync";
import {
    eq,
    type Relation,
    type RecordImage,
    type TableCondition,
    type Row,
    TABLE,
    type Table,
} from "@destack/db";
import type {
    Controller,
    DatabaseConnection,
    Projection,
    KeyFields,
    Reconciliation,
    Watch,
} from "@destack/db/database";
import { AccessContext } from "@destack/access";
import { Failure, FailureReason } from "@destack/error";
import { found, schema } from "@destack/schema";
import { waitAborted } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { PackageName } from "@destack/package";
import { ObjectKey, type ObjectType } from "./object.ts";
import type { MethodName } from "../method/procedure.ts";
import { Condition, type ControlledRecord, Observation, type Status } from "./status.ts";
import type { ResultsOf } from "../method/context.ts";
import type { MutateOptions, ObjectStore } from "../server/store.ts";
import { CallSite } from "../method/site.ts";
import { ObjectError } from "../error/error.ts";

/** The status fields a controller reports to people, which never wake work. */
const REPORT_FIELDS = new Set(["conditions", "observedGeneration", "reason", "message"]);

/** The fields of a controlled object its controller observes. */
const ObservedFields = schema
    .object({
        /** The scope the object lives in. */
        scope: schema.string(),
        /** The object's identifier. */
        id: schema.string(),
        /** The desired generation. */
        generation: schema.number().int(),
        /** The latest generation reconciled to the end. */
        syncedGeneration: schema.number().int(),
        /** The latest generation a reporter judged. */
        observedGeneration: schema.number().int(),
        /** Why the record is not current, null for none. */
        reason: schema.string().nullable(),
        /** The reason's human-readable text. */
        message: schema.string(),
        /** Each reporter's judgment, by the condition it reports. */
        conditions: schema.record(schema.string(), Condition),
    })
    .strip();

/** The scope fields whose change releases a scope's rows: its fence and its suspension. */
const RELEASING_FIELDS = ["movedTo", "suspendedAt"] as const;

/** The fields grouping objects a controller reconciles together, in JSON form. */
export type { KeyFields };

/** What a type's controller does while objects meet its condition: call, converge or follow. */
type ObjectWork<Object extends ObjectType> =
    | {
          /** The type's method called on each object of a key, in one mutation as the store. */
          readonly call: MethodName<Object>;
          /** What the controller does, the called method's name by default. */
          readonly name?: string;
          /** The most objects called in one mutation, every object of the key by default. */
          readonly batch?: number;
      }
    | {
          /** What the controller does to its type's objects, a verb such as `run`. */
          readonly name: string;
          /** Converge one key's objects, or report them waiting for a change. */
          reconcile(reconciliation: ObjectReconciliation<Object>): Promise<void | "waiting">;
      }
    | {
          /** What the controller does to its type's objects, a verb such as `run`. */
          readonly name: string;
          /** Keep one key's work running in the process while its objects meet the condition. */
          follow(following: ObjectFollowing<Object>): Promise<void>;
      };

/** A type's reactive behavior beside its methods: the objects with work, and the work. */
export type ObjectController<Object extends ObjectType = ObjectType> = {
    /** The other rows the work reads, whose changed fields wake the objects they relate to. */
    readonly reads?: readonly ObjectWatch[];
    /** The keys worked on at once, one by default. */
    readonly concurrency?: number;
} & ObjectTrigger<Object>;

/** What selects a controller's keys and what it does: by a condition, or each changed key. */
type ObjectTrigger<Object extends ObjectType> =
    | ({
          /** The condition of the objects with work now, which may compare time fields to `now`. */
          readonly when: TableCondition<Object["table"]>;
          /** The fields grouping objects worked on together, the identifier by default. */
          readonly by?: readonly (keyof RecordImage<Object["table"]> & string)[];
      } & ObjectWork<Object>)
    | ({
          /** The one field keying the objects worked on, the type's key field by default. */
          readonly by?: readonly [keyof RecordImage<Object["table"]> & string];
          /** The other table whose column lists every key, the type's own by default. */
          readonly for?: Projection["all"][number];
          /** The controlled objects a pass reports Synced on, its own by default. */
          readonly reports?: ObjectReport<Object>;
      } & Exclude<ObjectWork<Object>, { follow: unknown }>);

/** Another table whose changed rows wake the keys its relations reach, by name or as a relation. */
export type ObjectWatch = Omit<Watch, "path"> & {
    /** The relations from a changed row to the rows holding the keys, none for the row itself. */
    readonly path?: readonly (string | Relation)[];
};

/** The controlled objects a controller reports Synced on, as Crossplane's managed resource. */
export interface ObjectReport<Object extends ObjectType = ObjectType> {
    /** The controlled type reported on. */
    readonly object: ObjectType;
    /** Read the identifiers of the objects reported on for a key's projected objects. */
    identifiers(rows: readonly RecordImage<Object["table"]>[]): readonly string[];
}

/** One key's reconciliation: its objects, and methods reconciling them as the store. */
export interface ObjectReconciliation<
    Object extends ObjectType = ObjectType,
> extends Reconciliation {
    /** The key worked on: the keying field's value, else the grouping fields as canonical JSON. */
    readonly key: string;
    /** The objects of the key, matching the condition where the controller has one. */
    readonly rows: readonly RecordImage<Object["table"]>[];
    /** The reconcile time, in UTC epoch milliseconds. */
    readonly now: number;
    /** The objects' database. */
    readonly database: DatabaseConnection;
    /** The object store running the controller. */
    readonly store: ObjectStore;
    /** The caller the reconciliation acts as: the store's principal. */
    readonly caller: AccessContext;
    /** Run calls in one transaction as the store under the controller's name, results in order. */
    readonly mutate: <const Calls extends readonly Call[]>(
        calls: Calls,
        options?: Pick<MutateOptions, "transaction" | "scope">,
    ) => Promise<ResultsOf<Calls>>;
    /** Record an object's reason and observed fields at its generation via observe, once. */
    readonly observe: (
        object: ObjectType,
        row: ControlledRecord,
        observation: Observation,
    ) => Promise<unknown>;
}

/** One key's follow: its matching objects, followed while they match, reporting once caught up. */
export interface ObjectFollowing<
    Object extends ObjectType = ObjectType,
> extends ObjectReconciliation<Object> {
    /** Report the follow caught up with its source, once per follow, which settling waits for. */
    readonly synced: () => void;
}

/** Build the controllers object types declare. */
export const ObjectController = {
    /** Read a job's name as signals have theirs: its package's account, its type and its verb. */
    job(object: ObjectType, verb: string): string {
        const { handle } = PackageName.split(object.package.name);

        return `${handle}.${object.name.replaceAll("-", "_")}.${verb}`;
    },

    /** Run one key's pass in its span, with its object type, condition and key. */
    pass<Result>(
        scope: TelemetryScope,
        kind: "reconcile" | "project",
        object: ObjectType,
        condition: string,
        key: string,
        run: () => Promise<Result>,
    ): Promise<Result> {
        const attributes = {
            "destack.object.type": object.name,
            "destack.controller.condition": condition,
            "destack.key": key,
        };

        return scope.span(`destack.object.${kind}`, attributes, run);
    },

    /** Read a declared controller's work, a called method as a reconcile calling it per object. */
    work(
        object: ObjectType,
        declared: Exclude<ObjectWork<ObjectType>, { follow: unknown }>,
    ): Extract<ObjectWork<ObjectType>, { reconcile: unknown }> {
        // take a reconcile as declared
        if (!("call" in declared)) {
            return declared;
        }

        // call the method on each object of the key, a batch per mutation
        const { call } = declared;

        return {
            name: declared.name ?? call,
            reconcile: async ({ rows, mutate }) => {
                const size = declared.batch ?? rows.length;
                for (let start = 0; start < rows.length; start += size) {
                    await mutate(
                        rows
                            .slice(start, start + size)
                            .map((row) => object.call(call, object.target(ObjectKey.parse(row)))),
                    );
                }
            },
        };
    },

    /** Build a type's declared controller over its table, as the store's principal. */
    control(
        store: ObjectStore,
        object: ObjectType,
        declared: Extract<ObjectController, { readonly when: unknown }>,
    ): Controller {
        // list the type again once a scope's fence or suspension changes, which releases its rows
        const key = declared.by ?? ["id"];
        const work = "follow" in declared ? declared : ObjectController.work(object, declared);
        const scope = TelemetryScope.of(import.meta.destack.package, store.environment.telemetry);
        const shape = {
            name: ObjectController.job(object, work.name),
            table: object.table,
            when: object.table[TABLE].condition(declared.when),
            by: object.table[TABLE].stored(key),
            reads: [
                ...(declared.reads ?? []).map((watch) => ObjectController.watch(store, watch)),
                ObjectController.released(),
            ],
            ...(declared.concurrency === undefined ? {} : { concurrency: declared.concurrency }),
        };

        // follow a key's objects while they match, else converge them
        return "follow" in work
            ? {
                  ...shape,
                  follow: async (rows, following) => {
                      // hold no work for the rows of replicated or fenced scopes, which their home follows
                      const originated = await ObjectController.originated(store, object, rows);
                      if (originated.length === 0) {
                          following.synced();
                          await waitAborted(following.signal);

                          return;
                      }

                      // follow the store's own rows, with no span, as the loop runs follows
                      const context = ObjectController.context(
                          store,
                          object,
                          work.name,
                          originated,
                          following,
                      );
                      await work.follow({ ...context, synced: following.synced });
                  },
              }
            : {
                  ...shape,
                  reconcile: async (rows, reconciliation) => {
                      // leave the rows of replicated scopes to their home, which writes them
                      const originated = await ObjectController.originated(store, object, rows);
                      if (originated.length > 0) {
                          await ObjectController.pass(
                              scope,
                              "reconcile",
                              object,
                              work.name,
                              reconciliation.key,
                              () =>
                                  ObjectController.reconcileRows(
                                      store,
                                      object,
                                      work,
                                      originated,
                                      reconciliation,
                                  ),
                          );
                      }
                  },
              };
    },

    /** Build a controller without a condition over its rows and reads, keyed by one field. */
    project(
        store: ObjectStore,
        object: ObjectType,
        declared: Exclude<ObjectController, { readonly when: unknown }>,
    ): Projection {
        // key it by its one grouping field, listing every key from the table it is for
        const work = ObjectController.work(object, declared);
        const keyed = declared.by?.[0] ?? object.keyed ?? "id";
        const field = object.table[TABLE].composites[keyed]?.keyColumn ?? keyed;
        const keyColumn = object.table[TABLE].column(field);
        const all = declared.for ?? { table: object.table, column: field };
        const reads = declared.reads ?? [];
        const scope = TelemetryScope.of(import.meta.destack.package, store.environment.telemetry);

        // watch the type's own changed rows by the field, unless a declared watch reads them
        const isOwnWatched = reads.some((watch) => watch.table === object.table);
        const own: Watch = {
            table: object.table,
            fields: ObjectController.fields(object.table),
            on: { [all.column]: field },
        };

        return {
            name: ObjectController.job(object, work.name),
            key: field,
            reads: [
                ...(isOwnWatched ? [] : [own]),
                ...reads.map((watch) => ObjectController.watch(store, watch)),
                ObjectController.released(),
            ],
            all: [all],
            result: "rows",
            project: async (key, reconciliation) => {
                // project an absent object or one of the store's scopes, left to its home where it is a replica
                const rows = await store.database
                    .select()
                    .from(object.table)
                    .where(eq(keyColumn, key));
                const originated = await ObjectController.originated(store, object, rows);
                if (rows.length === 0 || originated.length > 0) {
                    const context = ObjectController.context(
                        store,
                        object,
                        work.name,
                        originated,
                        reconciliation,
                    );
                    await ObjectController.pass(scope, "project", object, work.name, key, () =>
                        ObjectController.projectKey(store, object, declared, work, context),
                    );
                }
            },
        };
    },

    /** Watch the scopes whose fence or suspension changes, listing the job again. */
    released(): Watch {
        // match a scope fenced or suspended before or after the change, leaving a new free scope
        const where = { OR: RELEASING_FIELDS.map((field) => ({ [field]: { isNotNull: true } })) };

        return { table: Scope.table, fields: [...RELEASING_FIELDS], where, isListing: true };
    },

    /** List a table's fields a watch may read: every logged field but its status report. */
    fields(table: Table): string[] {
        return Object.keys(table[TABLE].logged).filter((field) => !REPORT_FIELDS.has(field));
    },

    /** Resolve a watch's relation names along its path through the store's relations. */
    watch(store: ObjectStore, declared: ObjectWatch): Watch {
        // refuse watching a status report, which tells people and never wakes work
        const report = declared.fields.find((field) => REPORT_FIELDS.has(field));
        if (report !== undefined) {
            throw ObjectError.of(
                "WATCH_INVALID",
                `watch of '${declared.table[TABLE].name}' is invalid: it reads '${report}', a report that never wakes work`,
            );
        }

        // leave a watch without a path as it is
        const { path, ...rest } = declared;
        if (path === undefined) {
            return rest;
        }

        // follow each named relation from the table the path reached
        let table: Table = declared.table;
        const relations = path.map((step) => {
            const relation =
                typeof step === "string" ? store.relations.relations.get(table, step) : step;
            table = relation.table;

            return relation;
        });

        return { ...rest, path: relations };
    },

    /** Select the rows of active scopes the store writes now, fenced ones only for a mover. */
    async originated(
        store: ObjectStore,
        object: ObjectType,
        rows: readonly Row[],
    ): Promise<readonly Row[]> {
        // read each scope's chain once, and decide whether the store owns it
        const snapshot = store.database.snapshot();
        const isMoving = (object.policy.definition.moving ?? []).length > 0;
        const scopes = [...new Set(rows.map((row) => schema.string().parse(row["scope"])))];
        const chains = await Scope.chains(snapshot, scopes);
        const owned = new Set(
            (
                await Promise.all(
                    scopes.map(async (scope) => {
                        // own a scope that is placed here, unfenced, active, and no replica
                        const links = found(chains, scope);
                        const [link] = links;
                        const isFenced =
                            link === undefined || (link.movedTo !== undefined && !isMoving);
                        const isSuspended = links.some((each) => each.isSuspended);
                        const isReplica = await store.isReplica(object, snapshot, scope);

                        return isFenced || isSuspended || isReplica ? [] : [scope];
                    }),
                )
            ).flat(),
        );

        return rows.filter((row) => owned.has(schema.string().parse(row["scope"])));
    },

    /** Read an object row's identifier, which every object table has. */
    readIdentifier(row: Row): string {
        return schema.string().parse(row["id"]);
    },

    /** Build the context a key's reconciliation acts in, as the type's serving principal. */
    context(
        store: ObjectStore,
        object: ObjectType,
        condition: string,
        rows: readonly Row[],
        reconciliation: Reconciliation,
    ): ObjectReconciliation {
        // reconcile as the type's serving principal and implementing package, at one time
        const now = store.clock.now();
        const caller = store.as(object, now);
        const site = CallSite.package(store.implementer(object), (type) => store.implementer(type));
        const mutate: ObjectReconciliation["mutate"] = (calls, options) =>
            store.mutate(
                caller,
                { id: RequestId.create(store.environment), calls: [...calls] },
                { ...options, component: object.name, site },
            );
        const observe: ObjectReconciliation["observe"] = async (observed, row, observation) => {
            // skip an observation the row has
            if (Observation.isRecorded(row, observation, condition)) {
                return row;
            }

            // record the generation, the reason and the fields
            const [written] = await mutate([
                Observation.call(observed, row, observation, condition),
            ]);

            return written;
        };

        return {
            key: reconciliation.key,
            rows: rows.map((row) => object.table[TABLE].record(row)),
            now,
            database: store.database,
            store,
            caller,
            signal: reconciliation.signal,
            changed: () => reconciliation.changed(),
            mutate,
            observe,
        };
    },

    /** Reconcile one key's objects as the type's serving principal. */
    async reconcileRows(
        store: ObjectStore,
        object: ObjectType,
        declared: Extract<ObjectWork<ObjectType>, { readonly reconcile: unknown }>,
        rows: readonly Row[],
        reconciliation: Reconciliation,
    ): Promise<void> {
        // build the context and the observation of the rows the pass read
        const context = ObjectController.context(
            store,
            object,
            declared.name,
            rows,
            reconciliation,
        );
        const { mutate } = context;
        const isObserved = ObjectController.isObserved(store, object);
        const read = (isObserved ? rows : []).map((row) => ({
            ...row,
            ...ObservedFields.parse(row),
        }));
        const observeRead = async (judge: (current: ControlledRecord) => Observation) => {
            // observe each row at the generation the pass read, leaving out the ones removed since
            const reread = await ObjectController.reread(
                store,
                object,
                read.map((row) => row.id),
            );
            const current = new Map(reread.map((row) => [row.id, row]));
            const calls = read.flatMap((row) => {
                // skip a row removed since, and judge the others as the pass left them
                const left = current.get(row.id);
                if (left === undefined) {
                    return [];
                }
                const observation = judge(left);

                return Observation.isRecorded(left, observation, declared.name)
                    ? []
                    : [Observation.call(object, row, observation, declared.name)];
            });
            if (calls.length > 0) {
                await mutate(calls);
            }
        };

        // reconcile, recording a lasting failure on each controlled object until its next change
        try {
            // reconcile, then record each converged object synced at the generation the pass read
            const outcome = await declared.reconcile(context);
            if (outcome !== "waiting") {
                const before = new Map(read.map((row) => [row.id, row]));
                await observeRead((left) =>
                    ObjectController.synced(before.get(left.id), left, declared.name),
                );
            }
        } catch (error) {
            // hold a pass a suspension refused midway, until the resume selects it again
            const failure = Failure.of(error);
            if (failure.reason === "SCOPE_DENIED") {
                return;
            }

            // record a declared failure no retry may resolve
            if (Failure.isDeclared(error) && !Failure.isTransient(failure)) {
                await observeRead(() => ObjectController.failed(failure));
            }
            throw error;
        }
    },

    /** Report whether a store records the status of a controlled type it does not replicate. */
    isObserved(store: ObjectStore, object: ObjectType): boolean {
        return object.isControlled && !store.database.replicates(object.table);
    },

    /** Project one key, recording the objects it reports on synced once projected, or failed. */
    async projectKey(
        store: ObjectStore,
        object: ObjectType,
        declared: Exclude<ObjectController, { readonly when: unknown }>,
        work: Extract<ObjectWork<ObjectType>, { readonly reconcile: unknown }>,
        context: ObjectReconciliation,
    ): Promise<void> {
        // record an observation on each reported object of a controlled type that lacks it
        const reported = declared.reports ?? {
            object,
            identifiers: (rows) => rows.map((row) => ObjectController.readIdentifier(row)),
        };
        const isObserved = ObjectController.isObserved(store, reported.object);
        const reread = async () =>
            isObserved
                ? await ObjectController.reread(
                      store,
                      reported.object,
                      reported.identifiers(context.rows),
                  )
                : [];
        const record = async (judge: (current: ControlledRecord) => Observation) => {
            // read the objects again as the pass left them, none the store only replicates
            const rows = await reread();

            // observe each one lacking it, in one mutation
            const calls = rows.flatMap((row) => {
                const observation = judge(row);

                return Observation.isRecorded(row, observation, work.name)
                    ? []
                    : [Observation.call(reported.object, row, observation, work.name)];
            });
            if (calls.length > 0) {
                await context.mutate(calls);
            }
        };

        // project, recording the objects synced, or failed for a declared failure no retry resolves
        try {
            // read the objects before the pass, to clear an earlier pass's failure it left alone
            const before = new Map((await reread()).map((row) => [row.id, row]));
            const outcome = await work.reconcile(context);
            if (outcome !== "waiting") {
                await record((left) =>
                    ObjectController.synced(before.get(left.id), left, work.name),
                );
            }
        } catch (error) {
            // hold a pass a suspension refused midway, until the resume projects it again
            const failure = Failure.of(error);
            if (failure.reason === "SCOPE_DENIED") {
                return;
            }

            // record a lasting failure, then report it
            if (Failure.isDeclared(error) && !Failure.isTransient(failure)) {
                await record(() => ObjectController.failed(failure));
            }
            throw error;
        }
    },

    /** Describe a successful pass's observation, clearing a failure an earlier pass left. */
    synced(before: Status | undefined, after: Status, condition: string): Observation {
        // clear its own error's reason only, never a judgment its owner recorded during the pass
        const earlier = before?.conditions[condition];
        const judged = after.conditions[condition];
        const isHeld =
            earlier !== undefined &&
            judged !== undefined &&
            earlier.reason === judged.reason &&
            earlier.message === judged.message &&
            FailureReason.safeParse(judged.reason).success;

        return isHeld ? { reason: null, message: "", isSynced: true } : { isSynced: true };
    },

    /** Describe a pass's lasting failure as the record's reason, its error's reason. */
    failed(failure: Failure): Observation {
        return {
            reason: failure.reason,
            message: `${failure.domain} ${failure.reason}: ${failure.message}`,
        };
    },

    /** Read controlled objects again by identifier after a pass, leaving out the removed ones. */
    async reread(
        store: ObjectStore,
        object: ObjectType,
        ids: readonly string[],
    ): Promise<ControlledRecord[]> {
        // skip the read for no objects
        if (ids.length === 0) {
            return [];
        }

        // read the objects by identifier
        const fresh = await store.database
            .snapshot()
            .read(object.table)
            .findMany({ where: { id: { in: ids } } });

        return fresh.map((row) => ({ ...row, ...ObservedFields.parse(row) }));
    },
};
