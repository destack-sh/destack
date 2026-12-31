import type { Environment } from "@destack/environment";
import { type ObjectPhase, PHASE_REASONS } from "../object/lifecycle.ts";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import { ObjectError, refuseInput } from "../error/error.ts";
import {
    AccessContext,
    Caller,
    type Permission,
    PermissionReference,
    principal,
    Grant,
    type Creation,
    type Decision,
    Manager,
    isPrincipal,
    accessRelationship,
} from "@destack/access";
import type { Authorizer } from "@destack/access/authorizer";
import {
    and,
    Condition,
    DatabaseError,
    type OpenCondition,
    type ColumnValue,
    type TableDefinition,
    eq,
    Key,
    type JsonOf,
    Row,
    type Select,
    TABLE,
    Table,
    type LogPosition,
    type RelationalQueryBuilder,
    type InsertRecord,
    type SelectRecord,
    type RecordImage,
} from "@destack/db";
import type { Reconciliation } from "@destack/db/database";
import type { RowChange, Snapshot, Transaction } from "@destack/db/database";
import type { Audience } from "@destack/sync/dataflow";
import type { EventKeyFields, EventKind } from "@destack/event";
import type { BranchEntry } from "../branch/entry.ts";
import { ViewSource } from "./query.ts";
import type { RelationGraph } from "../query/query.ts";
import type { ObjectCollection, ObjectClient } from "../client/collection.ts";
import {
    type Duration,
    found,
    canonicalize,
    nth,
    zip,
    Identifier,
    present,
    schema,
    type JsonObject,
    JsonValue,
    type Timing,
} from "@destack/schema";
import { trace } from "@destack/telemetry";
import type { Action } from "../declare/action.ts";
import type { ActionArguments } from "../declare/call.ts";
import { type ActionContext, Template } from "../declare/template.ts";
import type { ActionInputs } from "../declare/variable.ts";
import type { Kind, graph, PackageId } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { Catalog } from "@destack/locale";

import * as sync from "@destack/sync";
import type { ObjectOf, ObjectType } from "../object/object.ts";
import type { ManagedTable } from "../trait/record.ts";
import { type ControlledRecord, Report } from "../object/status.ts";
import type { OptionOf, MethodConfiguration } from "./method.ts";
import { type CallEffect, CallSite } from "./site.ts";
import type { MethodKind } from "./kind.ts";
import type { ServerContext } from "../workload/workload.ts";
import type { SettlementContext } from "./settlement.ts";
import type { IsSum, ScopeSelection } from "./builder.ts";
import type { list } from "../query/list.ts";
import type { ParentValue } from "./procedure.ts";
import type { Session } from "./reader.ts";
import type { Shape } from "../replica/shape.ts";
import { EventView } from "../query/event.ts";
import type { Execution } from "./execution.ts";
import type { Authorization } from "../server/authorization.ts";
import { BranchWrite } from "../branch/write.ts";
import { Numbered } from "../trait/numbered.ts";
import { Presentable } from "../trait/presentable.ts";
import { Replay } from "../audit/replay.ts";
import { TextSpan } from "../sequence/index.ts";
import type { Access } from "@destack/access/authorizer";
import { CallError } from "../error/index.ts";
import { Chunk } from "../text/chunk.ts";
import { Method, type MethodConflict } from "./method.ts";
import { Step, StoredStep } from "./step.ts";
import { EventLog } from "../query/event.ts";
import { Transitions } from "../trait/transition.ts";
import { Orderable, orderable } from "../trait/orderable.ts";
import { Property } from "../property/property.ts";
import { template } from "../template/template.ts";
import { ObjectRecord, BatchItem, MATCH, UPDATED_ITEM } from "./record.ts";
import { Controlled, controlled } from "../trait/controlled.ts";
import { customizable } from "../trait/customizable.ts";

/** The values of a draw: the integers a double represents exactly, 2^53. */
const RANDOM_RANGE = 2 ** 53;

/** The spans a creation gives a text field, none for an empty text. */
const STARTING_SPANS = schema.array(TextSpan);

/** The scope and identifier of a removed object's row. */
const REMOVED = schema.looseObject({ scope: schema.string(), id: schema.string() });

/** The bits a draw drops from a 64-bit word leaving 53. */
const RANDOM_SHIFT = 11n;

/** The phases of a live object's children that a copy includes. */
const LIVE_PHASES: readonly ObjectPhase[] = ["live", "suspended", "archived"];

/** The objects a creation's attachments point to, each by its identifier. */
const ATTACHED = schema.array(schema.looseObject({ id: schema.string() }));

/** The phases of a template's children that a copy includes. */
const TEMPLATE_PHASES: readonly ObjectPhase[] = ["template"];

/** The home of a scope that a query asks. */
export interface QueryHome {
    /** The scope. */
    readonly scope: string;
    /** The type of the query. */
    readonly object: ObjectType;
}

/** A change that leaves a row: its creation or its update. */
interface RowUpsert extends RowChange {
    /** The row after the change. */
    readonly after: Row;
}

/** An object that a call creates, before it is stored. */
interface NewObject {
    /** The object's row. */
    readonly row: Row;
    /** The relationships it starts with. */
    readonly relationships: readonly RecordImage<typeof accessRelationship>[];
}

/** One object of a copy: its type, its source, and its own and its parent's identifiers. */
interface Copy {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object it copies. */
    readonly source: Row;
    /** The identifier of the object it copies. */
    readonly sourceId: string;
    /** The copy's identifier, chosen before any copy is created. */
    readonly id: string;
    /** Where the copy goes: by the call, under the parent's copy, or at the source's place. */
    readonly place:
        | { readonly kind: "call" }
        | { readonly kind: "parent"; readonly type: ObjectType; readonly sourceId: string }
        | { readonly kind: "source" };
}

/** A row's identifier and revision, which a write matches. */
export const RowRevision = Object.assign(
    schema.looseObject({
        id: schema.string().min(1),
        revision: schema.number().int().positive(),
    }),
    {
        /** Match a table's row at its identifier and revision. */
        at(table: Table, row: { readonly id: string; readonly revision: number }) {
            const definition = table[TABLE];

            return and(
                eq(definition.column("id"), row.id),
                eq(definition.column("revision"), row.revision),
            );
        },
    },
);

/** A controlled target's generation, stored by its trait beside the record columns. */
const GENERATION = schema.number().int();

/** Who created a record and who last changed it. */
interface Authors {
    /** The subject that created the record, null for the platform. */
    readonly createdBy: Subject | null;
    /** The subject that last changed the record, null for the platform. */
    readonly updatedBy: Subject | null;
}

/** One call of a method, served or predicted, typed by its method's declaration. */
export class MethodCall<
    Configuration extends MethodConfiguration = MethodConfiguration,
    Prepared = PreparedOf<Configuration>,
    Id extends string | undefined = IdOf<Configuration>,
    Target extends SelectRecord<TableOf<Configuration>> | undefined = TargetOf<Configuration>,
