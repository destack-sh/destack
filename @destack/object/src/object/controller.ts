import { type Call, RequestId, Scope } from "@destack/sync";
import {
    eq,
    type RecordImage,
    type TableCondition,
    type Row,
    TABLE,
    type Table,
} from "@destack/db";
import type {
    ControllerSet,
    Controller,
    DatabaseConnection,
    Projection,
    JobTrigger,
    KeyFields,
    Reconciliation,
    Watch,
} from "@destack/db/database";
import { AccessContext } from "@destack/access";
import { Failure, FailureReason } from "@destack/error";
import { JsonValue, present, schema } from "@destack/schema";
import { waitAborted } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { PackageName } from "@destack/package";
import { ObjectKey, type ObjectType } from "./object.ts";
import type { MethodName } from "../method/procedure.ts";
import { type ControlledRecord, Condition, Report, type Status, SYNCED } from "./status.ts";
import type { ResultsOf } from "../method/call.ts";
import type { MutateOptions, ObjectStore } from "../server/store.ts";
import { CallSite } from "../method/site.ts";
import { ObjectError } from "../error/error.ts";
import { controlled } from "../trait/controlled.ts";

/** The status fields a controller reports to people, which never wake work. */
const REPORT_FIELDS = new Set(["conditions", "released"]);