> {
    /** The object type. */
    readonly object: ObjectOf<{ table: TableOf<Configuration> }>;
    /** Read where views run: for the call's caller, at the call's time. */
    readonly #context = (): ActionContext => this.#contextOf(this.caller);
    /** The method's name. */
    readonly name: string;
    /** The method. */
    readonly method: Method;
    /** The scope containing the object. */
    readonly scope: string;
    /** The scope and the scopes containing it, nearest first. */
    readonly chain: readonly string[];
    /** The method's input, as its schema reads it. */
    readonly input: InputValueOf<Configuration>;
    /** The target's or created object's identifier, absent for a method on its scope. */
    readonly id: Id;
    /** The target at the start of the call, loaded for targeted methods. */
    readonly target: Target;
    /** The caller: who the call is for, who acts, and what it presented, at the call's time. */
    readonly caller: AccessContext;
    /** Where the call runs: predicted on a client replica, or served by an authorized store. */
    readonly #location: CallLocation;
    /** The relations between the object types served together. */
    readonly relations: RelationGraph;
    /** The object types queried here over rows replicated from their home. */
    readonly replicas: readonly ObjectType[];
    /** The value the prepare phase produced. */
    readonly prepared: Prepared;
    /** The idempotency key of the call's external work. */
    readonly idempotencyKey?: string;
    /** The client instance writing an ephemeral object. */
    readonly writerId?: string;
    /** The request a durable mutation replays under. */
    readonly requestId?: string;
    /** The active controller reconciliation pass, present for controller mutations. */
    readonly reconciliation?: Reconciliation;
    /** Run another method in the call's transaction as its caller. */
    readonly run?: Run;
    /** The calls the method's expansion ran before it in its mutation. */
    readonly expansion?: readonly BranchEntry[];
    /** Whether the call checks its references per write or once its caller wrote them all. */
    readonly constraints?: "immediate" | "deferred";
    /** Whether the call takes an earlier one back, as in an undo. */
    readonly isReverting?: boolean;
    /** Who created and last changed the object a creation writes, its caller when absent. */
    readonly authors?: Authors;
    /** The fields the call was made of, which replicates change. */
    readonly #fields: MethodCallOptions<Configuration, Prepared, Id, Target>;

    /** Store one call's fields. */
    constructor(fields: MethodCallOptions<Configuration, Prepared, Id, Target>) {
        // refuse a mutation by a caller no one tells apart from other callers
        if (fields.method.mutates && !Caller.isIdentified(fields.caller)) {
            throw ObjectError.of(
                "CALLER_UNAUTHENTICATED",
                "authentication required: a mutation needs an authenticated caller",
            );
        }

        // take the required fields
        this.#fields = fields;
        this.object = fields.object;
        this.name = fields.name;
        this.method = fields.method;
        this.scope = fields.scope;
        this.chain = fields.chain;
        this.input = fields.input;
        this.id = fields.id;
        this.target = fields.target;
        this.caller = fields.caller;
        this.prepared = fields.prepared;
        this.relations = fields.relations;
        this.replicas = fields.replicas;
        this.#location = fields.location;

        // take the present optional fields
        if (fields.idempotencyKey !== undefined) {
            this.idempotencyKey = fields.idempotencyKey;
        }
        if (fields.writerId !== undefined) {
            this.writerId = fields.writerId;
        }
        if (fields.requestId !== undefined) {
            this.requestId = fields.requestId;
        }
        if (fields.reconciliation !== undefined) {
            this.reconciliation = fields.reconciliation;
        }
        if (fields.run !== undefined) {
            this.run = fields.run;
        }
        if (fields.expansion !== undefined) {
            this.expansion = fields.expansion;
        }
        if (fields.constraints !== undefined) {
            this.constraints = fields.constraints;
        }
        if (fields.isReverting !== undefined) {
            this.isReverting = fields.isReverting;
        }
        if (fields.authors !== undefined) {
            this.authors = fields.authors;
        }
    }

    /** Read what an action reads where the call runs: for its caller, at its time. */
    get action(): ActionContext {
        return this.#context();
    }

    /** Read where actions and views run as a caller: in the scope, at the caller's time. */
    #contextOf(caller: AccessContext): ActionContext {
        const { packageId, type, scope, id } = caller.subject;

        return {
            subject: { packageId, type, scope, id },
            scope: this.scope,
            installation: this.#installation,
            moment: { now: caller.now, timeZone: this.environment.timeZone },
        };
    }

    /** The installation serving the call's type, if any. */
    get #installation(): string | undefined {
        const location = this.#location;

        // read the store's installation of the type
        if (location.kind === "store" && !location.isPredicted) {
            return location.store.implementation(this.object).server?.installation;
        }
        // read the sandbox's installation
        else if (location.kind === "sandbox") {
            return location.server.installation;
        }
        // predict outside any installation
        else {
            return undefined;
        }
    }

    /** Run calls in this call's transaction as a caller, returning each result in order. */
    async mutate<const Calls extends readonly sync.Call[]>(
        caller: AccessContext,
        calls: Calls,
    ): Promise<ResultsOf<Calls>> {
        // run each call as the code of the package implementing the method
        const site = this.#site();
        const results: unknown[] = [];
        for (const entry of calls) {
            results.push(await this.#run(caller, entry, "write", site));
        }

        // trust a prediction's built-in answers, as its outer calls do
        return MethodCall.results(
            [...this.objects, ...this.replicas],
            calls,
            results,
            this.isPredicted,
        );
    }

    /** Run an action's call on resolved inputs in this call's transaction as a caller. */
    async perform<Inputs extends ActionInputs>(
        caller: AccessContext,
        action: Pick<Action<Inputs>, "name" | "call">,
        { values, initial = {} }: ActionArguments<Inputs>,
    ): Promise<readonly unknown[]> {
        // write the calls from the transaction's rows
        const call = present(action.call, `the call of action '${action.name}'`);
        const calls = await call.calls(
            { values: JsonValue.object(values), initial },
            {
                context: this.#contextOf(caller),
                typeOf: (reference) =>
                    present(
                        this.objects.find((each) => each.isTypeOf(reference)),
                        `the type ${reference.type}`,
                    ),
                read: async (type, references) => {
                    const ids = references.map((reference) => reference.id);
                    const rows = await this.read(type).findMany({ where: { id: { in: ids } } });

                    return rows.map((row) => JsonValue.object(row));
                },
            },
        );

        // run each as the caller, those without a scope in this call's
        return this.mutate(
            caller,
            calls.map(({ scope: target, input }) =>
                call.object.record(call.method, input, target ?? this.scope),
            ),
        );
    }

    /** The environment the call runs in: its store's or its installation's. */
    get environment(): Environment {
        const location = this.#location;

        return location.kind === "sandbox"
            ? location.server.environment
            : location.store.environment;
    }

    /** Derive a prefixed identifier from the call's request, the same in every attempt. */
    async deriveId<const Prefix extends string>(prefix: Prefix): Promise<Identifier<Prefix>> {
        return Identifier.derive(prefix, this.requireRequestId(), await this.takePosition());
    }

    /** Draw a number in [0, 1) from the call's request, stable across attempts in order. */
    async random(): Promise<number> {
        // read 53 bits of the digest of the request and the transaction's next position
        const key = `${this.requireRequestId()}/${await this.takePosition()}`;
        const digest = await this.environment.crypto.digest(
            "SHA-256",
            new TextEncoder().encode(key),
        );
        const bits = new DataView(digest).getBigUint64(0) >> RANDOM_SHIFT;

        return Number(bits) / RANDOM_RANGE;
    }

    /** The authorization of the call's caller at the home, refusing a prediction or a hook. */
    get authorization(): Authorization {
        const location = this.#location;
        if (location.kind !== "store" || location.isPredicted) {
            throw new TypeError(`'${this.object.name}.${this.name}' can only run at its home`);
        }

        return location.authorization;
    }

    /** Take the position of the transaction's next derived identifier, refusing a prediction. */
    takePosition(): Promise<number> {
        // take it from the store's transaction, else through the hook's session
        const location = this.#location;
        if (location.kind === "store") {
            return Promise.resolve(location.transaction.takePosition());
        } else if (location.kind === "sandbox") {
            return location.session.takePosition();
        }

        throw new TypeError(
            `'${this.object.name}.${this.name}' can only derive identifiers in its store`,
        );
    }

    /** Read the request the call runs in, which every server call has. */
    requireRequestId(): string {
        return present(this.requestId, `the request of ${this.object.name}.${this.name}`);
    }

    /** Record a condition's report on an object at its generation as the package, once. */
    async observe(
        object: ObjectType,
        row: ControlledRecord,
        report: Report,
        condition: string,
    ): Promise<unknown> {
        // write directly onto this call's own target when observe is not overridden
        const location = this.#location;
        const observeMethod = this.object.methods["observe"];
        if (
            location.kind === "store" &&
            !location.isPredicted &&
            object.table === this.object.table &&
            this.target !== undefined &&
            this.scope === row.scope &&
            RowRevision.parse(this.target).id === row.id &&
            observeMethod !== undefined &&
            observeMethod.handler === Controlled.observe.handler &&
            observeMethod.authorize === undefined
        ) {
            const written = this.#current();
            const current: ControlledRecord = {
                ...row,
                ...written,
                ...present(Controlled.status(written), "the status written"),
            };
            if (Report.isRecorded(current, report, condition)) {
                return current;
            }
            const changes = Controlled.observeChanges(this, current, {
                ...report,
                observedGeneration: row.generation,
                condition,
            });
            const patched = await this.#patch(this.#stamped(changes));

            return Table.complete(this.object.table, patched);
        }

        // skip a report the row has
        if (Report.isRecorded(row, report, condition)) {
            return row;
        }

        // record the generation, the decision and the fields
        const [written] = await this.mutate(this.self, [
            Report.call(object, row, report, condition),
        ]);

        return written;
    }

    /** Read through a method at another home as this store itself, before the call writes. */
    async queryRemote<Result>(call: sync.Call<Result>, home: QueryHome): Promise<Result> {
        // refuse a call that writes
        const { store, transaction } = this.execution;
        if (!transaction.isReading) {
            throw new TypeError(
                `'${this.object.name}.${this.name}' cannot ask another home while it writes`,
            );
        }

        return await store.query(this.self, call, this.#site(), { home });
    }

    /** Read through a method in this call's transaction as a caller. */
    async query<Result>(caller: AccessContext, call: sync.Call<Result>): Promise<Result> {
        const [result] = MethodCall.results(
            [...this.objects, ...this.replicas],
            [call],
            [await this.#run(caller, call, "read", this.#site())],
        );

        return result;
    }

    /** Read the site of the call's code: the package implementing its type. */
    #site(): CallSite {
        const location = this.#location;

        // read implementers from a serving store
        if (location.kind === "store" && !location.isPredicted) {
            const { store } = location;

            return CallSite.package(store.implementer(this.object), (type) =>
                store.implementer(type),
            );
        }
        // predict as each type's declaring package
        else {
            return CallSite.package(this.object.package.id, (type) => type.package.id);
        }
    }

    /** Run a call a package's sandboxed hook sent in this call's transaction. */
    runIsolated(
        caller: AccessContext,
        entry: sync.Call,
        effect: CallEffect,
        packageId: PackageId,
    ): Promise<unknown> {
        return this.#run(
            caller,
            entry,
            effect,
            CallSite.package(packageId, (type) => type.package.id),
        );
    }

    /** Run one platform call in this call's transaction and scope, refusing it without a runner. */
    async #run(
        caller: AccessContext,
        entry: sync.Call,
        effect: CallEffect,
        site: CallSite,
        manager?: Manager,
    ): Promise<unknown> {
        if (this.run === undefined) {
            throw new TypeError(`'${this.object.name}.${this.name}' cannot run nested calls`);
        }

        return this.run(entry, caller, effect, site, manager);
    }

    /** Read the answers of calls as their methods' results, parsed by their output schemas. */
    static results<const Calls extends readonly sync.Call[]>(
        objects: readonly ObjectType[],
        calls: Calls,
        answers: readonly unknown[],
        isLocal?: boolean,
    ): ResultsOf<Calls>;
    /**
     * Read the answers of calls, each parsed by its method's output schema.
     *
     * NOTE #Architecture: the one stated type of call results, as an oRPC client reads its output.
     */
    static results(
        objects: readonly ObjectType[],
        calls: readonly sync.Call[],
        answers: readonly unknown[],
        isLocal = false,
    ): unknown[] {
        return calls.map((entry, index) => {
            // trust built-in answers formatted locally by this store, parsing custom and remote ones
            const type = present(
                objects.find((each) => each.isTypeOf(entry.type)),
                sync.Call.label(entry),
            );
            if (isLocal && type.method(entry.method).kind !== "custom") {
                return answers[index];
            }

            return type.result(entry.method, answers[index]);
        });
    }

    /** Copy the call with some fields changed, with its types. */
    with(
        changes: Partial<MethodCallOptions<Configuration, Prepared, Id, Target>>,
    ): MethodCall<Configuration, Prepared, Id, Target> {
        return new MethodCall({ ...this.#fields, ...changes });
    }

    /** Read the call as another caller's, authorized anew in the same transaction. */
    async as(this: MethodCall, caller: AccessContext): Promise<MethodCall> {
        // refuse a prediction, which only its home authorizes
        const location = this.execution;
        if (location.isPredicted) {
            throw this.#unauthorized();
        }

        // authorize the caller at the call's time
        const { store, transaction } = location;
        const options = { now: this.now, isNested: true };
        const authorization = await store.authorize(transaction, this.scope, caller, options);

        return this.with({ caller, location: { ...location, authorization } });
    }

    /** Read the context as creating or acting on the object under an identifier. */
    identify(id: string): MethodCall<Configuration, Prepared, string, Target> {
        return new MethodCall({ ...this.#fields, id });
    }

    /** Read the context as acting on one loaded target, as its record. */
    at(
        target: SelectRecord<TableOf<Configuration>>,
    ): MethodCall<Configuration, Prepared, string, SelectRecord<TableOf<Configuration>>> {
        return new MethodCall({ ...this.#fields, id: RowRevision.parse(target).id, target });
    }

    /** The store executing the call at its home or predicting it, refusing a sandbox's call. */
    get execution(): Execution {
        if (this.#location.kind !== "store") {
            throw new TypeError(
                `'${this.object.name}.${this.name}' has no store execution in a sandbox`,
            );
        }

        return this.#location;
    }

    /** Whether the store predicts the call, recording its writes in its outbox for its home. */
    get isPredicted(): boolean {
        return this.#location.kind === "store" && this.#location.isPredicted;
    }

    /** Read the steps of each call of a caller's request in the scope, absent when not found. */
    async steps(request: string): Promise<readonly (readonly StoredStep[])[] | undefined> {
        const execution = this.execution;

        // read the device's record in a prediction, else the home's log
        if (execution.isPredicted) {
            const predicted = execution.requests?.get(request);

            return predicted === undefined ? undefined : [predicted];
        } else {
            const identity = {
                caller: Caller.key(this.caller),
                scope: this.scope,
                requestId: request,
            };

            return execution.store.journal.steps(identity, execution.transaction.database);
        }
    }

    /** The transaction of the call's writes, at the home or in a prediction. */
    get transaction(): Transaction {
        return this.execution.transaction;
    }

    /** The snapshot the call reads: the view it asks for, else its transaction's. */
    /** The signal aborting a streaming call when the caller disconnects or the store drains. */
    get signal(): AbortSignal {
        return this.#location.kind === "store" && this.#location.signal !== undefined
            ? this.#location.signal
            : new AbortController().signal;
    }

    /** The snapshot this call reads from. */
    get snapshot(): Snapshot {
        const location = this.execution;

        return location.view ?? location.transaction.view();
    }

    /** Write rows through the call's transaction, clearing removed access at the home. */
    async write(...changes: readonly RowChange[]): Promise<void> {
        // keep each row's references within their shared fields
        const location = this.execution;
        const { transaction } = location;
        const constrained = await Promise.all(
            changes.map(async (change) => {
                const type = this.objects.find((object) => object.table === change.table);

                return type === undefined
                    ? change
                    : type.constrain(
                          change,
                          transaction.view(),
                          location.isPredicted ? "keep" : "refuse",
                      );
            }),
        );

        // write a prediction, leaving missing references and removed access to the home
        if (location.isPredicted) {
            await this.#requireReferable(constrained);
            await transaction.write(...constrained);

            return;
        }

        // require the objects the changes refer to, unless the caller checks them later
        if (this.constraints !== "deferred") {
            const known = await this.#requireReferable(constrained);
            await this.requireTargets(constrained, known);
        }
        await transaction.write(...constrained);

        // clear the access of removed objects, scopes and principals
        const { authorization } = location;
        for (const change of constrained) {
            const type = this.objects.find((object) => object.table === change.table);

            // delete the requests for a removed object, a scope's access and a principal's standing
            if (type !== undefined && change.before !== null && change.after === null) {
                const { scope, id } = REMOVED.parse(change.before);
                const removed = type.reference(scope, id);
                await authorization.removeRequests(type, removed);
                if (type.policy.definition.scope === true) {
                    await authorization.remove(removed);
                }
                if (type.represents !== undefined) {
                    await authorization.authorizer.cascade(transaction, removed);
                }
            }
        }
    }

    /** Require the objects the changes refer to anew in the store's space to exist. */
    async requireTargets(
        changes: readonly RowChange[],
        known: ReadonlyMap<string, boolean> = new Map(),
    ): Promise<void> {
        // read those no foreign key checks, without the ones already read
        const started = this.#started(changes);
        const targets = started
            .filter(({ field }) => !field.isForeignKey)
            .map(({ target }) => target)
            .filter((target) => !known.has(ObjectReference.key(target)));
        const { store, transaction } = this.execution;
        const missing =
            targets.length === 0
                ? []
                : await MethodCall.#missingTargets(
                      targets,
                      this.objects,
                      store.space,
                      transaction.view(),
                      transaction.changes,
                  );

        // refuse the first one missing
        const absent = new Set(missing.map((target) => ObjectReference.key(target)));
        const target = started
            .map((each) => each.target)
            .find((each) => {
                const key = ObjectReference.key(each);

                return absent.has(key) || known.get(key) === false;
            });
        if (target !== undefined) {
            throw ObjectError.of("REFERENCE_NOT_FOUND", `${target.type} '${target.id}' not found`);
        }
    }

    /** List the objects the call's input refers to by its fields. */
    #referred(): ObjectReference[] {
        const input: JsonObject = this.input;

        return Object.entries(this.object.fields).flatMap(([name, { target, types }]) => {
            // skip other fields, and a reference left out
            const isReference = target !== undefined || types !== undefined;
            const isGiven = isReference && input[name] !== undefined && input[name] !== null;
            const reference = isGiven ? this.referenced(name) : undefined;

            return reference === undefined ? [] : [reference];
        });
    }

    /** List the objects some changes start to refer to. */
    #started(changes: readonly RowChange[]): ReturnType<ObjectType["targets"]> {
        return changes.flatMap(
            (change) =>
                this.objects.find((object) => object.table === change.table)?.targets(change) ?? [],
        );
    }

    /** Refuse new references into the trash, answering by key which other targets exist. */
    async #requireReferable(changes: readonly RowChange[]): Promise<ReadonlyMap<string, boolean>> {
        // read what the call's own objects refer to, without their parent and the caller itself
        const own = changes.filter(({ table }) => table === this.object.table);
        const given = this.#started(own).filter(
            ({ name, field }) => name !== "parent" && field.fill !== "caller",
        );

        // leave out a copy's references, and a call that writes in every phase
        const isCopying = this.constraints === "deferred";
        if (given.length === 0 || isCopying || this.#isInEveryPhase) {
            return new Map();
        }

        // read the phases of the targets of each type with a trash together
        const targets = given.map(({ target }) => target);
        const read = await Promise.all(
            [...Map.groupBy(targets, (target) => ObjectTypeReference.key(target)).values()].map(
                async (each) => {
                    const type = this.objects.find((object) => object.policy.is(nth(each, 0)));
                    const isChecked =
                        type?.storage === "durable" &&
                        type.lifecycle.phases.some(
                            (phase) => !type.allowsReference(this.object, phase),
                        );

                    return isChecked ? await this.#phasesOf(type, each) : [];
                },
            ),
        );
        const phased = read.flat();

        // leave out a missing one that these changes create, and one no foreign key checks
        const isLeft = (target: ObjectReference): boolean =>
            own.some(({ after }) => after?.["id"] === target.id) ||
            given.some((each) => each.target === target && !each.field.isForeignKey);
        const checked = phased.filter(
            ({ target, phase }) => phase !== undefined || !isLeft(target),
        );

        // refuse one in the trash that the caller reads
        const known = new Map(
            checked.map(({ target, phase }) => [ObjectReference.key(target), phase !== undefined]),
        );
        for (const { type, target, phase } of checked) {
            if (phase === undefined || type.allowsReference(this.object, phase)) {
                continue;
            }
            const { reading } = type;
            const isSeen =
                this.isPredicted ||
                (reading !== undefined &&
                    (await this.authorization.check(reading, target)).isAllowed);
            if (isSeen) {
                const detail = PHASE_REASONS[phase];
                throw ObjectError.of(
                    "OBJECT_BLOCKED",
                    `cannot refer to ${type.name} '${target.id}': ${detail}`,
                );
            }

            // leave any other to the check of the missing ones
            known.set(ObjectReference.key(target), false);
        }

        return known;
    }

    /** Read the phases of objects of a type in one read, absent for those its store lacks. */
    async #phasesOf(
        type: ObjectType,
        targets: readonly ObjectReference[],
    ): Promise<
        {
            readonly type: ObjectType;
            readonly target: ObjectReference;
            readonly phase: ObjectPhase | undefined;
        }[]
    > {
        // read the rows not read before together, as the transaction has them
        const ids = [...new Set(targets.map(({ id }) => id))];
        const rows = await this.read<Table>(type.table).findMany({ where: { id: { in: ids } } });
        const phases = new Map(
            rows.map((row): [string, ObjectPhase] => [
                RowRevision.parse(row).id,
                type.lifecycle.phase(row, this.now),
            ]),
        );

        return targets.map((target) => ({ type, target, phase: phases.get(target.id) }));
    }

    /** Clear references to deleted objects, leaving out the changes that require one. */
    async clearTargets(
        type: ObjectType,
        changes: readonly RowUpsert[],
    ): Promise<readonly RowUpsert[]> {
        // list what each row starts to refer to
        const { store, transaction } = this.execution;
        const rows = changes.map((change) => {
            // key the row and each object it refers to
            const { scope, id } = REMOVED.parse(change.after);
            const key = ObjectReference.key(type.reference(scope, id));
            const targets = type
                .targets(change)
                .map((each) => ({ ...each, key: ObjectReference.key(each.target) }));

            return { key, change, targets };
        });

        // find the objects among them that are gone, each once
        const written = new Set(rows.map(({ key }) => key));
        const others = new Map(
            rows
                .flatMap(({ targets }) => targets)
                .filter(({ key }) => !written.has(key))
                .map(({ key, target }) => [key, target]),
        );
        const missing = await MethodCall.#missingTargets(
            [...others.values()],
            this.objects,
            store.space,
            transaction.view(),
            transaction.changes,
        );
        const gone = new Set(missing.map((target) => ObjectReference.key(target)));

        // leave out each row that requires one, and then the rows that require it
        for (let size = -1; size !== gone.size;) {
            size = gone.size;
            for (const { key, targets } of rows) {
                if (targets.some((each) => each.field.required && gone.has(each.key))) {
                    gone.add(key);
                }
            }
        }

        // clear the optional references to them
        const remaining = rows.filter(({ key }) => !gone.has(key));

        return remaining.map(({ change, targets }) => {
            const cleared = targets
                .filter(({ key }) => gone.has(key))
                .map(({ name }) => [name, null] as const);

            return { ...change, after: { ...change.after, ...Object.fromEntries(cleared) } };
        });
    }

    /** List the references to objects that a space lacks. */
    static async #missingTargets(
        targets: readonly ObjectReference[],
        objects: readonly ObjectType[],
        space: string | undefined,
        view: Pick<Snapshot, "read" | "select">,
        changes?: { readonly change: (table: Table, key: Row) => RowChange | undefined },
    ): Promise<readonly ObjectReference[]> {
        // skip chain lookups when every target already sits in the space directly
        const otherScopes = targets.map(({ scope }) => scope).filter((scope) => scope !== space);
        const chains =
            otherScopes.length === 0 ? undefined : await sync.Scope.chains(view, otherScopes);
        const inSpace = targets.filter(
            ({ scope }) =>
                scope === space ||
                chains?.get(scope)?.some(({ object }) => object.id === space) === true,
        );

        // read the stored targets of each type together
        const lists = await Promise.all(
            [...Map.groupBy(inSpace, (target) => ObjectTypeReference.key(target)).values()].map(
                async (each) => {
                    // list every target of a type the store lacks, none of one it does not store
                    const type = objects.find((object) => object.policy.is(nth(each, 0)));
                    if (type === undefined) {
                        return each;
                    } else if (type.storage !== "durable") {
                        return [];
                    }

                    // list the ones the transaction removed, and those neither it nor the table has
                    const { table } = type;
                    const buffered = each.map(({ id }) => changes?.change(table, { id }));
                    const sought = each.filter((_, index) => buffered[index] === undefined);
                    const rows = await view.select(
                        table,
                        ["id"],
                        sought.map(({ id }) => [id]),
                    );
                    const stored = new Set(rows.map((row) => Row.parse(row)["id"]));

                    return each.filter(({ id }, index) => {
                        const change = buffered[index];

                        return change === undefined ? !stored.has(id) : change.after === null;
                    });
                },
            ),
        );
        const missing = new Set(lists.flat());

        return targets.filter((target) => missing.has(target));
    }

    /** Keep the rows the caller holds the method's permission on, every row in a prediction. */
    async #permitted<Recorded extends Row>(
        records: readonly Recorded[],
    ): Promise<readonly Recorded[]> {
        // keep every record in a prediction
        if (this.isPredicted) {
            return records;
        }

        return await MethodCall.#filter(
            this.authorization,
            this.object,
            this.permission(),
            records,
        );
    }

    /** Find a type the call's store serves, replicates or follows, refusing a sandbox's call. */
    type(reference: ObjectTypeReference): ObjectType | undefined {
        const location = this.#location;
        if (location.kind === "sandbox") {
            throw new TypeError(`${this.object.name} finds types only in its store, not in a hook`);
        }

        return location.store.typeOf({ type: reference });
    }

    /** The object types served together. */
    get objects(): readonly ObjectType[] {
        return this.relations.objects;
    }

    /** Read a table's or object types' rows in the call's view. */
    read<Read extends Table>(source: Read): RelationalQueryBuilder<Read>;
    read<const Object extends ObjectType>(object: Object): ObjectCollection<Object, Object>;
    read<const Objects extends Readonly<Record<string, ObjectType>>>(
        objects: Objects,
    ): ObjectClient<Objects>;
    read(
        source: Table | ObjectType | Readonly<Record<string, ObjectType>>,
    ):
        | RelationalQueryBuilder<Table>
        | ObjectCollection<ObjectType, ObjectType>
        | ObjectClient<Readonly<Record<string, ObjectType>>> {
        // read a table through the hook's session, else the store's view or the client's replica
        if (TABLE in source) {
            const location = this.#location;

            return location.kind === "sandbox"
                ? location.session.read(source)
                : this.snapshot.read(source);
        }
        // read several object types with their relations as clients do, by key
        else if (MethodCall.#isKeyed(source)) {
            return ViewSource.collections(
                source,
                this.relations,
                (table) => this.read(table),
                this.#context,
            );
        }
        // read one object type with its relations as clients do
        else {
            return ViewSource.collections(
                { object: source },
                this.relations,
                (table) => this.read(table),
                this.#context,
            ).object;
        }
    }

    /** Decide whether a read names object types by key: a plain record, unlike an object type. */
    static #isKeyed(
        source: ObjectType | Readonly<Record<string, ObjectType>>,
    ): source is Readonly<Record<string, ObjectType>> {
        return Object.getPrototypeOf(source) === Object.prototype;
    }

    /** Read the whole records of a type of the call's package, sensitive columns included. */
    reveal<Read extends Table>(type: {
        readonly table: Read;
        readonly name: string;
        readonly package: { readonly id: string };
    }): RelationalQueryBuilder<Read, SelectRecord<Read>> {
        // refuse another package's type, by the packages declaring them
        if (type.package.id !== this.object.package.id) {
            throw ObjectError.of(
                "REVEAL_DENIED",
                `type ${type.name} is forbidden: '${this.object.package.name}' cannot reveal it, as only the declaring package can`,
            );
        }

        // read through the store's transaction, else through the hook's session
        const location = this.#location;
        if (location.kind === "store") {
            return location.transaction.read(type.table);
        } else if (location.kind === "sandbox") {
            return location.session.reveal(type.table);
        }

        // refuse a prediction, whose replica has no sensitive column
        throw new TypeError(`'${this.object.name}.${this.name}' can only reveal rows in its store`);
    }

    /** Read an event kind's events in the call's store, as `read` reads a type's rows. */
    events<Fields extends EventKeyFields, Data extends JsonValue>(
        kind: EventKind<Fields, Data>,
    ): EventView<Fields, Data> {
        // read through the home store's event log, else through the hook's session
        const location = this.#location;
        if (location.kind === "store" && !location.isPredicted) {
            return new EventView(kind, { store: location.store.events });
        } else if (location.kind === "sandbox") {
            return new EventView(kind, { session: location.session });
        }

        // refuse a prediction, whose replica has no event log
        throw new TypeError(`'${this.object.name}.${this.name}' can only read events in its store`);
    }

    /** The authorizer of the store serving the call, refusing outside a store. */
    get authorizer(): Authorizer {
        // read the home store's authorizer
        const location = this.#location;
        if (location.kind !== "store" || location.isPredicted) {
            throw new TypeError(
                `'${this.object.name}.${this.name}' can only read the authorizer in its store`,
            );
        }

        return location.authorization.authorizer;
    }

    /** Report whether the caller's installation decides approvals for the person it acts for. */
    async isDecider(): Promise<boolean> {
        // ask the home store
        const location = this.#location;
        if (location.kind !== "store" || location.isPredicted) {
            throw new TypeError(
                `'${this.object.name}.${this.name}' can only read who decides in its store`,
            );
        }

        return await location.store.isDecider(this.caller);
    }

    /** The declaration managing the call's writes, null for a call no stack declaration makes. */
    get manager(): Manager | null {
        // read the manager of the store's authorization, none in a prediction
        const location = this.#location;
        if (location.kind !== "store") {
            throw new TypeError(
                `'${this.object.name}.${this.name}' can only read its manager in its store`,
            );
        }

        return location.isPredicted ? null : location.authorization.manager;
    }

    /** Whether the call and those it runs take earlier ones back. */
    get reverts(): boolean {
        return (
            this.isReverting === true ||
            this.method.kind === "undo" ||
            this.method.kind === "revert"
        );
    }

    /** Whether the call adds to objects in every phase, such as one that only code makes. */
    get #isInEveryPhase(): boolean {
        return !Method.isRouted(this.method) || this.reverts || this.manager !== null;
    }

    /** List a page of the subjects of a type with a permission on an object. */
    lookup(
        permission: PermissionReference,
        target: ObjectReference,
        options: {
            readonly type: ObjectTypeReference;
            readonly page: { readonly after?: string; readonly limit: number };
        },
    ): Promise<readonly Subject[]> {
        // list through the home store's authorizer, else through the hook's session
        const location = this.#location;
        if (location.kind === "store" && !location.isPredicted) {
            const { authorizer } = location.authorization;

            return authorizer.subjects(
                this.snapshot,
                permission,
                target,
                options.type,
                this.now,
                options.page,
            );
        } else if (location.kind === "sandbox") {
            return location.session.lookup({
                permission,
                object: target,
                type: options.type,
                page: {
                    ...(options.page.after === undefined ? {} : { after: options.page.after }),
                    limit: options.page.limit,
                },
            });
        }

        throw this.#unauthorized();
    }

    /** List a page of the principals in a subject set, through nested sets (Expand). */
    expand(
        set: Subject,
        page: { readonly after?: string; readonly limit: number },
    ): Promise<readonly Subject[]> {
        // expand through the store's authorizer, else through the hook's session
        const location = this.#location;
        if (location.kind === "store" && !location.isPredicted) {
            const { authorizer } = location.authorization;

            return authorizer.expand(this.snapshot, set, page);
        } else if (location.kind === "sandbox") {
            return location.session.expand({
                set,
                page: {
                    ...(page.after === undefined ? {} : { after: page.after }),
                    limit: page.limit,
                },
            });
        }

        throw this.#unauthorized();
    }

    /** Run calls as their authors over some rows and undo them, returning the rows they change. */
    async rehearse(
        over: readonly BranchWrite[],
        calls: readonly BranchEntry[],
    ): Promise<readonly BranchWrite[]> {
        // rehearse through the hook's session, and refuse a prediction
        const location = this.#location;
        if (location.kind === "sandbox") {
            return location.session.rehearse(over, calls);
        } else if (location.isPredicted) {
            throw new TypeError(
                `'${this.object.name}.${this.name}' can only rehearse calls at its home`,
            );
        }

        // rehearse over the store's transaction, dropping what the rehearsal writes
        const { transaction } = location;
        const tables = new Map(
            this.objects
                .filter((object) => object.storage === "durable")
                .map((object) => [object.table[TABLE].sqlName, object.table]),
        );
        const { changes } = await transaction.rehearse(async () => {
            // write the rows over the main line's
            for (const entry of over) {
                const table = found(tables, entry.table);
                const key = Table.decode(table, entry.key);
                const main = await transaction
                    .read(table)
                    .findFirst({ where: Key.where(table, key) });
                const after = entry.after === null ? null : Table.decode(table, entry.after);
                await transaction.write({ table, before: main ?? null, after });
            }

            // run each call apart as its author's remote call through its actors, skipping a refusal for good
            for (const { author, actors, ...entry } of calls) {
                const chain = { subject: author, actors };
                const caller = await Grant.chain(transaction.view(), chain, this.now);
                await MethodCall.#attempt(transaction, () =>
                    this.#run(AccessContext.of(caller, this.now), entry, "write", CallSite.client),
                );
            }
        });

        return BranchWrite.capture(changes);
    }

    /** Run a rehearsed call in a new savepoint, skipping a refusal the store makes for good. */
    static async #attempt(transaction: Transaction, run: () => Promise<unknown>): Promise<void> {
        try {
            await transaction.savepoint(run);
        } catch (error) {
            if (Replay.failure(error) === undefined) {
                throw error;
            }
        }
    }

    /** Decide whether the caller has a permission on an object, refusing a prediction. */
    check(permission: PermissionReference, target: ObjectReference): Promise<Decision> {
        // decide through the home store's authorization, else through the hook's session
        const location = this.#location;
        if (location.kind === "store" && !location.isPredicted) {
            return location.authorization.check(permission, target);
        } else if (location.kind === "sandbox") {
            return location.session.check(permission, target);
        }

        throw this.#unauthorized();
    }

    /**
     * Filter the records of a type the caller has a permission on, refusing a prediction.
     *
     * Replicas of other scopes are left out, as their own stores decide them.
     */
    async filter<Recorded extends Row>(
        object: ObjectType,
        permission: Permission,
        records: readonly Recorded[],
    ): Promise<readonly Recorded[]> {
        // decide through the home store's authorization, else through the hook's session
        const location = this.#location;
        if (location.kind === "store" && !location.isPredicted) {
            return await MethodCall.#filter(location.authorization, object, permission, records, {
                replicas: "excluded",
            });
        } else if (location.kind === "sandbox") {
            const ids = records.map((record) => schema.string().parse(record["id"]));
            const { table } = object;
            const permitted = new Set(await location.session.filter(table, permission.name, ids));

            return records.filter((_record, index) => permitted.has(nth(ids, index)));
        }

        throw this.#unauthorized();
    }

    /** Filter records by the rows that store them. */
    static async #filter<Recorded extends Row>(
        authorization: Authorization,
        object: ObjectType,
        permission: Permission,
        records: readonly Recorded[],
        options: Omit<Parameters<Authorization["filter"]>[3], "snapshot"> = {},
    ): Promise<readonly Recorded[]> {
        // check the records as their rows store them
        const table = object.table[TABLE];
        const rows = records.map((record) => table.row(record));
        const permitted = await authorization.filter(object, permission, rows, {
            ...options,
            snapshot: authorization.snapshot,
        });
        const ids = new Set(permitted.rows.map((row) => row["id"]));

        return records.filter((record) => ids.has(record["id"]));
    }

    /** Decide whether another subject has a permission on an object now. */
    async permits(
        subject: Subject,
        permission: PermissionReference,
        target: ObjectReference,
    ): Promise<boolean> {
        // decide through the home store's authorizer for the subject alone
        const location = this.#location;
        if (location.kind !== "store" || location.isPredicted) {
            throw new TypeError(
                `'${this.object.name}.${this.name}' decides for another subject only in its store`,
            );
        }
        const { authorizer, snapshot } = location.authorization;

        return await authorizer.permits(snapshot, subject, permission, target, this.now);
    }

    /** Require the caller to have a permission on an object, refusing a prediction. */
    require(permission: PermissionReference, target: ObjectReference): Promise<void> {
        // decide through the home store's authorization, else through the hook's session
        const location = this.#location;
        if (location.kind === "store" && !location.isPredicted) {
            return location.authorization.require(permission, target);
        } else if (location.kind === "sandbox") {
            return location.session.require(permission, target);
        }

        throw this.#unauthorized();
    }

    /** Refuse a decision outside the store, which alone authorizes. */
    #unauthorized(): Error {
        return ObjectError.of(
            "STORE_ONLY_DENIED",
            `authorization of ${this.object.name} is forbidden: can only be authorized in its store`,
        );
    }

    /** Read the permission the method requires of its caller. */
    permission(): Permission {
        return this.object.permission(this.method.permission);
    }

    /** Read the call's object, with its rollups for a get. */
    async load(
        id: string,
        reader: Transaction | Snapshot,
        audience: Audience,
    ): Promise<Row | undefined> {
        // read a plain row without rollups
        const object: ObjectType = this.object;
        if (this.method.kind !== "get" || Object.keys(object.rollups).length === 0) {
            return (await reader.row(object.table, { id })) ?? undefined;
        }

        // read a past position's plain row, whose rollups the get reads as of then
        const view = "view" in reader ? reader.view() : reader;
        if (view.position !== undefined) {
            return (await view.row(object.table, { id })) ?? undefined;
        }

        // read the related rows each rollup shows the caller, of this object alone
        const node = new sync.Node(
            object.name,
            {
                table: object.table,
                relations: this.relations.relations,
                extras: object.rollups,
                scopes: [this.scope],
            },
            [this.scope],
            (table, columns) => audience.guards(table, columns),
        );
        const visibility = await sync.Visibility.of(node, audience, id);
        const namespace = this.relations.namespace(node, visibility, view.database.dialect);

        return (await view.row(object.table, { id }, namespace)) ?? undefined;
    }

    /** Read the rollups that the method's condition compares, undefined for a prediction. */
    async measures(id: string | undefined): Promise<JsonObject | undefined> {
        // skip a device, which may lack the related rows
        if (this.isPredicted) {
            return undefined;
        }

        // skip a condition on stored fields alone
        const object: ObjectType = this.object;
        const names = object.measuresOf(this.method);
        if (names.length === 0 || id === undefined) {
            return {};
        }

        // read them in the call's view, whose conflicts the call meets
        const row: JsonObject = (await this.read(object).findFirst({ where: { id } })) ?? {};

        return Object.fromEntries(names.map((name) => [name, row[name] ?? null]));
    }

    /** Reference the object the call acts on, in the call's scope. */
    reference(this: MethodCall<Configuration, Prepared, string, Target>): ObjectReference {
        return this.object.reference(this.scope, this.id);
    }

    /** Read the parent the call's input refers to. */
    parent(): ObjectReference | undefined {
        return this.object.parent === undefined ? undefined : this.referenced("parent");
    }

    /** Read the object an input refers to, undefined without one. */
    referenced(name: string): ObjectReference | undefined {
        // read the given reference
        const input: JsonObject = this.input;
        const named = input[name];
        if (named === undefined || named === null) {
            return undefined;
        }

        // store it in the call's scope, refusing another, and read it back whole
        const composite = present(this.object.table[TABLE].composites[name], `the ${name}`);
        const row = { scope: this.scope };
        const stored = composite.write(name, JsonValue.of(named), row);

        return ObjectReference.parse(composite.read({ ...stored, ...row }));
    }

    /** Read the parent the call's input refers to, refusing a call without one. */
    requireParent(): ObjectReference {
        const parent = this.parent();
        if (parent === undefined) {
            throw ObjectError.of("PARENT_REQUIRED", `parent of ${this.object.name} is required`);
        }

        return parent;
    }

    /** Read a type of the store, refusing one it does not serve as its store does. */
    requireType(reference: ObjectTypeReference): ObjectType {
        const location = this.#location;
        if (location.kind === "sandbox") {
            throw new TypeError(`${this.object.name} finds types only in its store, not in a hook`);
        }

        return location.store.requireType(reference);
    }

    /** Follow a shape for a time in a prepare, unavailable until its rows are here. */
    async acquire(shape: Shape, ttl: Duration): Promise<void> {
        // acquire through the executing store, refusing a sandbox's hook and a prediction
        const location = this.#location;
        if (location.kind !== "store" || location.isPredicted) {
            throw new TypeError(
                `'${this.object.name}.${this.name}' can only acquire replicas in its store`,
            );
        }

        await location.store.acquire(shape, ttl);
    }

    /** Insert an object of the package's own type as its create method does, with its texts. */
    async insert<Inserted extends Table>(
        type: ObjectType & { readonly table: Inserted },
        values: Readonly<Partial<InsertRecord<Inserted>>>,
        texts: Readonly<Record<string, readonly TextSpan[]>> = {},
    ): Promise<SelectRecord<Inserted>> {
        // refuse another package's type, and a call outside the store
        const location = this.#location;
        if (type.package.id !== this.object.package.id) {
            throw ObjectError.of(
                "INSERT_DENIED",
                `type ${type.name} is forbidden: '${this.object.package.name}' cannot insert it, as only the declaring package can`,
            );
        } else if (location.kind !== "store" || location.isPredicted) {
            throw new TypeError(`'${this.object.name}.${this.name}' can only insert at its home`);
        }

        // create as the type's create method, from the record and its identifier
        const input = JsonValue.object(values);
        const id = input["id"];
        const creation = new MethodCall<
            MethodConfiguration,
            unknown,
            string | undefined,
            undefined
        >({
            ...this.#fields,
            object: type,
            name: "create",
            method: type.method("create"),
            input: { ...input, ...texts },
            id: typeof id === "string" ? id : undefined,
            target: undefined,
        });

        // require the receiving parent and the creation, then write the row and record its access
        await creation.authorizeCreate();
        const { row } = await creation.insertAuthorized((call) => call.createObject());

        return Table.complete(type.table, Row.parse(row));
    }

    /** Update the target's desired state at its revision, advancing a controlled generation. */
    async update<Recorded extends Table>(
        this: MethodCall<{ readonly table: Recorded }, unknown>,
        changes: Readonly<Partial<InsertRecord<Recorded>>>,
    ): Promise<SelectRecord<Recorded>> {
        // update through a sandbox's store, which runs this update there
        const location = this.#location;
        if (location.kind === "sandbox") {
            const { table } = this.object;
            const row = await location.session.update(Table.json(table, Row.parse(changes)));

            return Table.parse(table, row);
        }

        // number a target at the method issuing its number, or anew once moved
        const numbered =
            this.object.numbering === undefined
                ? {}
                : await Numbered.changed(this.object, this.target, changes, this);

        // leave a target the changes match as it is, without a revision
        const definition = this.object.table[TABLE];
        const current = this.#current();
        const given = Object.entries(definition.row({ ...changes, ...numbered }));
        const isSame = given.every(([property, value]) => {
            const column = present(definition.columns[property], `column '${property}'`);

            return column.equals(current[property], value);
        });
        if (isSame) {
            return this.#record(definition.record(current));
        }
        const revised = this.revised({ ...changes, ...numbered });

        // require the grant to allow the written row, in its columns as the grant reads them
        if (location.kind === "store" && !location.isPredicted) {
            const written = Row.parse(definition.row({ ...current, ...revised }));
            await location.authorization.requireWrittenWithinGrant(
                this.permission(),
                this.object,
                written,
            );
        }

        // write the row
        const row = await this.#patch(revised);

        return this.#record(row);
    }

    /** Stamp the target's next revision, time and author without changing its fields. */
    async touch<Recorded extends Table>(
        this: MethodCall<{ readonly table: Recorded }, unknown>,
    ): Promise<SelectRecord<Recorded>> {
        return this.#record(await this.#patch(this.revised({})));
    }

    /** Read a written record as callers see it, complete. */
    #record<Recorded extends Table>(
        this: MethodCall<{ readonly table: Recorded }, unknown>,
        written: Row,
    ): SelectRecord<Recorded> {
        return Table.complete(this.object.table, written);
    }

    /** Stamp changes with the next revision, time and author, advancing a controlled generation. */
    revised(
        this: MethodCall<{ readonly table: Table }, unknown>,
        changes: Readonly<Record<string, unknown>>,
    ): Row {
        // advance the generation of a controlled target
        const target: Row = this.target;
        const generation = this.object.has(controlled)
            ? { generation: GENERATION.parse(target["generation"]) + 1 }
            : {};

        return this.#stamped({ ...changes, ...generation });
    }

    /** Stamp changes with the target's next revision, the call's time and its author. */
    #stamped(changes: Readonly<Record<string, unknown>>): Row {
        // stamp the next revision, and the time and author where the table records them
        const target = RowRevision.parse(this.target);
        const columns = this.object.table[TABLE].columns;

        // stamp the time of each state the changes move
        const moved = this.object.stamps(changes, this.target, this.now);

        return {
            ...changes,
            ...moved,
            revision: target.revision + 1,
            ...(Object.hasOwn(columns, "updatedAt") ? { updatedAt: this.now } : {}),
            ...(Object.hasOwn(columns, "updatedById")
                ? {
                      updatedBy:
                          this.caller.subject === undefined
                              ? null
                              : Subject.object(this.caller.subject),
                  }
                : {}),
        };
    }

    /** Update the target's observed state at the loaded revision and generation. */
    async updateStatus<Recorded extends Table>(
        this: MethodCall<{ readonly table: Recorded }, unknown>,
        changes: Readonly<Partial<InsertRecord<Recorded>>>,
    ): Promise<SelectRecord<Recorded>> {
        return this.#record(await this.#patch(this.#stamped(changes)));
    }

    /** Delete the target at the loaded revision. */
    async remove(this: MethodCall<{ readonly table: Table }, unknown>): Promise<void> {
        // remove through a sandbox's store, which runs this removal there
        const location = this.#location;
        if (location.kind === "sandbox") {
            await location.session.remove();

            return;
        }

        // remove the loaded target through the mutation, whose commit refuses a target changed since
        const table: Table = this.object.table;
        await this.write({ table, before: this.#current(), after: null });
    }

    /** Read the target row as the transaction has it. */
    #current(): Row {
        // read the transaction's latest write first
        const { id } = RowRevision.parse(this.target);
        const table: Table = this.object.table;
        const written = this.transaction.changes.written(table, { id });
        if (written === null) {
            throw ObjectError.of(
                "OBJECT_BLOCKED",
                `cannot change ${this.object.name} '${id}': removed`,
            );
        }

        return written === undefined ? Row.parse(this.target) : table[TABLE].record(written);
    }

    /** Write stamped changes to the target at the loaded revision. */
    async #patch(stamped: Row): Promise<Row> {
        // write the changes over the target as the transaction has it, whose commit refuses a target changed since
        const table: Table = this.object.table;
        const target = RowRevision.parse(this.target);
        const { transaction } = this;
        const current = this.#current();
        await this.write({
            table,
            before: current,
            after: { ...current, ...stamped },
        });

        // read the constrained row directly from the transaction's latest write
        const written = present(
            transaction.changes.written(table, { id: target.id }),
            `the written ${this.object.name} ${target.id}`,
        );

        return table[TABLE].record(written);
    }

    /** The time of the call in UTC epoch milliseconds: its caller's. */
    get now(): number {
        return this.caller.now;
    }

    /** Read a kind of its package from a package's release the scope runs, or a given version. */
    async declarations<Description extends schema.Schema>(
        kind: Kind<Description>,
        packageId: PackageId,
        version?: string,
    ): Promise<graph.Declaration<schema.Output<Description>>[]> {
        // refuse another package's kind, whose owner alone reads its declarations
        if (kind.packageId !== this.object.package.id) {
            throw new TypeError(
                `${this.object.name} reads '${kind.name}' declarations of another package`,
            );
        }
        const release = await this.#release(packageId, version);

        return await kind.read(release);
    }

    /** Read the catalogs of the release of a package the scope runs. */
    async catalogs(packageId: PackageId): Promise<Catalog[]> {
        return Catalog.read(await this.#release(packageId));
    }

    /** Open a package's release the scope runs, or a given version, refusing none. */
    async #release(packageId: PackageId, version?: string): Promise<BuildReader> {
        // open releases in the store alone, which knows what its scopes run
        const location = this.#location;
        const open = location.kind === "store" ? location.store.release : undefined;
        if (location.kind !== "store" || open === undefined) {
            throw new TypeError(
                `'${this.object.name}.${this.name}' can only read releases in a store`,
            );
        }

        // refuse a package the scope runs none of
        const release = await open(location.transaction.view(), this.scope, packageId, version);
        if (release === undefined) {
            throw ObjectError.of(
                "INSTALLATION_NOT_FOUND",
                `release of '${packageId}' in this space not found`,
            );
        }

        return release;
    }

    /** The principal the call's code runs as: the installation serving its type. */
    get self(): AccessContext {
        // act as the installation serving the type in its home store
        const location = this.#location;
        if (location.kind === "store" && !location.isPredicted) {
            return location.store.as(this.object, this.now);
        }
        // act as the sandbox's installation
        else if (location.kind === "sandbox") {
            const { scope, installation } = location.server;
            const subject = principal.installation.reference(scope, installation);

            return AccessContext.of(Caller.of(subject), this.now);
        }

        throw new TypeError(
            `'${this.object.name}.${this.name}' can only act as itself in its store`,
        );
    }

    /** Report whether the call has a target, typing it. */
    isTargeted(): this is MethodCall<
        { readonly table: Table },
        unknown,
        string,
        SelectRecord<Table>
    > {
        return this.target !== undefined;
    }

    /** Report whether stacks can declare the call's records, typing its target. */
    isDeclarable(): this is MethodCall<
        MethodConfiguration & { readonly table: ManagedTable },
        Prepared,
        Id,
        SelectRecord<ManagedTable> | undefined
    > {
        return this.object.isDeclarable();
    }

    /** Act with the delegation the space grants the installation running the call. */
    async delegated(): Promise<AccessContext> {
        // refuse a scope's own package, which acts as the scope already
        const installation = this.self.subject;
        if (installation.type !== principal.installation.name) {
            throw new TypeError(`'${this.object.name}.${this.name}' runs in no installation`);
        }

        // act as the installation's space with the installation acting for it, within the space's live grant
        const delegator = principal.space.reference(sync.Scope.universe.id, installation.scope);
        const reader = { read: <Read extends Table>(table: Read) => this.read(table) };
        const parties = { delegator, delegate: installation };
        const caller = await Grant.act(reader, parties, this.now);

        return AccessContext.of(caller, this.now);
    }

    /** The log position the call's mutation started at, refusing a prediction and a query. */
    get base(): LogPosition {
        return present(this.started, `the start position of ${this.object.name}.${this.name}`);
    }

    /** The log position the call's mutation started at, absent for a prediction and a query. */
    get started(): LogPosition | undefined {
        // read the home transaction's start, else the start the hook's call record has
        const location = this.#location;
        if (location.kind === "store" && !location.isPredicted) {
            return location.transaction.isReading ? undefined : location.transaction.base;
        } else if (location.kind === "sandbox") {
            return location.base;
        }

        return undefined;
    }

    /** Require the receiving parent and the create permission on the input. */
    async authorizeCreate(this: MethodCall): Promise<void> {
        // require the receiving parent and the creation as the input gives it, before any hook runs
        await this.#requireParent();
        await this.#requireCreatable();
    }

    /** Require the parent the input gives to receive the object, none for a type without one. */
    async #requireParent(this: MethodCall): Promise<void> {
        const parent = this.object.parent && this.parent();
        if (parent) {
            await this.requireReceiving(parent);
        }
    }

    /** Require the create permission of a type in the call's scope. */
    async requireCreation(this: MethodCall, object: ObjectType): Promise<void> {
        const creation = new MethodCall<MethodConfiguration, unknown, undefined, undefined>({
            ...this.#fields,
            object,
            name: "create",
            method: object.method("create"),
            input: { scope: this.scope },
            id: undefined,
            target: undefined,
        });
        await creation.#requireCreatable();
    }

    /** Require the add permission on an object's new parent, or on the scope for none. */
    async requireReceiving(this: MethodCall, parent: ObjectReference | undefined): Promise<void> {
        // require the scope to take the object as it takes a new one
        if (parent === undefined) {
            await this.requireCreation(this.object);

            return;
        }

        // require a nested object, and an attachment host type
        const declared = this.object.parent;
        if (declared === undefined) {
            throw new TypeError(`object ${this.object.name} is not nested in any parent`);
        }
        const { authorization } = this;
        const authorizer = authorization.authorizer;
        if (declared.object === "any") {
            // require the parent's type, which an installation may still start
            this.requireType(parent);

            // require a host of the object
            const hosts = authorizer.schema.relation(this.object.policy, "parent").subjects;
            if (
                !hosts.some(
                    (host) => host.packageId === parent.packageId && host.type === parent.type,
                )
            ) {
                throw ObjectError.of(
                    "PARENT_TYPE_INVALID",
                    `parent ${parent.type} is invalid: cannot have '${this.object.plural}'`,
                );
            }

            // require a kind the host takes
            const host = present(
                this.objects.find((object) => object.policy.is(parent)),
                `the type of parent ${parent.type}`,
            );
            const attachment = present(
                host.attachments.find(({ object }) => object.same(this.object)),
                `the attachment of '${this.object.name}' on ${parent.type}`,
            );
            const { kind } = this.input;
            const kinds = host.addable(this.object)?.map(({ value }) => value);
            if (kinds !== undefined && typeof kind === "string" && !kinds.includes(kind)) {
                throw refuseInput(this.input, [
                    {
                        path: ["kind"],
                        message: `one of the kinds ${parent.type} takes, ${kinds.join(", ")}`,
                    },
                ]);
            }

            // require each narrowed field to refer to a type the host takes for the kind
            const given = typeof kind === "string" ? kind : undefined;
            const added = given === undefined ? undefined : attachment.kinds?.[given]?.types;
            for (const name of new Set(Object.keys({ ...attachment.types, ...added }))) {
                const reference = this.referenced(name);
                const types = present(
                    host.narrowed(this.object, name, given),
                    `the types at '${name}'`,
                );
                const isTaken =
                    reference === undefined ||
                    types.some(
                        (type) =>
                            ObjectTypeReference.key(type) === ObjectTypeReference.key(reference),
                    );
                if (!isTaken) {
                    throw ObjectError.of(
                        "REFERENCE_INVALID",
                        `'${name}' ${reference.type} is invalid: ${parent.type} takes '${types.map((type) => type.type).join(", ")}'`,
                    );
                }
            }
        }

        // require adding under the parent by the subject's own rights, hiding a parent it cannot read
        const implied = authorization.subject();
        const add = authorizer.schema.policy(parent).permission(declared.add);
        if (!(await implied.check(add, parent)).isAllowed) {
            const host =
                declared.object === "any"
                    ? this.objects.find((object) => object.policy.is(parent))
                    : declared.object;
            const reading = host?.reading;
            if (reading === undefined || !(await implied.check(reading, parent)).isAllowed) {
                throw CallError.missing(parent.type, parent.id);
            }
            await implied.require(add, parent);
        }

        // require the permitted parent ready for children
        await this.requireParentReady(parent);
    }

    /** Require each item's receiving parent and create permission. */
    async authorizeItems(this: MethodCall): Promise<void> {
        // require each parent, and build what each item creates
        const created = await this.#eachItem(async (item) => {
            await item.#requireParent();

            return await item.#newObject();
        });

        // decide the items at once
        const added = this.#withRelationships(created);
        const { permitted } = await this.authorization.checkRows(
            this.permission(),
            this.scope,
            created.map(({ row }) => row),
            added,
        );

        // refuse the first that is not permitted
        await this.#eachItem(async (item, itemIndex) => {
            if (!permitted.has(itemIndex)) {
                const { row } = nth(created, itemIndex);
                await item.#requirePermitted(row, "new", added, "concealed");
            }
        });
    }

    /** Insert a created object under an unused identifier and require guarded writes. */
    async insertAuthorized(
        this: MethodCall,
        insert: (created: MethodCall<MethodConfiguration, unknown, string>) => Promise<unknown>,
    ): Promise<{ readonly id: string; readonly row: unknown }> {
        // insert, then require the created object writable and each transition it started through
        const { id, created, row } = await this.#insertCreated(insert);
        await this.authorization.requireWritable(created, id);
        await Transitions.requireStarts(created.identify(id));

        return { id, row };
    }

    /** Create one object per item as a separate creation does, returning their identifiers. */
    async createItems(this: MethodCall): Promise<{ ids: string[] }> {
        // append an events type's items to the event log at the home
        const { object } = this;
        if (object.storage === "events" && !this.isPredicted) {
            const rows = await this.#eachItem(async (item) =>
                Table.complete(object.table, await item.build()),
            );
            await EventLog.append(this, rows);

            return { ids: rows.map((row) => schema.string().parse(row["id"])) };
        }

        // create independent items in one write at the home and require each to be writable
        const isSequential = object.ordering !== undefined || object.numbering !== undefined;
        if (!isSequential && !this.isPredicted) {
            const ids = await this.#createTogether();
            await this.#eachItem(async (item, itemIndex) => {
                const id = nth(ids, itemIndex);
                await this.authorization.requireWritable(item, id);
                await Transitions.requireStarts(item.identify(id));
            });

            return { ids };
        }

        // create one item at a time otherwise
        const ids = await this.#eachItem(async (item) => {
            // insert a prediction under the identifier its home takes
            if (this.isPredicted) {
                const id = await item.createdId();
                await item.identify(id).createObject();

                return id;
            }
            // insert under an unused identifier and record its access at the home
            else {
                const { id } = await item.insertAuthorized((created) => created.createObject());

                return id;
            }
        });

        return { ids };
    }

    /** Insert every item's row in one write, reporting the item a duplicate or creation refuses. */
    async #createTogether(this: MethodCall): Promise<string[]> {
        // build each item's row under an unused identifier
        const created = await this.#eachItem(async (item) => {
            const id = await item.createdId();
            const row = Table.complete(this.object.table, await item.with({ id }).build());

            return { item: item.with({ id }), id, row };
        });

        // write the rows and record each creation's access within one savepoint
        const table = this.object.table;
        try {
            await this.transaction.savepoint(async () => {
                await this.write(
                    ...created.map(({ row }) => ({ table, before: null, after: row })),
                );
                for (const [itemIndex, { item, id }] of created.entries()) {
                    await item.#recordCreation(id).catch((error: unknown) => {
                        throw ObjectRecord.itemFailure(this.object, itemIndex, error);
                    });
                    await item.#startTexts(id);
                }
            });
        } catch (error) {
            // report the first item duplicating a stored row or an earlier item, as the caller sees it
            const itemIndex = DatabaseError.is(error, "ROW_EXISTS")
                ? await this.#duplicateIndex(created, error)
                : undefined;
            const failing = itemIndex === undefined ? undefined : created[itemIndex];
            if (itemIndex === undefined || failing === undefined) {
                throw error;
            }
            await failing.item.#requireCreatable();
            throw ObjectRecord.itemFailure(this.object, itemIndex, error);
        }

        return created.map(({ id }) => id);
    }

    /** Find the first created row repeating a stored or an earlier row's duplicate key. */
    async #duplicateIndex(
        this: MethodCall,
        created: readonly { readonly row: Row }[],
        error: unknown,
    ): Promise<number | undefined> {
        // read each row's value of the duplicate key's columns, by field
        const violated = DatabaseError.is(error, "ROW_EXISTS") ? error.data : null;
        const keyFields = present(violated, "the duplicate's unique key").columns;
        const keys = created.map(({ row }) =>
            Object.fromEntries(keyFields.map((field) => [field, row[field]])),
        );

        // pass a key of structured values, which no equality condition reads
        const matched = keys.map((key) => MATCH.safeParse(key));
        if (matched.some((entry) => !entry.success)) {
            return undefined;
        }

        // find the first row repeating a stored or an earlier key
        const conditions = matched.flatMap((entry) =>
            entry.success ? [Condition.equal(entry.data)] : [],
        );
        const stored = await this.transaction
            .read(this.object.table)
            .findMany({ where: { OR: conditions } });
        const taken = new Set(
            stored.map((match) => {
                const row: Row = match;

                return canonicalize(keyFields.map((field) => row[field]));
            }),
        );
        const itemIndex = keys.findIndex((key) => {
            // take a key seen before, and remember this one
            const value = canonicalize(keyFields.map((field) => key[field]));
            const isTaken = taken.has(value);
            taken.add(value);

            return isTaken;
        });

        return itemIndex < 0 ? undefined : itemIndex;
    }

    /** Run a call per item of a bulk creation in order, prefixing a failure with its index. */
    async #eachItem<Result>(
        this: MethodCall,
        run: (item: MethodCall, itemIndex: number) => Promise<Result>,
    ): Promise<Result[]> {
        const results: Result[] = [];
        for (const [itemIndex, { id, ...written }] of BatchItem.array()
            .parse(this.input["items"])
            .entries()) {
            // run the item as a separate creation's call
            const item = this.with({
                input: written,
                ...(id === undefined ? {} : { id: schema.string().parse(id) }),
            });
            try {
                results.push(await run(item, itemIndex));
            } catch (error) {
                throw ObjectRecord.itemFailure(this.object, itemIndex, error);
            }
        }

        return results;
    }

    /** Update every matching object the caller may change in one write, returning the count. */
    async updateMatching(this: MethodCall, written: readonly string[]): Promise<{ count: number }> {
        // stamp the written fields over each match, refusing a managed object
        const table = this.object.table;
        const values = ObjectRecord.writtenValues(table, this.input, written);
        const rows = await this.#matchingRows();
        const changes = rows.map((row) => {
            // refuse a managed object
            const each = this.at(row);
            each.requireUnmanagedFields(written);

            return {
                table,
                before: row,
                after: Row.parse({ ...row, ...each.revised(values) }),
            };
        });

        // write every match at once
        await this.write(...changes);

        return { count: changes.length };
    }

    /** Update each listed object at its revision in one write, all or none. */
    async updateItems(this: MethodCall, written: readonly string[]): Promise<{ count: number }> {
        // read the listed objects in the call's scope, filtering the permitted ones on the server
        const table = this.object.table;
        const items = BatchItem.array().parse(this.input["items"]);
        const named = items.map((item) => UPDATED_ITEM.parse(item));
        const listed: OpenCondition = {
            scope: this.scope,
            id: { in: named.map((item) => item.id) },
        };
        const rows = await this.#permitted(
            await this.transaction.read(table).findMany({ where: listed }),
        );
        const targets = new Map(rows.map((row) => [RowRevision.parse(row).id, row]));

        // stamp each item's written fields at its revision, as an update of one object does
        const changes = zip(items, named).map(([item, { id, revision }]) => {
            // refuse a missing or unpermitted object
            const target = targets.get(id);
            if (target === undefined) {
                throw CallError.missing(this.object.name, id);
            }
            // refuse a stale revision
            else if (RowRevision.parse(target).revision !== revision) {
                throw ObjectError.of(
                    "REVISION_CONFLICT",
                    `cannot update ${this.object.name}: its revision changed`,
                );
            }

            // write the item's fields over its target, refusing a managed object
            const each = this.at(target);
            each.requireUnmanagedFields(written);
            const values = ObjectRecord.writtenValues(table, item, written);

            return {
                table,
                before: target,
                after: Row.parse({ ...target, ...each.revised(values) }),
            };
        });

        // write every item at once
        await this.write(...changes);

        return { count: changes.length };
    }

    /** Delete every matching object the caller may delete, each as its deletion does. */
    async deleteMatching(this: MethodCall): Promise<{ count: number }> {
        // take each match as its target
        const rows = await this.#matchingRows();
        const targets = rows.map((row) => this.at(row));
        for (const target of targets) {
            target.requireUnmanaged();
        }

        // delete or trash the read matches in one write
        const table = this.object.table;
        await this.write(...targets.map((target) => ({ table, ...target.#deletion() })));

        return { count: rows.length };
    }

    /** Read a loaded target's deletion: its trashed row under a trash, else its removal. */
    #deletion(this: MethodCall<{ readonly table: Table }, unknown>): {
        readonly before: Row;
        readonly after: Row | null;
    } {
        // remove an object deleting at once
        const before: Row = this.target;
        if (!this.object.defersDeletion()) {
            return { before, after: null };
        }

        // trash it at the next revision, recording who asked
        const trashed = this.revised(this.#trashed());

        return {
            before,
            after: Row.parse({ ...before, ...trashed }),
        };
    }

    /** Read the columns trashing a call's target: the time, and the subject asking. */
    #trashed(this: MethodCall) {
        return {
            deletedAt: this.now,
            deletedBy: Subject.object(this.caller.subject),
        };
    }

    /** Read the listed objects a bulk call matches, the permitted ones on a server. */
    async #matchingRows(this: MethodCall) {
        // match the values of live objects in the call's scope
        const table = this.object.table;
        const matched = MATCH.parse(this.input["where"]);
        const live = this.object.lifecycle.where(["live", "suspended"]);
        const where = { AND: [Condition.equal({ ...matched, scope: this.scope }), live] };

        // read the matches, filtering the permitted ones at the home
        const rows = await this.#permitted(await this.transaction.read(table).findMany({ where }));

        // refuse matching a predefined row
        rows.forEach((row) => this.object.refusePredefined(RowRevision.parse(row).id));

        return rows;
    }

    /** Insert a created object with its given attachments, else answer the one a key matches. */
    async createObject(
        this: MethodCall<MethodConfiguration, unknown, string>,
        conflict?: MethodConflict,
    ): Promise<Select<Table>> {
        // refuse a parent that takes no child in a prediction, as its home does before
        if (this.isPredicted) {
            await this.requireParentReady(this.parent());
        }

        // write the object, then what its attachments point to
        const row = await this.#createRow(conflict);
        await this.#attachTargets(schema.string().parse(row["id"]));

        return row;
    }

    /** Attach the objects the call gives to a created object, such as its tags. */
    async #attachTargets(this: MethodCall, id: string): Promise<void> {
        for (const { attachment, field } of this.object.attachedReferences) {
            // read the objects given for the attachment, once each
            const { object, input } = attachment;
            const given = ATTACHED.parse(this.input[object.plural] ?? []);
            const unique = new Map(given.map((each) => [each.id, each]));

            // create an attachment to each, under the object
            for (const reference of unique.values()) {
                const attachedId = await this.deriveId(object.identity);
                const values = JsonValue.object({
                    id: attachedId,
                    [input]: this.object.reference(this.scope, id),
                    [field]: reference,
                });
                await this.#createAs(object, values, attachedId);
            }
        }
    }

    /** Insert a created object, else answer the existing one its written row matches on a key. */
    async #createRow(
        this: MethodCall<MethodConfiguration, unknown, string>,
        conflict?: MethodConflict,
    ): Promise<Select<Table>> {
        // answer the object the row matches on the key, changing the fields the conflict updates
        const columns = this.#columns();
        const existing =
            conflict === undefined ? undefined : await this.#existing(conflict.key, columns);
        if (conflict !== undefined && existing !== undefined) {
            return this.#updateConflict(existing, columns, conflict);
        }

        // copy a template the call gives, predicting a plain object
        const given = this.input["template"];
        if (given !== undefined && !this.isPredicted) {
            return await this.#createFrom(ObjectReference.parse(given));
        }

        // write the row in the template of its parent or owner, record a number, then its access
        const written = { ...(await this.build()), ...(await this.#templateOf()) };
        const row = Table.complete(this.object.table, written);
        await this.write({
            table: this.object.table,
            before: null,
            after: row,
        });
        const assigned = this.input["number"];
        if (
            this.object.numbering !== undefined &&
            !this.isPredicted &&
            assigned !== undefined &&
            assigned !== null
        ) {
            await Numbered.raise(this.object, row, this);
        }
        await this.#recordCreation(this.id);
        await this.#startTexts(this.id);

        return row;
    }

    /** Read the template mark of the object's parent or owner, none outside a template. */
    async #templateOf(this: MethodCall): Promise<{ readonly templateId?: string }> {
        // mark only a templated object the call leaves unmarked
        const given = this.input["templateId"];
        if (
            this.object.lifecycle.templated === undefined ||
            (given !== undefined && given !== null)
        ) {
            return {};
        }

        // list the parent and the history owners that may belong to a template
        const declared = this.object.parent;
        const parent = this.parent();
        const containers = [
            ...(parent === undefined || declared === undefined || declared.object === "any"
                ? []
                : [{ type: declared.object, reference: parent }]),
            ...this.relations.owners(this.object).flatMap((relation) => {
                const reference = this.referenced(relation.reference);

                return reference === undefined ? [] : [{ type: relation.owner, reference }];
            }),
        ];

        // take the first templated container's template, in any phase
        const templated = containers.filter(({ type }) => type.lifecycle.templated !== undefined);
        for (const { type, reference } of templated) {
            const [row] = await this.read<Table>(type.table).findMany({
                where: { id: reference.id },
                ...type.lifecycle.everyPhase,
            });
            const templateId = row?.["templateId"];
            if (typeof templateId === "string") {
                return { templateId };
            }
        }

        return {};
    }

    /** Create the object as a live copy of a template's root, the given fields over the copy. */
    async #createFrom(this: MethodCall, reference: ObjectReference): Promise<Select<Table>> {
        // refuse a template outside the call's scope, which copies stay in
        const templateId = reference.id;
        if (reference.scope !== this.scope || !template.isTypeOf(reference)) {
            throw ObjectError.of(
                "TEMPLATE_INVALID",
                `template '${templateId}' is invalid: it must be a template in scope '${this.scope}'`,
            );
        }

        // read the template as the caller reads it, refusing one of another type
        const get = this.with({ object: template, name: "get", method: template.method("get") });
        const saved = await get.authorization.read(get, templateId);
        const root = ObjectReference.parse(saved["root"]);
        if (!this.object.isTypeOf(ObjectTypeReference.parse(saved["of"]))) {
            throw ObjectError.of(
                "TEMPLATE_INVALID",
                `template '${templateId}' is invalid: its root must be a '${this.object.name}'`,
            );
        }

        // read its root as the caller copies it
        const copy = this.with({
            object: this.object,
            name: "copy",
            method: this.object.method("copy"),
        });
        const row = await copy.authorization.read(copy, root.id);

        // take the created values, parent and place the call gives
        const given = Object.fromEntries(
            [...this.object.created, "parent", ...Orderable.inputs].flatMap((name) =>
                name !== "id" && Object.hasOwn(this.input, name) ? [[name, this.input[name]]] : [],
            ),
        );
        const values = Object.fromEntries(
            Object.entries(JsonValue.object(saved["values"])).filter(
                ([name]) => !Object.hasOwn(given, name),
            ),
        );
        const bound = new Template(values).bind({
            values: {},
            rows: new Map(),
            context: this.action,
        });

        return await this.copy(
            this.object,
            row,
            { ...bound, ...given },
            present(this.id, "the identifier of the creation"),
        );
    }

    // NOTE #Architecture: template verbs live here, as object.ts imports template.ts through traits
    /** Save a copy of the target as a new template's root, under a title and values. */
    async saveTemplate(
        this: MethodCall,
        title: string,
        values: Readonly<Record<string, JsonValue>>,
    ): Promise<ObjectReference> {
        // derive the template's identifier
        const templateId = schema
            .identifier("template")
            .parse(await this.deriveId(template.identity));

        // copy the target under a fresh template, detached when its parent is optional
        const target = present(this.target, "the object to save");
        const id = await this.deriveId(this.object.identity);
        const { parent } = this.object;
        const isDetached = parent?.optional === true && parent.object !== "any";
        const marks = { ...this.#titled(title), templateId, isTemplateRoot: true };
        const overrides = isDetached
            ? { ...marks, parent: null, ...(await this.#access(target)) }
            : marks;
        const root = await this.copy(this.object, target, overrides, id);

        // create the template over the copy
        const reference = this.object.reference(this.scope, schema.string().parse(root["id"]));

        return await this.#template(templateId, title, reference, values);
    }

    /** Read the access of a copy that leaves its parent: private inside a private object. */
    async #access(this: MethodCall, source: Row): Promise<JsonObject> {
        // leave a type that does not share through roles, and a scope
        if (this.object.roles === undefined || this.object.fields["access"] === undefined) {
            return {};
        }

        // look for the nearest private object, from the source outward
        const own = Table.json(this.object.table, source);
        if (own["access"] === "private") {
            return { access: "private" };
        }
        for await (const { reference, values } of this.lineage(
            ObjectReference.safeParse(own["parent"]).data,
        )) {
            if (this.type(reference)?.roles !== undefined && values["access"] === "private") {
                return { access: "private" };
            }
        }

        return {};
    }

    /** Read an object, then each object it is in, from the nearest outward. */
    async *lineage(
        first: ObjectReference | undefined,
    ): AsyncGenerator<{ readonly reference: ObjectReference; readonly values: JsonObject }> {
        let reference = first;
        while (reference !== undefined) {
            // end at a type or an object that is not here
            const type = this.type(reference);
            const row: Row | undefined =
                type &&
                (await this.read<Table>(type.table).findFirst({
                    where: { id: reference.id },
                    ...type.lifecycle.everyPhase,
                }));
            if (type === undefined || row === undefined) {
                return;
            }

            // give it, then go on with the object it is in
            const values: JsonObject = Table.json(type.table, row);
            yield { reference, values };
            reference = ObjectReference.safeParse(values["parent"]).data;
        }
    }

    /** Save a copy of the target as a template under a title, repeating on a timing. */
    async repeat(this: MethodCall, title: string, timing: Timing): Promise<ObjectReference> {
        // save the target as a template, then repeat the template
        const saved = await this.saveTemplate(title, {});
        await this.mutate(this.self, [
            template.call("repeat", { ...template.in(this.scope), id: saved.id, timing }),
        ]);

        return saved;
    }

    /** Create a template of the type over a new root, titled as the template. */
    async createTemplate(this: MethodCall, title: string): Promise<ObjectReference> {
        // derive the template's and its root's identifiers
        const templateId = schema
            .identifier("template")
            .parse(await this.deriveId(template.identity));
        const id = await this.deriveId(this.object.identity);

        // create the root as the type's create method, under the type's own refusals
        const input = JsonValue.object({
            id,
            ...this.#titled(title),
            templateId,
            isTemplateRoot: true,
        });
        await this.#createAs(this.object, input, id);

        // create the template over the root
        const reference = this.object.reference(this.scope, id);

        return await this.#template(templateId, title, reference, {});
    }

    /** Title a template's root as the template, where a text field titles the type. */
    #titled(this: MethodCall, title: string): Readonly<Record<string, string>> {
        const field = this.object.presentation.title;
        const isTitled = field !== undefined && Presentable.isText(this.object.fields[field]);

        return isTitled ? { [field]: title } : {};
    }

    /** Create a template over a root, as its package's code allows. */
    async #template(
        this: MethodCall,
        id: Identifier<"template">,
        title: string,
        root: ObjectReference,
        values: Readonly<Record<string, JsonValue>>,
    ): Promise<ObjectReference> {
        await this.mutate(this.self, [
            template.call("create", { ...template.in(this.scope), id, title, root, values }),
        ]);

        return template.reference(this.scope, id);
    }

    /** Copy the target with its children, the given fields over its own. */
    async copyObject(this: MethodCall<{ readonly table: Table }, unknown>): Promise<Select<Table>> {
        // take the given fields over the target's, the routing and replay fields left out
        const fields = Object.fromEntries(
            [...this.object.created, ...Orderable.inputs].flatMap((name) =>
                Object.hasOwn(this.input, name) ? [[name, this.input[name]]] : [],
            ),
        );

        // place the copy right after its source unless the call places it
        const isPlaced = Orderable.inputs.some((name) => Object.hasOwn(fields, name));
        const isOrdered = this.object.has(orderable);
        const target = present(this.target, "the object to copy");
        const input =
            isOrdered && !isPlaced ? { after: RowRevision.parse(target).id, ...fields } : fields;

        return await this.copy(
            this.object,
            target,
            input,
            await this.deriveId(this.object.identity),
        );
    }

    /**
     * Copy an object with its children, pointing the references inside the tree at the copies.
     *
     * A copy another caller creates is refused unless this one may read all of it.
     */
    async copy(
        this: MethodCall,
        type: ObjectType,
        source: Row,
        overrides: JsonObject,
        id: string,
        creator: MethodCall = this,
    ): Promise<Select<Table>> {
        // plan the root under its identifier and the rest of the tree under fresh ones
        const plan = await this.#plan(type, source, { kind: "call" }, id, creator);
        const ids = new Map(
            plan.map((copy) => [
                ObjectReference.key(copy.type.reference(this.scope, copy.sourceId)),
                copy.id,
            ]),
        );
        const mark = Object.hasOwn(overrides, "templateId")
            ? { templateId: overrides["templateId"] ?? null }
            : {};

        // create each copy after its parent, then check every reference the transaction wrote
        const rows = [];
        for (const [index, copy] of plan.entries()) {
            const values = index === 0 ? overrides : mark;
            rows.push(await this.#create(copy, values, ids, creator));
        }
        if (!this.isPredicted) {
            await this.requireTargets(this.execution.transaction.changes.changes);
        }

        return present(rows[0], "the copy of the root");
    }

    /** Plan the copies of an object, its children and its history relations, parents first. */
    async #plan(
        this: MethodCall,
        type: ObjectType,
        source: Row,
        place: Copy["place"],
        id: string,
        creator: MethodCall,
    ): Promise<Copy[]> {
        // plan the object under its identifier
        const sourceId = RowRevision.parse(source).id;
        const plan: Copy[] = [{ type, source, sourceId, id, place }];
        const isTemplate = type.lifecycle.phase(source, this.now) === "template";
        const phases = isTemplate ? TEMPLATE_PHASES : LIVE_PHASES;

        // plan the children whose types copy, under the object's copy
        const under = { kind: "parent", type, sourceId } as const;
        for (const child of this.objects.filter((each) => each.nestsIn(type) && each.isCopyable)) {
            const parent = { parent: child.parentOf(type, sourceId) };
            for (const each of await this.#readable(child, parent, phases, creator)) {
                const childId = await this.deriveId(child.identity);
                plan.push(...(await this.#plan(child, each, under, childId, creator)));
            }
        }

        // plan each copyable related object at its source's place
        const relations = this.relations
            .history(type)
            .filter((each) => each.type.isCopyable && !each.type.nestsIn(type));
        for (const relation of relations) {
            const owner = { [relation.reference]: { id: sourceId } };
            const top =
                relation.type.fields["parent"] === undefined ? {} : { parent: { isNull: true } };
            const rows = await this.#readable(relation.type, { ...owner, ...top }, phases, creator);
            for (const each of rows) {
                const relatedId = await this.deriveId(relation.type.identity);
                const beside = { kind: "source" } as const;
                plan.push(...(await this.#plan(relation.type, each, beside, relatedId, creator)));
            }
        }

        return plan;
    }

    /** Read the matching rows the caller may read, refusing a hidden one to another creator. */
    async #readable(
        this: MethodCall,
        type: ObjectType,
        match: OpenCondition,
        phases: readonly ObjectPhase[],
        creator: MethodCall,
    ): Promise<Row[]> {
        // read the matching rows in the phases
        const where = { AND: [{ scope: this.scope }, match, type.lifecycle.where(phases)] };
        const matched = await this.read<Table>(type.table).findMany({ where });
        if (this.isPredicted || type.reading === undefined) {
            return matched.map((record) => Row.parse(record));
        }

        // keep the rows the caller may read
        const readable = await MethodCall.#filter(this.authorization, type, type.reading, matched);

        // refuse to leave one out of another creator's copy
        if (creator !== this && readable.length < matched.length) {
            throw this.#unreadable();
        }

        return readable.map((record) => Row.parse(record));
    }

    /** Refuse a copy of the target, whose caller may not read all of it. */
    #unreadable(this: MethodCall): Error {
        return ObjectError.of(
            "WRITE_DENIED",
            `copy of ${this.object.name} '${this.scope}/${String(this.id)}' is forbidden: the caller cannot read all of it`,
        );
    }

    /** Create one copy of a plan, its references pointing into the tree. */
    async #create(
        this: MethodCall,
        copy: Copy,
        overrides: JsonObject,
        ids: ReadonlyMap<string, string>,
        creator: MethodCall,
    ): Promise<Select<Table>> {
        // redact guarded and sensitive fields before copying values and texts
        const { type, sourceId, id, place } = copy;
        const table = type.table[TABLE];
        const source = table.row(copy.source);
        const redacted = this.isPredicted
            ? undefined
            : await this.authorization.redact(type, [source]);
        const visible = redacted?.rows[0] ?? source;
        const hidden = redacted?.hidden[0] ?? [];
        if (creator !== this && hidden.length > 0) {
            throw this.#unreadable();
        }

        // read the values a creation takes
        const json = table.encodeRecord(visible);
        const fields = type.created.flatMap((name): [string, JsonValue][] => {
            // leave out ids, a root's place, texts, states, numbers and guarded defaults
            const field = type.fields[name];
            const value = json[name];
            const isOmitted =
                field === undefined ||
                value === undefined ||
                name === "id" ||
                (place.kind === "call" && Orderable.inputs.includes(name)) ||
                field.type === "text" ||
                field.type === "state" ||
                (type.numbering !== undefined && Numbered.assigned.includes(name)) ||
                (field.access?.write !== undefined && field.isInitial(value));

            return isOmitted ? [] : [[name, value]];
        });
        const texts =
            type.text.length === 0
                ? {}
                : await Chunk.texts(this.snapshot, type, this.scope, sourceId, hidden);

        // point references, embeds and parents into the copied tree
        const content = { ...Object.fromEntries(fields), ...texts };
        const values = JsonValue.object(MethodCall.#remap(JsonValue.object(content), ids));
        const nesting =
            place.kind === "parent"
                ? { parent: type.parentOf(place.type, this.#copyOf(place, ids)) }
                : json["parent"] === undefined
                  ? {}
                  : { parent: json["parent"] };
        const caller = creator.#callerFields(type, json);
        const input = JsonValue.object({ id, ...values, ...caller, ...nesting, ...overrides });

        // leave the author to another creator's copy, with this caller as its editor
        const { createdBy } = Table.record(type.table, source);
        const author = Subject.safeParse(createdBy).data ?? null;
        const editor = this.caller.subject;
        const authors = {
            createdBy: author,
            updatedBy: editor === undefined ? null : Subject.object(editor),
        };

        return creator === this
            ? await this.#createAs(type, input, id)
            : await creator.with({ authors }).#createAs(type, input, id);
    }

    /** Read the fields naming who made a copied object, kept in a copy no person makes. */
    #callerFields(this: MethodCall, type: ObjectType, source: JsonObject): JsonObject {
        // leave a person's copy to the person
        const { subject } = this.caller;
        const isPlatform =
            subject !== undefined &&
            (principal.installation.is(subject) || principal.space.is(subject));
        if (this.isPredicted || !isPlatform) {
            return {};
        }

        return Object.fromEntries(
            Object.entries(type.fields).flatMap(([name, { fill }]) =>
                fill === "caller" ? [[name, source[name] ?? null]] : [],
            ),
        );
    }

    /** Create an object as its type's create method, under the type's own refusals. */
    async #createAs(
        this: MethodCall,
        type: ObjectType,
        input: JsonObject,
        id: string,
    ): Promise<Select<Table>> {
        const creation = new MethodCall<MethodConfiguration, unknown, string, undefined>({
            ...this.#fields,
            object: type,
            name: "create",
            method: type.method("create"),
            input,
            id,
            target: undefined,
            constraints: "deferred",
        });
        // predict it under its identifier, whose home authorizes it
        if (this.isPredicted) {
            return Row.parse(await Method.handle(creation.method, creation));
        }
        // authorize it, then insert it
        else {
            await creation.authorizeCreate();
            const { row } = await creation.insertAuthorized((call) =>
                Method.handle(creation.method, call),
            );

            return Row.parse(row);
        }
    }

    /** Read the identifier of an object's copy. */
    #copyOf(
        copy: { readonly type: ObjectType; readonly sourceId: string },
        ids: ReadonlyMap<string, string>,
    ): string {
        const key = ObjectReference.key(copy.type.reference(this.scope, copy.sourceId));

        return present(ids.get(key), "the copy");
    }

    /** Point each reference in a value at the object's copy, by reference key. */
    static #remap(value: JsonValue, ids: ReadonlyMap<string, string>): JsonValue {
        // remap each entry of a list, and pass a scalar
        if (Array.isArray(value)) {
            return value.map((each: JsonValue) => MethodCall.#remap(each, ids));
        } else if (typeof value !== "object" || value === null) {
            return value;
        }

        // point a reference at the object's copy
        const reference = ObjectReference.safeParse(value);
        const target = reference.success ? ids.get(ObjectReference.key(reference.data)) : undefined;
        if (target !== undefined) {
            return { ...JsonValue.object(value), id: target };
        }

        // remap each field of any other object
        const entries = Object.entries(value).flatMap(([name, each]): [string, JsonValue][] =>
            each === undefined ? [] : [[name, MethodCall.#remap(each, ids)]],
        );

        return Object.fromEntries(entries);
    }

    /** Write the first text a creation's input gives each of its object's text fields. */
    async #startTexts(this: MethodCall, id: string): Promise<void> {
        for (const field of this.object.text) {
            const spans = STARTING_SPANS.parse(this.input[field] ?? []);
            await Chunk.start(this, id, field, spans);
        }
    }

    /** Change the fields a conflict updates on an existing object, as the upsert permits. */
    async #updateConflict(
        this: MethodCall<MethodConfiguration, unknown, string>,
        existing: Row,
        written: Row,
        conflict: MethodConflict,
    ): Promise<Select<Table>> {
        // take the listed fields the written row changes in any of their columns
        const definition = this.object.table[TABLE];
        const encodedWritten = definition.encode(Table.values(this.object.table, written));
        const encodedExisting = definition.encode(existing);
        const columns = (name: string) => {
            const composite = definition.composites[name];

            return composite === undefined ? [name] : composite.columns;
        };
        const updated = (conflict.update ?? []).filter((name) =>
            columns(name).some(
                (column) =>
                    !Step.same(encodedWritten[column] ?? null, encodedExisting[column] ?? null),
            ),
        );
        if (updated.length === 0) {
            return Table.complete(this.object.table, existing);
        }

        // require the upsert's own permission on the loaded object at its home, then change the fields
        if (!this.isPredicted) {
            const checked = this.object.table[TABLE].row(existing);
            await this.#requirePermitted(checked, "stored", this.authorization.snapshot, "open");
        }
        const changes = Object.fromEntries(updated.map((name) => [name, written[name]]));

        return await this.at(existing).update(changes);
    }

    /** Record a created object's access: a new scope's chain and its first relationships. */
    async #recordCreation(this: MethodCall, id: string): Promise<void> {
        const creating = this.#readCreation();
        const isScope = this.object.policy.definition.scope === true;
        if (!this.isPredicted && (isScope || creating !== undefined)) {
            const object = this.object.reference(this.scope, id);
            await this.authorization.create(object, (await creating?.(this, object)) ?? {});
        }
    }

    /** Build the row a creation writes, requiring the caller's grant to allow it at the home. */
    async build(this: MethodCall): Promise<Row> {
        // place an ordered object where the caller says, else last
        const { object } = this;
        const columns = this.#columns();
        const position =
            object.ordering === undefined
                ? undefined
                : await Orderable.at(object, columns, this.input, this);

        // number a numbered object, unless its creator assigned the number or a later method issues it
        const numbered =
            object.numbering === undefined ? {} : await Numbered.created(object, columns, this);

        // give a customizable object the defaults of the properties covering it
        const properties = object.has(customizable)
            ? await Property.created(object, Table.parse(object.table, this.input), this)
            : {};

        // assemble the row
        const row = {
            ...columns,
            ...properties,
            ...(position === undefined ? {} : { position }),
            ...numbered,
        };

        return row;
    }

    /** Build the columns a creation gives without reads: input, callers, scope, times, manager. */
    #columns(this: MethodCall): Row {
        // fill caller fields a copy leaves open with a calling principal of the declared kinds
        const { object } = this;
        const caller = this.caller.subject;
        const isServerOnly = !Method.isRouted(this.method);
        const callers: Record<string, string | null> = {};
        for (const [name, declared] of Object.entries(object.fields)) {
            const kinds = declared.principals;
            const isGiven = isServerOnly || Object.hasOwn(this.input, name);
            if (declared.fill !== "caller" || isGiven || declared.reference === "none") {
                continue;
            } else if (
                caller === undefined ||
                !(kinds === undefined ? isPrincipal(caller) : kinds.some((kind) => kind.is(caller)))
            ) {
                const named = kinds?.map((kind) => kind.name).join(" or ") ?? "principal";
                throw ObjectError.of(
                    "CREATOR_KIND_DENIED",
                    `${object.name} is forbidden: '${named}' creators only`,
                );
            }
            Object.assign(callers, { [name]: Subject.object(caller) });
        }

        // require the writer
        if (object.storage === "ephemeral" && this.writerId === undefined) {
            throw ObjectError.of(
                "WRITER_REQUIRED",
                `writer is required: only a writer can create ephemeral ${object.name} objects`,
            );
        }

        // read the columns in the states the object starts in, and what the table records
        const input = JsonValue.object(this.input);
        const started = { ...input, ...object.starts(input, this.action) };
        const decoded = Table.parse(object.table, started);
        const columns = object.table[TABLE].columns;
        const isCreatedTimed = Object.hasOwn(columns, "createdAt");
        const isUpdatedTimed = Object.hasOwn(columns, "updatedAt");
        const isAuthored = Object.hasOwn(columns, "createdById");
        const manager = this.manager;
        const managed = manager === null || !object.isDeclarable() ? {} : Manager.values(manager);

        // stamp the time each state field starts in its state, and each field filled with the call's time
        const states = object.stamps(decoded, undefined, this.now);
        const times = Object.fromEntries(
            Object.entries(object.fields).flatMap(([name, declared]) =>
                declared.fill === "now" ? [[name, this.now]] : [],
            ),
        );

        return {
            ...decoded,
            ...(this.id === undefined ? {} : { id: this.id }),
            scope: this.scope,
            ...states,
            ...times,
            ...(object.storage === "ephemeral" ? { writerId: this.writerId } : {}),
            ...callers,
            ...(isCreatedTimed ? { createdAt: this.now } : {}),
            ...(isUpdatedTimed ? { updatedAt: this.now } : {}),
            ...(isAuthored
                ? (this.authors ?? {
                      createdBy: Subject.object(caller),
                      updatedBy: Subject.object(caller),
                  })
                : {}),
            ...managed,
        };
    }

    /** Require the property values an update patches to fit their properties. */
    async requireProperties(this: MethodCall): Promise<void> {
        await Property.updated(this.object, this.input["properties"], this);
    }

    /** Read the object that already exists under a creation's unique key. */
    async #existing(
        this: MethodCall,
        key: string | undefined,
        values: Row,
    ): Promise<Row | undefined> {
        // find nothing without a key
        if (key === undefined) {
            return undefined;
        }

        // read the key's columns: the identifier, or a unique key's
        const { on: columns, where: covered } = this.object.uniqueKey(key);

        // match the values on those columns with their defaults, the caller's identifier among them
        const definition = this.object.table[TABLE];
        const stored = definition.defaults(Table.values(this.object.table, values));
        const keyed = this.id === undefined ? stored : { ...stored, id: this.id };
        if (columns.includes("id") && this.id === undefined) {
            throw new TypeError(
                `answering a ${this.object.name} on an id conflict needs the caller's id`,
            );
        }
        const matched = MATCH.parse(
            Object.fromEntries(columns.map((column) => [column, keyed[column]])),
        );
        const equal = {
            AND: Object.entries(matched).map(([column, value]) =>
                definition.compare(column, value === null ? { isNull: true } : value),
            ),
        };

        // match only the rows a partial unique index covers
        const where = covered === undefined ? equal : { AND: [equal, covered] };
        const [row] = await this.read(this.object.table).findMany({ where, limit: 1 });
        if (row === undefined) {
            return undefined;
        }

        // answer it to a caller who could create it as written, which a prediction's replica shows already
        if (!this.isPredicted) {
            const checked = this.object.table[TABLE].row(row);
            await this.#requirePermitted(
                checked,
                "stored",
                this.authorization.snapshot,
                "concealed",
            );
        }

        return row;
    }

    /** Insert a created object under an unused identifier within a savepoint. */
    async #insertCreated(
        this: MethodCall,
        insert: (created: MethodCall<MethodConfiguration, unknown, string>) => Promise<unknown>,
    ): Promise<{
        readonly id: string;
        readonly created: MethodCall<MethodConfiguration, unknown, string>;
        readonly row: unknown;
    }> {
        // insert within a savepoint
        try {
            return await this.transaction.savepoint(async () => {
                // insert under an unused identifier
                const id = await this.createdId();
                const created = this.identify(id);

                return { id, created, row: await insert(created) };
            });
        } catch (error) {
            // report conflicts only to authorized callers
            const isConflict =
                CallError.of(error)?.code === "CONFLICT" ||
                DatabaseError.is(error, "ROW_EXISTS") ||
                DatabaseError.is(error, "REFERENCE_BLOCKED") ||
                ObjectError.is(error, "REFERENCE_NOT_FOUND");
            if (isConflict) {
                await this.#requireCreatable();
            }
            throw error;
        }
    }

    /** Require the create permission on the object as its input gives it. */
    async #requireCreatable(this: MethodCall): Promise<void> {
        // check it on the object with its first relationships
        const created = await this.#newObject();
        const added = this.#withRelationships([created]);
        await this.#requirePermitted(created.row, "new", added, "concealed");
    }

    /** Show the call's snapshot with the first relationships of some new objects. */
    #withRelationships(created: readonly NewObject[]): Snapshot {
        const relationships = created.flatMap((each) => each.relationships);
        const rows = relationships.map((each) => Table.values(accessRelationship, each));

        return this.authorization.snapshot.with(new Map([[accessRelationship, rows]]));
    }

    /** Build the row and first relationships of the object that the input creates. */
    async #newObject(this: MethodCall): Promise<NewObject> {
        // build the row under an identifier, with column defaults, as its place decides on it
        const id = this.id ?? this.object.generateId(this.environment);
        const definition = this.object.table[TABLE];
        const values = this.object.inherit(this.with({ id }).#columns());
        const row = definition.defaults(Table.values(this.object.table, values));

        // read the relationships the creation starts with
        const created = this.object.reference(this.scope, id);
        const initial = (await this.#readCreation()?.(this.with({ id }), created)) ?? {};
        const { authorizer, environment } = this.authorization;
        const relationships = authorizer.initialRelationships(
            created,
            initial,
            this.now,
            environment,
        );

        return { row, relationships };
    }

    /** Require a scoped method's permission in the call's scope, as on a new object there. */
    async authorizeScoped(this: MethodCall, selected: ScopeSelection | undefined): Promise<void> {
        // read the listed fields of the input, all of them without a list
        const definition = this.object.table[TABLE];
        const given: JsonObject = this.input;
        const input =
            typeof selected === "object"
                ? Object.fromEntries(
                      Object.entries(given).filter(([name]) => selected.includes(name)),
                  )
                : given;

        // read the columns the selected condition requires at its top level, else the input's
        const selection =
            typeof selected !== "function"
                ? undefined
                : Condition.schema.parse(definition.condition(selected(input)));
        const named =
            selection === undefined
                ? MethodCall.#candidate(definition, input)
                : Object.fromEntries(
                      Condition.conjuncts(selection).flatMap((condition) =>
                          Object.entries(condition).filter(
                              ([column, value]) =>
                                  column !== "AND" &&
                                  (typeof value === "string" || typeof value === "number"),
                          ),
                      ),
                  );

        // check the permission on a new object with those columns and no relationships, reading none
        const id = this.object.generateId(this.environment);
        const row = definition.defaults(this.object.inherit({ ...named, id, scope: this.scope }));
        await this.#requirePermitted(row, "scope", this.authorization.snapshot, "open");
    }

    /** Read the columns of a call candidate from its input. */
    static #candidate(
        definition: TableDefinition,
        input: JsonObject,
    ): Readonly<Record<string, ColumnValue>> {
        // write the record fields through their composites, as a custom input may give columns directly
        const entries = Object.entries(input);
        const fields = entries.flatMap(([name, value]): [string, JsonValue][] =>
            value !== undefined && Object.hasOwn(definition.composites, name)
                ? [[name, value]]
                : [],
        );
        const written = definition.row(Object.fromEntries(fields));

        // keep the plain columns the input gives, then the written ones
        const given = entries.flatMap(([name, value]): [string, ColumnValue][] =>
            value !== undefined &&
            Object.hasOwn(definition.columns, name) &&
            !Object.hasOwn(definition.composites, name)
                ? [[name, value]]
                : [],
        );

        return Object.fromEntries(
            [...given, ...Object.entries(written)].filter(([column]) =>
                Object.hasOwn(definition.columns, column),
            ),
        );
    }

    /** Require the call's permission on a row, challenging for step-up authentication. */
    async #requirePermitted(
        this: MethodCall,
        row: Row,
        state: "stored" | "new" | "scope",
        snapshot: Snapshot,
        refusal: "open" | "concealed",
    ): Promise<void> {
        // check the permission on the row
        const { authorization } = this;
        const { authorizer } = authorization;
        const permission = this.permission();
        const allows = async (access: Access) =>
            (await authorizer.checkRows(snapshot, permission, access, [row])).permitted.has(0);
        const select = async (access: Access) => ((await allows(access)) ? [row] : []);
        const access = await authorization.in(this.scope);

        // record the decision on the active span
        const checked = await authorizer.checkRows(snapshot, permission, access, [row]);
        const isPermitted = checked.permitted.has(0);
        trace.getSpan(this.environment.telemetry.context.active())?.setAttributes({
            "destack.authorization.permission": permission.name,
            "destack.authorization.target": `${this.object.name}/${this.scope}`,
            "destack.authorization.permitted": isPermitted,
            "destack.authorization.subject": Subject.key(authorization.context().subject),
            "destack.authorization.scopes": access.scopes.map((each) => each.id),
            "destack.authorization.roles": [...access.grants.keys()],
        });

        // pass a permitted row
        if (isPermitted) {
            return;
        }

        // read the refused target: the stored object, or the scope a new one goes in
        const stored = this.object.reference(this.scope, schema.string().parse(row["id"]));
        const { type, scope } = stored;
        const target =
            state === "stored" ? stored : { type, plural: this.object.plural, scope, state };

        // refuse a gate's denial: a step-up or a suspended scope
        const refused = await authorizer.refusal(snapshot, permission, target, access, allows);
        if (refused !== undefined) {
            throw refused;
        }

        // refuse a call outside the grant
        if (await authorization.sees([this.object])) {
            const id = schema.string().parse(row["id"]);
            await authorization.requireWithinGrant(this, id, permission, access, select);
        }

        // refuse openly, or hide an object the caller cannot read
        const reading = this.object.reading;
        const isReadable =
            refusal === "open" ||
            (reading !== undefined &&
                (await authorizer.checkRows(snapshot, reading, access, [row])).permitted.has(0));
        const caller = this.caller.subject;
        const denial = ObjectError.of(
            "PERMISSION_DENIED",
            PermissionReference.forbidden(permission, target, caller),
            { data: PermissionReference.denial(permission, target) },
        );

        // hide it from a caller who cannot read it
        const addressed: JsonObject = this.input;
        const isAddressed = "id" in target && addressed["id"] === target.id;
        if (!isReadable) {
            throw CallError.conceal(denial, this.object.name, isAddressed ? target.id : null);
        }

        // refuse a caller waiting for approvals, else deny it
        await authorization.refuse(permission, this.object, stored, access, select, denial);
    }

    /** Delete an object, or request deletion when a trash or controller finishes it. */
    async deleteObject(
        this: MethodCall<{ readonly table: Table }, unknown>,
    ): Promise<Record<string, never>> {
        // refuse deleting an object twice
        const { object } = this;
        const target: Row = this.target;
        const phase = object.lifecycle.phase(target, this.now);
        if (phase === "deleting" || phase === "trashed") {
            throw ObjectError.of("OBJECT_BLOCKED", `cannot delete ${object.name}: already deleted`);
        }

        // request deletion when a trash or controller finishes it, moving the children nested to the trash with it
        if (object.defersDeletion()) {
            const trashed = this.#trashed();
            await this.update(trashed);
            await this.cascade(schema.string().parse(target["id"]), "delete");

            return {};
        }

        // delete at the loaded revision
        await this.remove();

        return {};
    }

    /** Trash a deleted object's live children with it, or restore the ones it trashed. */
    async cascade(
        this: MethodCall<{ readonly table: Table }, unknown>,
        parentId: string,
        verb: "delete" | "restore",
    ): Promise<void> {
        // leave the cascade to the home in a prediction
        if (this.isPredicted) {
            return;
        }

        // find the types moving to the trash with this one
        const types = this.objects.filter(
            (type) =>
                type.parent?.delete === "trash" &&
                type.parent.object !== "any" &&
                type.parent.object.same(this.object),
        );
        for (const type of types) {
            // read its live children, or those the parent's deletion moved to the trash
            const where =
                verb === "delete"
                    ? { parent: { id: parentId }, deletedAt: { isNull: true } }
                    : { parent: { id: parentId }, isTrashedWithParent: true };
            const children = await this.read<Table>(type.table).findMany({ where });
            if (children.length === 0) {
                continue;
            }

            // run each child's verb as the parent's type, which the child's refusals still guard
            for (const child of children) {
                const target = { scope: this.scope, id: RowRevision.parse(child).id };
                const call = type.call(verb, type.target(target));
                const manager = await this.#managerWithin(type, child, parentId);
                await this.#run(this.self, call, "cascade", this.#site(), manager);
            }

            // mark them trashed with the parent, or no longer
            const written = await this.read<Table>(type.table).findMany({
                where: { id: { in: children.map((child) => RowRevision.parse(child).id) } },
            });
            for (const child of written) {
                const marked = this.with({ object: type }).at(child);
                await marked.#patch(marked.revised({ isTrashedWithParent: verb === "delete" }));
            }
        }
    }

    /** Refuse a child under a missing parent, or under one in a phase that takes none. */
    async requireParentReady(this: MethodCall, parent: ObjectReference | undefined): Promise<void> {
        // leave out a call that attaches to objects in every phase
        const declared = this.object.parent;
        const isAttaching = declared?.object === "any";
        if (parent === undefined || declared === undefined) {
            return;
        } else if (isAttaching && this.#isInEveryPhase) {
            return;
        }

        // read the phase of a parent, with the objects of its type that the call refers to
        const type = declared.object === "any" ? this.requireType(parent) : declared.object;
        if (type.lifecycle.phases.every((phase) => type.allowsChild(this.object, phase))) {
            return;
        }
        const referred = this.#referred().filter((each) => type.policy.is(each));
        const [read] = await this.#phasesOf(type, [parent, ...referred]);
        const phase = read?.phase;

        // refuse a missing or expired parent, which a prediction leaves to the home
        if (phase === undefined && (this.isPredicted || isAttaching)) {
            return;
        } else if (phase === undefined || phase === "expired") {
            throw CallError.missing(type.name, parent.id);
        }
        // refuse one whose phase takes no such child
        else if (!type.allowsChild(this.object, phase)) {
            const detail = PHASE_REASONS[phase];
            throw ObjectError.of(
                "OBJECT_BLOCKED",
                `cannot add to ${type.name} '${parent.id}': ${detail}`,
            );
        }
    }

    /** Take a caller's identifier, which the insert refuses once taken, or generate one. */
    async createdId(this: MethodCall): Promise<string> {
        // take the chosen identifier, else one from the call's request
        const { object, id: chosen } = this;
        const { identify } = object.declared;
        if (identify === undefined) {
            return chosen === undefined
                ? this.deriveId(object.identity)
                : object.idSchema.parse(chosen);
        }

        // derive it from the input, refusing a chosen one that differs
        const id = await object.assignId(this.input, this.scope, this.environment);
        if (chosen !== undefined && chosen !== id) {
            throw refuseInput(this.input, [
                { path: ["id"], message: `its input identifies it as '${id}', not '${chosen}'` },
            ]);
        }

        return id;
    }

    /**
     * Read the manager of a child that goes with its parent, absent for any other child.
     *
     * An object manages the child, and hangs on the same parent, so both go together.
     * A stack's declaration hangs on no object, so its child refuses.
     */
    async #managerWithin(
        type: ObjectType,
        child: Row,
        parentId: string,
    ): Promise<Manager | undefined> {
        // read the child's manager, leaving one people made or a stack declares
        const columns = type.isDeclarable() ? Table.record(type.table, child) : undefined;
        const manager =
            columns === undefined || !Manager.isManaged(columns) ? null : Manager.read(columns);
        if (manager?.object === undefined) {
            return undefined;
        }
        const { id } = manager.object;

        // take a child of the object that manages this one too
        const own = this.manager;
        if (
            own !== null &&
            own.installationId === manager.installationId &&
            own.packageId === manager.packageId &&
            own.object?.id === id
        ) {
            return manager;
        }

        // find the managing object, of a type its installation serves
        const managing = this.objects.find((each) => each.identifies(id));
        const location = this.#location;
        if (
            managing === undefined ||
            location.kind !== "store" ||
            location.store.as(managing, this.now).subject?.id !== manager.installationId
        ) {
            return undefined;
        }

        // require it below the parent
        const row = await this.read<Table>(managing.table).findFirst({ where: { id } });
        const parent = row === undefined ? undefined : managing.parentReference(row);

        return parent?.id === parentId ? manager : undefined;
    }

    /** Refuse changing a managed object as a whole, such as deleting it, but as its manager. */
    requireUnmanaged(this: MethodCall): void {
        // leave an object whose manager lets others delete it
        const { manager } = this;
        if (this.isDeclarable() && this.target !== undefined && !Manager.isDeletable(this.target)) {
            Manager.requireChangeable(this.target, manager, this.object.name);
        }
    }

    /** Refuse changing the fields a manager decides from anyone but it. */
    requireUnmanagedFields(this: MethodCall, changed: readonly string[]): void {
        // leave the fields nothing decides, and the detached ones, to their own permissions
        const { object, manager } = this;
        if (this.isDeclarable() && this.target !== undefined) {
            const { target } = this;
            if (changed.some((name) => !object.isChangeable(target, { field: name }))) {
                Manager.requireChangeable(target, manager, object.name);
            }
        }
    }

    /** Read how a call creates its object's first relationships. */
    #readCreation(
        this: MethodCall,
    ):
        | ((context: MethodCall, object: ObjectReference) => Creation | Promise<Creation>)
        | undefined {
        const hasOwnerRelation =
            this.object.roles !== undefined && this.object.policy.definition.scope === true;

        return (
            this.method.relate ??
            (hasOwnerRelation ? ObjectRecord.relateCreator("owner") : undefined)
        );
    }
}

/** The fields a method context is made of. */
export type MethodCallOptions<
    Configuration extends MethodConfiguration = MethodConfiguration,
    Prepared = PreparedOf<Configuration>,
    Id extends string | undefined = IdOf<Configuration>,
    Target extends SelectRecord<TableOf<Configuration>> | undefined = TargetOf<Configuration>,
> = Pick<
    MethodCall<Configuration, Prepared, Id, Target>,
    | "object"
    | "name"
    | "method"
    | "scope"
    | "chain"
    | "id"
    | "target"
    | "caller"
    | "relations"
    | "replicas"
    | "prepared"
    | "idempotencyKey"
    | "writerId"
    | "requestId"
    | "reconciliation"
    | "run"
    | "expansion"
    | "constraints"
    | "isReverting"
    | "authors"
> & {
    /** The input, which a creation's or update's hook may extend by any field it writes. */
    readonly input: InputValueOf<Configuration> &
        (OptionOf<Configuration, "kind", MethodKind> extends "create" | "update"
            ? WrittenInput<
                  TableOf<Configuration>,
                  Extract<keyof InsertRecord<TableOf<Configuration>>, string>,
                  true
              >
            : {});
    /** Where the call runs: executed by a store or a client, or handled in a sandbox. */
    readonly location: CallLocation;
};