/** The fields of a controlled object its controller observes. */
const ObservedFields = schema
    .object({
        /** The scope the object lives in. */
        scope: schema.string(),
        /** The object's identifier. */
        id: schema.string(),
        /** The desired generation. */
        generation: schema.number().int(),
        /** The conditions, by name. */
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
    readonly reads?: readonly Watch[];
    /** The keys worked on at once, one by default. */
    readonly concurrency?: number;
} & ObjectTrigger<Object>;

/** A projection of an object type's controller. */
export interface ObjectProjection extends Projection {
    /** The keys it projects after an update of the package: every one by default. */
    readonly keys?: "all" | "changed";
}

/** The jobs of some object types or of a declaration. */
export interface ObjectControllerSet extends ControllerSet {
    /** The projections. */
    readonly projections: readonly ObjectProjection[];
}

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
          /** The keys it reconciles after an update of the package: every one by default. */
          readonly keys?: ObjectProjection["keys"];
          /** The other table whose column lists every key, the type's own by default. */
          readonly for?: Projection["all"][number];
          /** The controlled objects a pass reports Synced on, its own by default. */
          readonly reports?: ObjectReport<Object>;
      } & Exclude<ObjectWork<Object>, { follow: unknown }>);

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
    /** Record the controller's report on an object at its generation via observe, once. */
    readonly observe: (
        object: ObjectType,
        row: ControlledRecord,
        report: Report,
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

    /** Run one key's pass in its span, with its object type, controller and key. */
    pass<Result>(
        scope: TelemetryScope,
        kind: "reconcile" | "project",
        object: ObjectType,
        controller: string,
        key: string,
        run: () => Promise<Result>,
    ): Promise<Result> {
        const attributes = {
            "destack.object.type": object.name,
            "destack.controller.name": controller,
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

    /** Read what wakes a declared controller. */
    trigger(object: ObjectType, declared: ObjectController): JobTrigger {
        return "when" in declared
            ? ObjectController.matching(object, declared)
            : ObjectController.keyed(object, declared);
    },

    /** Read what wakes a controller with a condition. */
    matching(
        object: ObjectType,
        declared: Extract<ObjectController, { readonly when: unknown }>,
    ): Extract<JobTrigger, { readonly when: unknown }> {
        // list the type again once a scope's fence or suspension changes, which releases its rows
        const { name } = "follow" in declared ? declared : ObjectController.work(object, declared);

        return {
            name: ObjectController.job(object, name),
            table: object.table,
            when: object.table[TABLE].condition(declared.when),
            by: object.table[TABLE].stored(declared.by ?? ["id"]),
            reads: [...ObjectController.reads(object, declared), ObjectController.released()],
        };
    },

    /** Read what wakes a controller without a condition, keyed by one field. */
    keyed(
        object: ObjectType,
        declared: Exclude<ObjectController, { readonly when: unknown }>,
    ): Extract<JobTrigger, { readonly all: unknown }> {
        // key it by its one grouping field, listing every key from the table it is for
        const { name } = ObjectController.work(object, declared);
        const keyed = declared.by?.[0] ?? object.keyed ?? "id";
        const key = object.table[TABLE].composites[keyed]?.keyColumn ?? keyed;
        const all = declared.for ?? { table: object.table, column: key };

        // watch the type's own changed rows by the field, unless a declared watch reads them
        const reads = ObjectController.reads(object, declared);
        const isOwnWatched = reads.some((watch) => watch.table === object.table);
        const own: Watch = {
            table: object.table,
            fields: ObjectController.fields(object.table),
            on: { [all.column]: key },
        };

        return {
            name: ObjectController.job(object, name),
            key,
            reads: [
                ...(isOwnWatched ? [] : [own]),
                ...reads,
                ...(declared.keys === "changed" ? [] : [ObjectController.released()]),
            ],
            all: [all],
        };
    },

    /** Build a type's declared controller over its table, as the store's principal. */
    control(
        store: ObjectStore,
        object: ObjectType,
        declared: Extract<ObjectController, { readonly when: unknown }>,
    ): Controller {
        // shape it by what wakes it
        const work = "follow" in declared ? declared : ObjectController.work(object, declared);
        const scope = TelemetryScope.of(import.meta.destack.package, store.environment.telemetry);
        const shape = {
            ...ObjectController.matching(object, declared),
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

                      // follow the store's rows without a span, as the loop runs follows
                      const context = ObjectController.context(
                          store,
                          object,
                          object.decides(work.name),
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
    ): ObjectProjection {
        // read its key and what wakes it
        const work = ObjectController.work(object, declared);
        const trigger = ObjectController.keyed(object, declared);
        const keyColumn = object.table[TABLE].column(trigger.key);
        const scope = TelemetryScope.of(import.meta.destack.package, store.environment.telemetry);

        return {
            ...trigger,
            result: "rows",
            keys: declared.keys ?? "all",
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
                        object.decides(work.name),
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

    /** Read a controller's declared watches, refusing one of its type's own report. */
    reads(object: ObjectType, declared: ObjectController): readonly Watch[] {
        // refuse a watch of its type's own report
        const reads = declared.reads ?? [];
        const report = reads
            .filter(({ table }) => table === object.table)
            .flatMap(({ fields }) => fields.filter((field) => REPORT_FIELDS.has(field)))[0];
        if (report !== undefined) {
            throw ObjectError.of(
                "WATCH_INVALID",
                `watch of '${object.table[TABLE].name}' is invalid: it reads '${report}', its own report`,
            );
        }

        return reads;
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
                        // take an active, unfenced scope homed here
                        const links = chains.get(scope);
                        if (links === undefined) {
                            return [];
                        }
                        const [link] = links;
                        const isFenced = link.movedTo !== undefined && !isMoving;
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
        condition: string | undefined,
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
                {
                    ...options,
                    component: object.name,
                    site,
                    after: reconciliation.after,
                    signal: reconciliation.signal,
                    reconciliation,
                },
            );
        const observe: ObjectReconciliation["observe"] = async (observed, row, report) => {
            // require a condition of the observed type
            if (condition === undefined || !observed.conditions.includes(condition)) {
                throw new TypeError(
                    `controller of '${object.name}' cannot observe '${observed.name}': decides no condition of it`,
                );
            }

            // skip a report the row has
            if (Report.isRecorded(row, report, condition)) {
                return row;
            }

            // record the generation, the decision and the fields
            const [written] = await mutate([Report.call(observed, row, report, condition)]);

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
            after: reconciliation.after,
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
            object.decides(declared.name),
            rows,
            reconciliation,
        );
        const { mutate } = context;
        const condition = object.decides(declared.name);
        const isObserved = ObjectController.isObserved(store, object) && condition !== undefined;
        const read = (isObserved ? rows : []).map((row) => ({
            ...row,
            ...ObservedFields.parse(row),
        }));
        const observeRead = async (
            judge: (current: ControlledRecord, condition: string) => Report,
        ) => {
            // skip a pass that observes no rows
            if (read.length === 0) {
                return;
            }

            // observe each row at the generation the pass read, leaving out the ones removed since
            const decided = present(condition, `the condition ${declared.name} decides`);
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
                const report = judge(left, decided);

                return Report.isRecorded(left, report, decided)
                    ? []
                    : [Report.call(object, row, report, decided)];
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
                await observeRead((left, decided) =>
                    ObjectController.synced(before.get(left.id), left, decided),
                );
            }
        } catch (error) {
            // hold a pass a suspension refused midway, until the resume selects it again
            const failure = Failure.of(error);
            if (failure.reason === "SCOPE_DENIED") {
                return;
            }

            // record a declared failure no retry may resolve
            if (Failure.isRefusal(error)) {
                await observeRead(() => ObjectController.failed(failure));
            }
            throw error;
        }
    },

    /** Report whether a store records the status of a controlled type it does not replicate. */
    isObserved(store: ObjectStore, object: ObjectType): boolean {
        return object.has(controlled) && !store.database.replicates(object.table);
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
        const condition = reported.object.decides(work.name);
        const isObserved =
            ObjectController.isObserved(store, reported.object) && condition !== undefined;
        const reread = async () =>
            isObserved
                ? await ObjectController.reread(
                      store,
                      reported.object,
                      reported.identifiers(context.rows),
                  )
                : [];
        const record = async (judge: (current: ControlledRecord, condition: string) => Report) => {
            // read the objects again as the pass left them, none the store only replicates
            const rows = await reread();
            if (rows.length === 0) {
                return;
            }

            // observe each one lacking it, in one mutation
            const decided = present(condition, `the condition ${work.name} decides`);
            const calls = rows.flatMap((row) => {
                const report = judge(row, decided);

                return Report.isRecorded(row, report, decided)
                    ? []
                    : [Report.call(reported.object, row, report, decided)];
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
                await record((left, decided) =>
                    ObjectController.synced(before.get(left.id), left, decided),
                );
            }
        } catch (error) {
            // hold a pass a suspension refused midway, until the resume projects it again
            const failure = Failure.of(error);
            if (failure.reason === "SCOPE_DENIED") {
                return;
            }

            // record a lasting failure, then report it
            if (Failure.isRefusal(error)) {
                await record(() => ObjectController.failed(failure));
            }
            throw error;
        }
    },

    /** Describe a successful pass's report: synced, unless its controller decided otherwise. */
    synced(before: Status | undefined, after: Status, condition: string): Report {
        // clear an error an earlier pass left, which this pass did not decide again
        const earlier = before?.conditions[condition];
        const later = after.conditions[condition];
        const isLeft =
            later?.status === "false" &&
            JsonValue.equals(earlier ?? null, later) &&
            FailureReason.safeParse(later.reason).success;

        // keep a decision the controller already recorded at this generation
        const isDecided =
            later !== undefined && later.observedGeneration === after.generation && !isLeft;

        return isDecided ? {} : { decision: { status: "true", reason: SYNCED, message: "" } };
    },

    /** Describe a pass's lasting failure as the condition's false decision, its error's reason. */
    failed(failure: Failure): Report {
        const message = `${failure.domain} ${failure.reason}: ${failure.message}`;

        return { decision: { status: "false", reason: failure.reason, message } };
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