/** Where a call runs: executed by a store or a client, or handled in a sandbox. */
export type CallLocation =
    | Execution
    | {
          /** An installation's sandbox running the call's hook for its store. */
          readonly kind: "sandbox";
          /** The hook's session with the store in its mutation. */
          readonly session: Session;
          /** The server context of the installation the sandbox runs as. */
          readonly server: ServerContext;
          /** The log position the call's mutation started at, absent for a query and a prepare. */
          readonly base?: LogPosition;
      };

/** The results of calls in order. */
export type ResultsOf<Calls extends readonly sync.Call[]> = {
    -readonly [Index in keyof Calls]: Calls[Index] extends sync.Call<infer Result> ? Result : never;
};

/** Run a call in the calling method's transaction and scope. */
export type Run = (
    entry: sync.Call,
    caller: AccessContext,
    effect: CallEffect,
    site: CallSite,
    manager?: Manager,
) => Promise<unknown>;

/** The input a call reads: the output of its method's input schema, a JSON object without one. */
export type InputOf<Input extends schema.Schema> = [Input] extends [never]
    ? JsonObject
    : schema.Schema extends Input
      ? JsonObject
      : schema.Output<Input>;

/** A method's object identifier: present for a creation and for a method acting on one object. */
type IdOf<Configuration extends MethodConfiguration> =
    OptionOf<Configuration, "target", "object"> extends "object" | "id"
        ? string
        : OptionOf<Configuration, "kind", MethodKind> extends "create"
          ? string
          : string | undefined;

/** The table of a method's object type. */
type TableOf<Configuration extends MethodConfiguration> = OptionOf<Configuration, "table", Table>;

/** A method's input: its fields, the written columns, and a creation's parent and variant. */
type InputValueOf<Configuration extends MethodConfiguration> = InputOf<
    OptionOf<Configuration, "input", never>
> &
    (OptionOf<Configuration, "kind", MethodKind> extends "create" | "update"
        ? WrittenInput<
              TableOf<Configuration>,
              OptionOf<Configuration, "fields", string>,
              OptionOf<Configuration, "kind", MethodKind> extends "update" ? true : false,
              OptionOf<Configuration, "filled", never>
          >
        : {}) &
    (OptionOf<Configuration, "kind", MethodKind> extends "create"
        ? ParentInput<TableOf<Configuration>> &
              VariantInput<TableOf<Configuration>, OptionOf<Configuration, "variants", never>>
        : {}) &
    BulkInput<Configuration>;

/** A bulk method's input: the matched columns, else each listed object at its revision. */
type BulkInput<Configuration extends MethodConfiguration> =
    OptionOf<Configuration, "kind", MethodKind> extends "updateMany"
        ? OptionOf<Configuration, "items", false> extends true
            ? {
                  readonly items: readonly ({
                      readonly id: string;
                      readonly revision: number;
                  } & WrittenInput<
                      TableOf<Configuration>,
                      OptionOf<Configuration, "fields", string>,
                      true
                  >)[];
              }
            : MatchInput<Configuration> &
                  WrittenInput<
                      TableOf<Configuration>,
                      OptionOf<Configuration, "fields", string>,
                      true
                  >
        : OptionOf<Configuration, "kind", MethodKind> extends "deleteMany"
          ? MatchInput<Configuration>
          : {};

/** A bulk method's matched columns, under `where`. */
type MatchInput<Configuration extends MethodConfiguration> = {
    readonly where: WrittenInput<
        TableOf<Configuration>,
        OptionOf<Configuration, "match", string>,
        true
    >;
};

/** A method's target: the loaded row for a method loading its object, else absent. */
type TargetOf<Configuration extends MethodConfiguration> =
    OptionOf<Configuration, "target", "object"> extends "object"
        ? SelectRecord<TableOf<Configuration>>
        : SelectRecord<TableOf<Configuration>> | undefined;

/** The external work a method prepares, as its schema reads it, absent without one. */
export type PreparedOf<Configuration extends MethodConfiguration> = [
    OptionOf<Configuration, "prepared", never>,
] extends [never]
    ? undefined
    : schema.Schema extends OptionOf<Configuration, "prepared", never>
      ? unknown
      : schema.Output<OptionOf<Configuration, "prepared", never>>;

/** What a method returns in process: its output, a listing's page, else the changed row. */
export type MethodResult<Configuration extends MethodConfiguration> = [
    OptionOf<Configuration, "output", never>,
] extends [never]
    ? OptionOf<Configuration, "kind", MethodKind> extends "list"
        ? Awaited<ReturnType<typeof list>>
        : SelectRecord<TableOf<Configuration>>
    : schema.Output<OptionOf<Configuration, "output", never>>;

/** A creation's parent: a reference for several types, else an identifier, if any. */
type ParentInput<Definition extends Table> = "parentId" extends keyof Select<Definition>
    ? null extends Select<Definition>["parentId" & keyof Select<Definition>]
        ? { readonly parent?: ParentValue<Definition> }
        : { readonly parent: ParentValue<Definition> }
    : {};

/** The written fields of a creation or update in JSON column form, optional for updates. */
type WrittenInput<
    Definition extends Table,
    Fields extends string,
    IsPartial extends boolean,
    Filled extends string = never,
    Written = Pick<InsertRecord<Definition>, Extract<Fields, keyof InsertRecord<Definition>>>,
> = IsPartial extends true
    ? { readonly [Name in keyof Written]?: JsonOf<Exclude<Written[Name], undefined>> }
    : {
          readonly [Name in keyof Written as Name extends Filled ? never : Name]: JsonOf<
              Written[Name]
          >;
      } & {
          readonly [Name in keyof Written as Name extends Filled ? Name : never]?: JsonOf<
              Exclude<Written[Name], undefined>
          >;
      };

/** A creation of a sum type: one variant's columns under its discriminating field's value. */
type VariantInput<Definition extends Table, Sum> =
    IsSum<Sum> extends true
        ? {
              [Field in keyof Sum & string]: {
                  [Value in keyof Sum[Field] & string]: {
                      readonly [Name in Field]: Value;
                  } & RequiredInput<
                      Definition,
                      Sum[Field][Value] extends readonly (infer Written extends string)[]
                          ? Written
                          : never
                  >;
              }[keyof Sum[Field] & string];
          }[keyof Sum & string]
        : {};

/** The columns a write gives a value in their JSON form, null refused. */
type RequiredInput<
    Definition extends Table,
    Fields extends string,
    Written = Pick<InsertRecord<Definition>, Extract<Fields, keyof InsertRecord<Definition>>>,
> = { readonly [Name in keyof Written]-?: JsonOf<NonNullable<Written[Name]>> };

/** An object type as its methods' types read it: its table and its methods by name. */
type MethodOwner = { readonly table: Table; readonly methods: Readonly<Record<string, Method>> };

/** The types a declared method has on its object type's table, read from its members. */
export type TypesOf<Declaration extends Method, Definition extends Table> = {
    readonly kind: Declaration["kind"];
    readonly permission: Declaration["permission"];
    readonly input: Exclude<Declaration["input"], undefined>;
    readonly output: Exclude<Declaration["output"], undefined>;
    readonly prepared: Exclude<Declaration["prepared"], undefined>;
    readonly mutates: Declaration["mutates"];
    readonly isStreaming: Declaration extends {
        readonly isStreaming?: infer Streaming extends boolean;
    }
        ? boolean extends Streaming
            ? boolean
            : Streaming
        : false;
    readonly target: NonNullable<Declaration["target"]>;
    readonly fields: Declaration extends {
        readonly fields?: readonly (infer Fields extends string)[];
    }
        ? Fields
        : string;
    readonly match: Declaration extends {
        readonly match?: readonly (infer Match extends string)[];
    }
        ? Match
        : string;
    readonly items: Declaration extends { readonly isItemized?: infer Itemized extends boolean }
        ? boolean extends Itemized
            ? false
            : Itemized
        : false;
    readonly variants: Exclude<Declaration["variants"], undefined>;
    readonly table: Definition;
};

/** What one named method of an object type returns in process. */
export type ResultOf<Type extends MethodOwner, Name extends keyof Type["methods"]> = MethodResult<
    TypesOf<Type["methods"][Name], Type["table"]>
>;

/** The next behaviour of one named method of an object type, which a handler wraps. */
export type NextOf<Type extends MethodOwner, Name extends keyof Type["methods"]> = (
    context?: MethodCall,
) => Promise<ResultOf<Type, Name>>;

/** The context of one named object type method, as its handle phase sees it by default. */
export type MethodCallOf<
    Type extends MethodOwner,
    Name extends keyof Type["methods"],
    Prepared = PreparedOf<TypesOf<Type["methods"][Name], Type["table"]>>,
> = MethodCall<TypesOf<Type["methods"][Name], Type["table"]>, Prepared>;

/** A method's code: its handler, or its phases, with a prepare phase for prepared work. */
export type Handler<Configuration extends MethodConfiguration = MethodConfiguration> = [
    OptionOf<Configuration, "prepared", never>,
] extends [never]
    ? HandleFunction<Configuration> | MethodHandler<Configuration>
    : schema.Schema extends OptionOf<Configuration, "prepared", never>
      ? HandleFunction<Configuration> | MethodHandler<Configuration>
      : MethodHandler<Configuration> & {
            /** Do external work before the transaction, returning `call.prepared`. */
            readonly prepare: NonNullable<MethodHandler<Configuration>["prepare"]>;
        };

/** What a method's handler returns: an async iterable for a stream, a promise otherwise. */
export type MethodOutput<Configuration extends MethodConfiguration = MethodConfiguration> = [
    OptionOf<Configuration, "isStreaming", false>,
] extends [true]
    ? AsyncIterable<MethodResult<Configuration>>
    : boolean extends OptionOf<Configuration, "isStreaming", false>
      ? Promise<MethodResult<Configuration>> | AsyncIterable<MethodResult<Configuration>>
      : Promise<MethodResult<Configuration>>;

/** A method's handling phase: change rows in the transaction, wrapping next, or stream values. */
export type HandleFunction<Configuration extends MethodConfiguration = MethodConfiguration> = (
    context: MethodCall<Configuration>,
    next: (context?: MethodCall) => MethodOutput<Configuration>,
) => MethodOutput<Configuration>;

/** The code of a method, by phase. */
export type MethodHandler<Configuration extends MethodConfiguration = MethodConfiguration> = {
    /** Authorize the call before its external work. */
    readonly authorize?: (
        context: MethodCall<Configuration, PreparedOf<Configuration> | undefined>,
    ) => Promise<void>;
    /** Relate a new object to its owner and the subjects it starts with, for creations. */
    readonly relate?: (
        context: MethodCall<Configuration, PreparedOf<Configuration> | undefined>,
        object: ObjectReference,
    ) => Creation | Promise<Creation>;
    /** List the calls a mutation runs first as their callers, read before the transaction. */
    readonly expand?: (
        context: MethodCall<Configuration, PreparedOf<Configuration> | undefined>,
    ) => Promise<readonly BranchEntry[]>;
    /** Do external work before the transaction, returning `call.prepared`. */
    readonly prepare?: (
        context: MethodCall<Configuration, PreparedOf<Configuration> | undefined> & {
            /** The key the work runs under, the same across the call's retries. */
            readonly idempotencyKey: string;
        },
    ) => Promise<PreparedOf<Configuration>>;
    /** Change rows inside the transaction, wrapping next. */
    readonly handle?: HandleFunction<Configuration>;
    /** Confirm the prepared work once the transaction committed, at least once. */
    readonly confirm?: (
        context: SettlementContext,
        prepared: PreparedOf<Configuration>,
    ) => Promise<void>;
    /** Cancel the prepared work once the transaction failed, at least once. */
    readonly cancel?: (
        context: SettlementContext,
        prepared: PreparedOf<Configuration> | undefined,
    ) => Promise<void>;
};
