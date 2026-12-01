import { Address, type Plan, type Step } from "@destack/resource";
import { ObjectReference, Scope, Subject, type Call, RequestId } from "@destack/sync";
import { AccessContext, anyone, type Policy, Caller, Manager } from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import { type ColumnValue, type Condition, type Row, type Select, TABLE, Table } from "@destack/db";
import { type DatabaseConnection, Transaction, type Snapshot } from "@destack/db/database";
import {
    canonicalize,
    found,
    Identifier,
    type JsonObject,
    JsonValue,
    nth,
    present,
    schema,
} from "@destack/schema";
import { ObjectError } from "../error/error.ts";
import { type ObjectOf, ObjectType } from "../object/object.ts";
import { Provisioned } from "../trait/provisioned.ts";
import {
    STACK_SCOPES,
    type StackScope,
    type StackSuppliedOf,
    StackObjectReference,
    StackReference,
    StackSubject,
} from "../stack/reference.ts";
import type { DeclarationName, PackageId } from "@destack/package";
import type { ManagedTable } from "../trait/record.ts";
import { InputSchema } from "../method/input.ts";
import type { UniverseDirectory } from "./directory.ts";
import type { ObjectStore } from "./store.ts";
import type { Authorization } from "./authorization.ts";
import { RecordedRow, type ResultsOf } from "../method/context.ts";
import type { MethodName, OmitEach, ParsedInput } from "../method/procedure.ts";

import { CallSite } from "../method/site.ts";
import type { BuildReader } from "@destack/package/manifest";
import type {} from "@destack/package/import-meta";

/** The parent a declaration resolves to: its identifier in the object's scope. */
const PARENT_ID = schema.object({ id: schema.string() });

/** One section of a stack document: declarations by name. */
const DECLARED = schema.record(schema.string(), schema.unknown());

/** A document's records a manager takes over: existing identifiers by `<plural>/<name>`. */
const ADOPTED = schema.record(schema.string(), schema.string().min(1));

/** A document's records a manager stops managing and leaves in place, by `<plural>/<name>`. */
const RELEASED = schema.array(schema.string());

/** The field of every record's labels, whose keys each writer owns alone (server-side apply). */
const LABELS_FIELD = "labels";

/** The document keys of adoption and release, which no object type declares. */
const MANAGEMENT_KEYS: ReadonlySet<string> = new Set(["adopted", "released"]);

/** How a stack's declarations of one object type become its managed records. */
export interface DeclarationHandler<Object extends ObjectType = ObjectType> {
    /** The object types applied before and retired after this one, or "every". */
    readonly after?: readonly ObjectType[] | "every";
    /** Resolve a declaration and its document's other fields into its create input. */
    resolve?(
        name: string,
        declared: DeclarationOf<Object> & { readonly [field: string]: unknown },
        plan: StackPlan,
    ): Promise<DeclarationOf<Object>>;
    /** The declaration its resolve reads, by default the create input with references by name. */
    readonly schema?: schema.Schema;
    /** The fields a declaration sets once, refusing another value later. */
    readonly immutable?: readonly (keyof DeclarationOf<Object> & string)[];
    /** The document collection naming what users declare, such as `installations`. */
    readonly collection?: string;
    /** Read a declared record as its declaration lists its fields, when its own row lacks some. */
    read?(row: Select<Object["table"]>, reader: Pick<Snapshot, "read">): Promise<object>;
    /** What undeclaring a record does: delete it by default, archive it, or retain it. */
    readonly retire?: "archived" | "retained";
}

/** The declaration a type accepts from managers: its resolved create input. */
export type DeclarationOf<Object extends ObjectType> =
    "create" extends MethodName<Object>
        ? OmitEach<ParsedInput<Object, "create">, StackSuppliedOf<Object>>
        : never;

/** What a machine applies a stack with. */
export interface StackOptions {
    /** The database with the stack's scope and records. */
    readonly database: DatabaseConnection;
    /** The object types the machine applies declarations of. */
    readonly objects: readonly ObjectType[];
    /** The installation and package applying the stack. */
    readonly manager: Omit<Manager, "name">;
    /** The principal running the declarations' calls, such as the space applying a stack. */
    readonly as: Subject;
    /** The caller a declaration of a type writes as: the space, or an installation it consents. */
    readonly declarer: (object: ObjectType) => Caller;
    /** The scope containing the declared records. */
    readonly scope: string;
    /** The stack's document, keyed by collection. */
    readonly document: JsonObject;
    /** The document the stack applied last, empty before its first apply. */
    readonly applied: JsonObject;
    /** Further policies of declared objects. */
    readonly policies?: readonly Policy[];
    /** The claim type recording the names of unique indexes, and the store serving it. */
    readonly directory?: UniverseDirectory;
    /** The object store running the declarations' calls, applying records where they live. */
    readonly store: Pick<
        ObjectStore,
        "mutate" | "query" | "authorizeHere" | "isReplica" | "environment" | "release"
    >;
    /** Whether the stack's scope is the enclosing scope's home, which it may declare into. */
    readonly isHome: boolean;
    /** Read the types the stack's installations declare, and whether one waits for its build. */
    readonly installing?: (snapshot: Snapshot) => Promise<{
        readonly types: readonly ObjectType[];
        readonly isPending: boolean;
    }>;
    /** What a plan waits for until the scope installs a package, or serves the stack's own. */
    readonly installed?: (packageId: PackageId | undefined) => PlanWait;
}

/** What a deferred plan waits for: a row of one object type meeting a condition. */
export interface PlanWait {
    /** The object type of the row. */
    readonly object: ObjectType;
    /** The condition the row meets once the plan applies further. */
    readonly condition: Condition;
}

/** An object type beside how its declarations become records. */
type TypeDeclaration = DeclarationHandler & { readonly object: ObjectOf<{ table: ManagedTable }> };

/** A manager's declared records in a scope: its document, and the document it applied last. */
export class Stack {
    /** The scope containing the declared records, such as a space identifier. */
    readonly scope: string;
    /** The installation and package declaring the records. */
    readonly manager: Omit<Manager, "name">;
    /** The principal running the declarations' calls, such as the space applying a stack. */
    readonly as: Subject;
    /** The stack's document, keyed by collection. */
    readonly document: JsonObject;
    /** The document the stack applied last, empty before its first apply. */
    readonly applied: JsonObject;
    /** The policies validating declared access. */
    readonly authorizer: Authorizer;
    /** What the machine applies the stack with. */
    readonly options: StackOptions;
    /** The declared object types in dependency order. */
    readonly ordered: readonly TypeDeclaration[];
    /** The document's collections no served type declares, left to the types the stack installs. */
    readonly installing: readonly string[];

    /** Create a stack, ordering its declarations and refusing undeclarable collections. */
    constructor(options: StackOptions) {
        // store the stack
        this.scope = options.scope;
        this.manager = options.manager;
        this.as = options.as;
        this.document = options.document;
        this.applied = options.applied;
        this.options = options;

        // order the declarations under the declared object types' policies
        const declared = Stack.#declare(options);
        this.ordered = declared.ordered;
        this.installing = declared.installing;
        this.authorizer = new Authorizer([
            ...options.objects.map((object) => object.policy),
            ...(options.policies ?? []),
        ]);
    }

    /** Plan the stack's steps at a time, in a transaction the plan's apply commits. */
    async plan(now: number): Promise<StackPlan> {
        // write the steps into an open transaction
        const transaction = await Transaction.open(this.options.database);

        return await StackPlan.open(this, now, transaction);
    }

    /** Plan and apply the stack at a time in one transaction, again while it loses a race. */
    apply(now: number): Promise<Plan> {
        return Transaction.retry(this.options.database, "UPDATE_CONFLICT", async () => {
            const planned = await this.plan(now);
            await planned.apply();

            return planned.plan;
        });
    }

    /** Order a stack's declarations, refusing collections no type declares or installs. */
    static #declare(options: StackOptions): DeclarationOrder {
        // pair each object type with its declaration
        const declared = options.objects.map((object) => {
            // require a managed type
            const declaration = object.declaration;
            if (declaration === undefined || !object.isDeclarable()) {
                throw new TypeError(`object ${object.name} has no declaration`);
            }

            // require an archivable type archiving undeclared records
            if (declaration.retire === "archived" && object.lifecycle.archivable === undefined) {
                throw new TypeError(`object ${object.name} archives records but is not archivable`);
            }

            return { ...declaration, object };
        });

        // require claims for declared objects with indexes
        const indexed = declared.find((entry) => Object.keys(entry.object.indexes).length > 0);
        if (indexed !== undefined && options.directory === undefined) {
            throw new TypeError(
                `object ${indexed.object.name} declares indexes but has no claim type for their names`,
            );
        }

        // order the types the document declares, then those it only retires
        const isDeclared = (entry: TypeDeclaration) =>
            Object.hasOwn(options.document, entry.object.collection);
        const ordered = [
            ...Stack.#order(declared.filter(isDeclared), "refuse"),
            ...Stack.#order(
                declared.filter((entry) => !isDeclared(entry)),
                "skip",
            ),
        ];

        // leave the collections no served type declares to the types the stack installs
        const installing = Object.keys(options.document).filter(
            (key) =>
                !MANAGEMENT_KEYS.has(key) &&
                !ordered.some((entry) => entry.object.collection === key),
        );
        if (installing.length > 0 && options.installing === undefined) {
            throw ObjectError.of(
                "DECLARATION_BROKEN",
                `this server cannot apply '${nth(installing, 0)}'`,
            );
        }

        return { ordered, installing };
    }

    /** Order declarations so each follows the object types it references. */
    static #order(
        declarations: readonly TypeDeclaration[],
        cycles: "refuse" | "skip",
    ): TypeDeclaration[] {
        // read explicit dependencies
        const explicit = Stack.#explicitDependencies(declarations);

        // expand "every" to the declarations of lower ranks independent of this one
        const ranks = new Map(
            declarations.map((entry) => [entry, Stack.#rank(explicit, entry, new Set())]),
        );
        const dependencies = new Map(
            declarations.map((entry) => [
                entry,
                Stack.#tier(entry) > 0
                    ? declarations.filter(
                          (other) =>
                              other !== entry &&
                              found(ranks, other) < found(ranks, entry) &&
                              !Stack.#dependsOn(explicit, other, entry, new Set()),
                      )
                    : found(explicit, entry),
            ]),
        );

        // visit dependencies depth first, rejecting cycles
        const ordered: TypeDeclaration[] = [];
        const visiting = new Set<TypeDeclaration>();
        for (const declaration of declarations) {
            Stack.#visit(declaration, dependencies, ordered, visiting, cycles);
        }

        return ordered;
    }

    /** Read the declarations each declaration lists to run after. */
    static #explicitDependencies(
        declarations: readonly TypeDeclaration[],
    ): Map<TypeDeclaration, readonly TypeDeclaration[]> {
        return new Map(
            declarations.map((entry) => {
                const after = Stack.#after(entry);
                const dependencies = after === "every" ? [] : after;

                return [
                    entry,
                    dependencies.flatMap((object) =>
                        declarations.filter((other) => other.object.same(object)),
                    ),
                ] as const;
            }),
        );
    }

    /** Read what a declaration runs after: its handler's, parent's and referenced types, or all. */
    static #after(declaration: TypeDeclaration): readonly ObjectType[] | "every" {
        // follow every type for an object or subject reference
        const { object, after = [] } = declaration;
        const references = Object.values(object.stackTargets);
        if (after === "every" || references.some((reference) => typeof reference === "string")) {
            return "every";
        }

        // follow the handler's types and each other referenced type, a reference to its own type ordering none
        const referenced = references.filter(
            (reference): reference is ObjectType =>
                typeof reference !== "string" && !reference.same(object),
        );

        return [...after, ...referenced];
    }

    /** Rank a declaration: after its types, after all types, or after those too for any record. */
    static #tier(declaration: TypeDeclaration): 0 | 1 | 2 {
        const references = Object.values(declaration.object.stackTargets);
        if (references.some((reference) => typeof reference === "string")) {
            return 2;
        } else if (declaration.after === "every") {
            return 1;
        } else {
            return 0;
        }
    }

    /** Rank a declaration at its tier, or higher when it follows a declaration of a higher tier. */
    static #rank(
        explicit: ReadonlyMap<TypeDeclaration, readonly TypeDeclaration[]>,
        declaration: TypeDeclaration,
        seen: Set<TypeDeclaration>,
    ): number {
        // stop at a declaration on the path, which a cycle refuses later
        if (seen.has(declaration)) {
            return Stack.#tier(declaration);
        }
        seen.add(declaration);
        const followed = found(explicit, declaration).map((dependency) =>
            Stack.#rank(explicit, dependency, seen),
        );
        seen.delete(declaration);

        return Math.max(Stack.#tier(declaration), ...followed);
    }

    /** Decide whether one declaration depends on another through explicit dependencies. */
    static #dependsOn(
        explicit: ReadonlyMap<TypeDeclaration, readonly TypeDeclaration[]>,
        from: TypeDeclaration,
        to: TypeDeclaration,
        seen: Set<TypeDeclaration>,
    ): boolean {
        // stop at a declaration seen before
        if (seen.has(from)) {
            return false;
        }
        seen.add(from);

        return found(explicit, from).some(
            (dependency) => dependency === to || Stack.#dependsOn(explicit, dependency, to, seen),
        );
    }

    /** Add a declaration after its dependencies, rejecting cycles. */
    static #visit(
        declaration: TypeDeclaration,
        dependencies: ReadonlyMap<TypeDeclaration, readonly TypeDeclaration[]>,
        ordered: TypeDeclaration[],
        visiting: Set<TypeDeclaration>,
        cycles: "refuse" | "skip",
    ): void {
        // skip a declaration added before
        if (ordered.includes(declaration)) {
            return;
        }

        // refuse a declaration depending on itself, or skip the edge closing the cycle
        if (visiting.has(declaration) && cycles === "skip") {
            return;
        } else if (visiting.has(declaration)) {
            throw ObjectError.of(
                "DECLARATION_INVALID",
                `declaration collection '${declaration.object.collection}' is invalid: its declarations depend on themselves`,
            );
        }

        // add the dependencies first
        visiting.add(declaration);
        for (const dependency of found(dependencies, declaration)) {
            Stack.#visit(dependency, dependencies, ordered, visiting, cycles);
        }
        visiting.delete(declaration);
        ordered.push(declaration);
    }
}

/** A stack's planned steps in the open transaction that applies them. */
export class StackPlan {
    /** The stack the plan writes. */
    readonly stack: Stack;
    /** The time the stack is applied, in UTC milliseconds. */
    readonly now: number;
    /** The open transaction with the planned writes. */
    readonly transaction: Transaction;
    /** The planned steps, and the wait deferring the rest, written once on open. */
    #plan: Plan = { steps: [] };
    /** The row a deferred plan waits for, written once on open. */
    #waiting: PlanWait | undefined;
    /** The scope enclosing the stack's scope, read on first use. */
    #enclosing: Promise<string> | undefined;
    /** The declarations this plan deferred, by type, which a reference to them waits on. */
    readonly #deferred = new Map<ObjectType, Set<string>>();

    /** Store a plan's stack, time and transaction. */
    private constructor(stack: Stack, now: number, transaction: Transaction) {
        this.stack = stack;
        this.now = now;
        this.transaction = transaction;
    }

    /** Write a stack's declared steps into a transaction, planning the ones it waits on. */
    static async open(stack: Stack, now: number, transaction: Transaction): Promise<StackPlan> {
        // refuse a moved scope
        for (const link of await Scope.chain(transaction.view(), stack.scope)) {
            if (link.movedTo !== undefined) {
                throw ObjectError.of(
                    "SCOPE_MOVED",
                    `object '${link.object.id}' moved to '${link.movedTo}'`,
                    {
                        data: { scope: link.object.id, machine: link.movedTo },
                    },
                );
            }
        }

        // write the steps
        const planned = new StackPlan(stack, now, transaction);
        planned.#plan = await planned.#apply();

        return planned;
    }

    /** The planned steps, and the wait deferring the rest. */
    get plan(): Plan {
        return this.#plan;
    }

    /** The row a deferred plan waits for, absent for a plan deferring nothing. */
    get waiting(): PlanWait | undefined {
        return this.#waiting;
    }

    /** Read the scope enclosing the stack's scope, such as a space's account, once per apply. */
    enclosing(): Promise<string> {
        // read the scope's row once
        this.#enclosing ??= Scope.read(this.transaction.view(), [this.stack.scope]).then(
            ([row]) => present(row, `the scope row of ${this.stack.scope}`).parent,
        );

        return this.#enclosing;
    }

    /** Resolve an object type the machine applies declarations of, by name. */
    object(name: string): ObjectType {
        return this.#select(name).object;
    }

    /** Find the identifier of the record the manager declared under a name. */
    async find(object: ObjectType | string, name: string): Promise<string | undefined> {
        // match by manager and name
        const table = this.#select(object).object.table;
        const [row] = await this.transaction
            .view()
            .read(table)
            .findMany({
                where: {
                    scope: this.stack.scope,
                    managerInstallationId: this.stack.manager.installationId,
                    managerPackageId: this.stack.manager.packageId,
                    managerName: name,
                },
            });

        return row?.id;
    }

    /** Find the identifier of the record declared under a name, or reject the declaration. */
    async require(object: ObjectType | string, name: string): Promise<string> {
        // wait for a record's replica to arrive, and refuse an unknown record
        const id = await this.find(object, name);
        const target = this.#select(object).object;
        const { scope } = this.stack;
        const declared = { ...Manager.condition({ ...this.stack.manager, name }), scope };

        return id ?? (await this.#missing(target, name, declared, target.name));
    }

    /** Resolve a declaration into its type's create input: its name and its references. */
    async resolveInput(
        object: ObjectType,
        name: string,
        declared: unknown,
    ): Promise<Record<string, unknown>> {
        // take the written fields but the references, and fill a name field with the declaration's name
        const written = DECLARED.parse(declared);
        const references = Object.entries(object.stackTargets);
        const referenced = new Set(references.map(([field]) => field));
        const input: Record<string, unknown> = Object.fromEntries(
            Object.entries(written).filter(([field]) => !referenced.has(field)),
        );
        if (
            "name" in InputSchema.fields(object.input("create")).shape &&
            input["name"] === undefined
        ) {
            input["name"] = name;
        }

        // resolve each reference into its create field, an absent object reference to the stack's scope
        for (const [field, reference] of references) {
            const value = written[field];
            // resolve an object, the stack's scope when absent
            if (reference === "object") {
                input[field] = await this.resolveObject(
                    value === undefined ? undefined : StackObjectReference.parse(value),
                );
            }
            // resolve a present subject
            else if (reference === "subject" && value !== undefined) {
                input[field] = await this.resolveSubject(StackSubject.parse(value));
            }
            // resolve a present reference to one type's record
            else if (reference !== "subject" && value !== undefined) {
                const named = StackReference.of(reference.identity).parse(value);
                const id = await this.resolveRecord(reference, named);

                // write the parent by its identifier, a reference field as its reference, an input as is
                const isReference = Object.hasOwn(object.table[TABLE].composites, field);
                input[field] =
                    field === "parent"
                        ? { id }
                        : isReference
                          ? reference.reference(this.stack.scope, id)
                          : id;
            }
        }

        // wait for a provisioned parent's provider before writing into it
        const parent = object.parent?.object;
        const given = input["parent"];
        const parentId = given === undefined ? undefined : PARENT_ID.parse(given).id;
        if (
            parent !== undefined &&
            parent !== "any" &&
            Provisioned.is(parent) &&
            parentId !== undefined
        ) {
            const [row] = await this.transaction
                .read(parent.table)
                .findMany({ where: { id: parent.identifier(parentId) } });
            if (row === undefined || !Provisioned.isProvisioned(row)) {
                this.wait(`${parent.name} ${parentId} is not provisioned`, parent, {
                    id: parent.identifier(parentId),
                });
            }
        }

        return input;
    }

    /** Resolve a declared reference to one type's record, by declared name or identifier. */
    async resolveRecord(
        type: ObjectType,
        reference: DeclarationName | { readonly id: string },
    ): Promise<string> {
        return typeof reference === "string"
            ? await this.require(type, reference)
            : await this.#requireIn(type, reference.id, this.stack.scope, type.name);
    }

    /** Resolve a declared object: declared, existing, or the stack's scope when absent. */
    async resolveObject(reference: StackObjectReference | undefined): Promise<ObjectReference> {
        // take the stack's scope
        if (reference === undefined) {
            return await Scope.object(this.transaction.view(), this.stack.scope);
        }
        // take an existing record or principal by its identifier
        else if ("id" in reference) {
            return await this.#identify(reference.id, undefined);
        }
        // take a record the stack declares
        else {
            const type = this.object(reference.kind);

            return type.reference(this.stack.scope, await this.require(type, reference.name));
        }
    }

    /** Resolve a declared subject to the principal, subject set or wildcard it refers to. */
    async resolveSubject(declared: StackSubject): Promise<Subject> {
        // relate every caller through the wildcard
        if ("anyone" in declared) {
            return anyone.reference("*", "*");
        }

        // relate a record or principal by identifier, through a relation when given
        const relation = declared.relation === undefined ? {} : { relation: declared.relation };
        if ("id" in declared) {
            return { ...(await this.#identify(declared.id, declared.scope)), ...relation };
        }
        // relate a record the stack declares
        else if ("kind" in declared) {
            return { ...(await this.resolveObject(declared)), ...relation };
        }
        // relate the stack's scope or the one enclosing it
        else {
            const scope =
                declared.scope === "enclosing" ? await this.enclosing() : this.stack.scope;

            return { ...(await Scope.object(this.transaction.view(), scope)), ...relation };
        }
    }

    /** Resolve an identifier to a global principal, or to a record in a scope of the stack. */
    async #identify(
        id: Identifier<string>,
        scope: StackScope | undefined,
    ): Promise<ObjectReference> {
        // read the identifier's policy, and the applied type the stack reads its records of
        const policy = this.stack.authorizer.schema.policyOf(id);
        const isGlobal = policy.definition.isGlobal === true;
        const applied = this.stack.ordered.find((entry) => entry.object.identifies(id))?.object;
        const within = scope === "enclosing" ? await this.enclosing() : this.stack.scope;

        // refuse a scope for a global principal
        if (isGlobal && scope !== undefined) {
            throw ObjectError.of(
                "DECLARATION_INVALID",
                `${policy.name} '${id}' is invalid: it is global and has no scope`,
            );
        }
        // take a global principal in the universe
        else if (isGlobal) {
            return policy.reference(Scope.universe.id, id);
        }
        // require a record of an applied type in its scope, a missing one named by its identifier's policy
        else if (applied !== undefined) {
            return policy.reference(
                within,
                await this.#requireIn(applied, id, within, policy.name),
            );
        }
        // refer to a record of another known type, which access checks as relationships use it
        else {
            return policy.reference(within, id);
        }
    }

    /** Require a record of a type by identifier in a scope. */
    async #requireIn(type: ObjectType, id: string, scope: string, named: string): Promise<string> {
        const [row] = await this.transaction
            .view()
            .read(type.table)
            .findMany({ where: { id, scope } });

        return row === undefined ? await this.#missing(type, id, { id, scope }, named) : id;
    }

    /** Wait for a missing record's deferred declaration or replica, or refuse the declaration. */
    async #missing(
        type: ObjectType,
        key: string,
        record: Condition & { readonly scope: string },
        named: string,
    ): Promise<never> {
        // wait for a deferred declaration or a replica's record, refusing a record its home lacks
        const { store } = this.stack.options;
        if (this.#deferred.get(type)?.has(key) === true) {
            return this.wait(`${named} ${key} waits for its declaration`, type, record);
        } else if (await store.isReplica(type, this.transaction.view(), record.scope)) {
            return this.wait(`${named} ${key} waits for its replica`, type, record);
        } else {
            throw ObjectError.of(
                "DECLARATION_INVALID",
                `${named} '${key}' is invalid: it is unknown`,
            );
        }
    }

    /** Stop applying until a row of an object type meets a condition, reporting why. */
    wait(message: string, object: ObjectType, condition: Condition): never {
        throw new DependencyWait(message, { object, condition });
    }

    /** Stop applying until the scope installs a package, or serves the stack's installations. */
    waitInstalled(message: string, packageId?: PackageId): never {
        const { object, condition } = this.#installed(packageId);

        return this.wait(message, object, condition);
    }

    /** Read what waiting for an installation waits for, from the store reading installations. */
    #installed(packageId?: PackageId): PlanWait {
        const installed = this.stack.options.installed;
        if (installed === undefined) {
            throw new TypeError("the stack waits for an installation, but its store reads none");
        }

        return installed(packageId);
    }

    /** Run a type's calls as a declaration's manager in the stack's transaction, in order. */
    mutate<const Calls extends readonly Call[]>(
        object: ObjectType,
        calls: Calls,
        name: string,
    ): Promise<ResultsOf<Calls>> {
        return this.stack.options.store.mutate(
            AccessContext.of(this.stack.options.declarer(object), this.now),
            { id: RequestId.create(this.stack.options.store.environment), calls },
            {
                transaction: this.transaction,
                scope: this.stack.scope,
                manager: { ...this.stack.manager, name },
            },
        );
    }

    /** Run a query as the stack's principal in its transaction. */
    query(call: Call): Promise<unknown> {
        return this.stack.options.store.query(this.caller, call, CallSite.store, {
            transaction: this.transaction,
        });
    }

    /** The caller the stack's calls run as: its principal, at the stack's time. */
    get caller(): AccessContext {
        return AccessContext.of(Caller.of(this.stack.as), this.now);
    }

    /** Open the release of a package the stack's scope runs, absent for one it runs none of. */
    async release(packageId: PackageId): Promise<BuildReader | undefined> {
        // require the store opening releases
        const { release } = this.stack.options.store;
        if (release === undefined) {
            throw new TypeError(
                `the stack opens the release of '${packageId}', but its store opens none`,
            );
        }

        return release(this.transaction.view(), this.stack.scope, packageId);
    }

    /** Write each object type's declarations and retire undeclared records. */
    async #apply(): Promise<Plan> {
        // write each type's resolved declarations in order, deferring each one that waits
        const steps: Step[] = [];
        const resolved = new Map<TypeDeclaration, ReadonlyMap<string, unknown>>();
        let waiting: DependencyWait | undefined;
        for (const declaration of this.stack.ordered) {
            try {
                // resolve each declaration, deferring the ones that wait
                const desired = new Map<string, unknown>();
                for (const [name, declared] of Object.entries(
                    StackPlan.#declarations(declaration, this.stack.document),
                )) {
                    const created = await StackPlan.#unlessWaiting(async () => {
                        const input = await this.resolveInput(declaration.object, name, declared);

                        return declaration.resolve
                            ? await declaration.resolve(name, input, this)
                            : input;
                    });
                    if (created.kind === "waiting") {
                        waiting ??= created.wait;
                        const deferred = this.#deferred.get(declaration.object) ?? new Set();
                        this.#deferred.set(declaration.object, deferred.add(name));
                    } else {
                        desired.set(name, created.value);
                    }
                }

                // write them
                resolved.set(declaration, desired);
                await this.#manage(declaration);
                steps.push(...(await this.#write(declaration, desired)));
            } catch (error) {
                // defer a type that waits itself, planning the types after it that do not need it
                if (error instanceof DependencyWait) {
                    waiting ??= error;
                    continue;
                }
                throw error;
            }
        }
        if (waiting !== undefined) {
            this.#waiting = waiting.wait;

            return { steps, deferred: waiting.message };
        }

        // plan the declarations of the types the stack installs and wait until the store serves them
        if (this.stack.installing.length > 0) {
            // defer the whole plan while an installation still waits for its build
            const installing = this.stack.installing.join(", ");
            const planned = await StackPlan.#unlessWaiting(() => this.#planInstalling());
            if (planned.kind === "waiting") {
                this.#waiting = planned.wait.wait;

                return { steps, deferred: planned.wait.message };
            }
            steps.push(...planned.value);
            this.#waiting = this.#installed();

            return { steps, deferred: `${installing} wait for the store to serve their types` };
        }

        // retire in reverse order, planning the types a controlled type follows until its deletions finished
        let blocking: string | undefined;
        let deferred: string | undefined;
        for (const declaration of this.stack.ordered.toReversed()) {
            const desired = found(resolved, declaration);
            const mode = blocking === undefined ? "apply" : "plan";
            const retired = await this.#retire(declaration, desired, mode);
            steps.push(...retired);

            // defer a retirement behind deletions in flight, or find the deletions this type waits on
            if (blocking !== undefined && retired.length > 0) {
                deferred = blocking;
            } else if (blocking === undefined) {
                const deleting = await this.#deleting(declaration);
                if (deleting.length > 0) {
                    blocking = `${declaration.object.collection} ${deleting.join(", ")} finish deleting first`;
                    this.#waiting = {
                        object: declaration.object,
                        condition: { scope: this.stack.scope, deletedAt: { isNotNull: true } },
                    };
                }
            }
        }
        if (deferred === undefined) {
            this.#waiting = undefined;
        }

        return deferred === undefined ? { steps } : { steps, deferred };
    }

    /** List a controlled type's records whose deletion its controller has yet to finish. */
    async #deleting(declaration: TypeDeclaration): Promise<string[]> {
        // leave a type whose deletion is done once requested
        if (!declaration.object.isControlled) {
            return [];
        }

        // list the records with a requested deletion
        const records = await this.#records(declaration);

        return [...records]
            .filter(([, row]) => {
                const values: Row = row;

                return Manager.isManaged(row) && values["deletedAt"] !== null;
            })
            .map(([name]) => name);
    }

    /** Plan creating the declarations of the types the stack installs. */
    async #planInstalling(): Promise<Step[]> {
        // read the types the applied declarations install, and the ones stacks declare by collection
        const installing = present(
            this.stack.options.installing,
            "the reader of the installed types",
        );
        const installed = await installing(this.transaction.view());
        const types = installed.types.filter((type) => type.declaration !== undefined);

        // plan each declaration of a collection one of them declares, waiting for an installation still without its build
        const steps: Step[] = [];
        for (const key of this.stack.installing) {
            const type = types.find((each) => each.collection === key);
            if (type === undefined && installed.isPending) {
                this.waitInstalled(`${key} wait for an installation's build`);
            } else if (type === undefined) {
                throw ObjectError.of("DECLARATION_BROKEN", `this server cannot apply '${key}'`);
            }
            for (const name of Object.keys(DECLARED.parse(this.stack.document[key]))) {
                steps.push(StackPlan.#creation(type.name, name));
            }
        }

        return steps;
    }

    /** Run a resolution, answering the wait it stops at instead of its value. */
    static async #unlessWaiting<Value>(
        resolve: () => Promise<Value>,
    ): Promise<
        | { readonly kind: "resolved"; readonly value: Value }
        | { readonly kind: "waiting"; readonly wait: DependencyWait }
    > {
        try {
            return { kind: "resolved", value: await resolve() };
        } catch (error) {
            if (error instanceof DependencyWait) {
                return { kind: "waiting", wait: error };
            }
            throw error;
        }
    }

    /** Select an object type's declaration by type or name. */
    #select(object: ObjectType | string): TypeDeclaration {
        const target = this.stack.ordered.find((entry) =>
            typeof object === "string" ? entry.object.name === object : entry.object.same(object),
        );
        if (!target && this.stack.installing.length > 0) {
            const plural = typeof object === "string" ? object : object.collection;
            this.waitInstalled(`${plural} wait for the store to serve the installed types`);
        } else if (!target) {
            const plural = typeof object === "string" ? object : object.collection;
            throw ObjectError.of("DECLARATION_BROKEN", `this server cannot apply '${plural}'`);
        }

        return target;
    }

    /** Read the manager's records of a type in the scope, detached ones too, by name. */
    async #records(declaration: TypeDeclaration): Promise<Map<string, Select<ManagedTable>>> {
        // read the records the manager declared, leaving out purged ones
        const table = declaration.object.table;
        const scopes = this.stack.options.isHome
            ? [this.stack.scope, await this.enclosing()]
            : [this.stack.scope];
        const rows = await this.transaction.read(table).findMany({
            where: {
                scope: { in: scopes },
                managerInstallationId: this.stack.manager.installationId,
                managerPackageId: this.stack.manager.packageId,
                ...("purgedAt" in table[TABLE].columns ? { purgedAt: { isNull: true } } : {}),
            },
        });

        // key each record by the name its manager declared it under
        return new Map(
            rows.map((row) => {
                if (row.managerName === null) {
                    throw new TypeError(
                        `${declaration.object.name} '${row.id}' has a manager but no name`,
                    );
                }

                return [row.managerName, row];
            }),
        );
    }

    /** Take over the records the document adopts of a type, and let go of the ones it releases. */
    async #manage(declaration: TypeDeclaration): Promise<void> {
        // read the type's adopted and released entries
        const { object } = declaration;
        const prefix = `${object.collection}/`;
        const adopted = Object.entries(ADOPTED.parse(this.stack.document["adopted"] ?? {})).filter(
            ([address]) => address.startsWith(prefix),
        );
        const released = RELEASED.parse(this.stack.document["released"] ?? []).filter((address) =>
            address.startsWith(prefix),
        );

        // leave a type with nothing adopted or released
        if (adopted.length === 0 && released.length === 0) {
            return;
        }

        // read the type's records and its declared names
        const existing = await this.#records(declaration);
        const declared = new Set(
            Object.keys(DECLARED.parse(this.stack.document[object.collection] ?? {})),
        );

        // adopt an unmanaged record under its declaration's name, once
        for (const [address, id] of adopted) {
            const name = address.slice(prefix.length);
            const manager = { ...this.stack.manager, name };
            const [row] = await this.transaction.read(object.table).findMany({
                where: { id: schema.anyIdentifier().parse(id), scope: this.stack.scope },
            });

            // refuse an unknown record, an undeclared name, a name of another record, or a record another declaration manages
            if (row === undefined) {
                throw ObjectError.of(
                    "DECLARATION_INVALID",
                    `${object.name} '${name}' is invalid: it adopts unknown '${id}'`,
                );
            } else if (!declared.has(name)) {
                throw ObjectError.of(
                    "DECLARATION_INVALID",
                    `${object.name} '${name}' is invalid: it adopts '${id}' but does not declare '${name}'`,
                );
            } else if (existing.has(name) && existing.get(name)?.id !== id) {
                throw ObjectError.of(
                    "DECLARATION_INVALID",
                    `${object.name} '${name}' is invalid: it already declares another record`,
                );
            } else if (Manager.isManaged(row) && !Manager.manages(row, manager)) {
                throw ObjectError.of(
                    "DECLARATION_INVALID",
                    `${object.name} '${id}' is invalid: another declaration manages it`,
                );
            }
            // adopt it unless already adopted
            else if (!Manager.isManaged(row)) {
                await this.#writeManager(object, row, {
                    ...Manager.values(manager),
                    detachedAt: null,
                });
            }
        }

        // release a managed record and leave it in place, refusing a declared one, as released ones stay listed
        for (const address of released) {
            const name = address.slice(prefix.length);
            const row = existing.get(name);
            if (declared.has(name)) {
                throw ObjectError.of(
                    "DECLARATION_INVALID",
                    `${object.name} '${name}' is invalid: it is both declared and released`,
                );
            } else if (row !== undefined) {
                await this.#writeManager(object, row, { ...Manager.values(null) });
            }
        }
    }

    /** Take the entries of a map at some keys, the keys a declaration owns that a record holds. */
    static #keysOf(existing: JsonValue, keys: readonly string[]): JsonObject {
        const held = JsonValue.object(existing ?? {});

        return Object.fromEntries(keys.flatMap((key) => (key in held ? [[key, held[key]]] : [])));
    }

    /** Take the entries of a map outside some keys, the keys other writers own. */
    static #keysOutside(existing: JsonValue | undefined, keys: readonly string[]): JsonObject {
        const owned = new Set(keys);

        return Object.fromEntries(
            Object.entries(JsonValue.object(existing ?? {})).filter(([key]) => !owned.has(key)),
        );
    }

    /** Read a record again after a call changed it. */
    async #reread(
        declaration: TypeDeclaration,
        row: Select<ManagedTable>,
    ): Promise<Select<ManagedTable>> {
        const [reread] = await this.transaction
            .read(declaration.object.table)
            .findMany({ where: { id: row.id, scope: row.scope } });

        return present(reread, `${declaration.object.name} ${row.id}`);
    }

    /** Write a record's manager columns at its next revision, as the stack's subject. */
    async #writeManager(object: ObjectType, row: Row, management: Row): Promise<void> {
        // stamp the next revision, and the time and author where the table records them
        const columns = object.table[TABLE].columns;
        const stamped = {
            ...management,
            revision: RecordedRow.parse(row).revision + 1,
            ...(Object.hasOwn(columns, "updatedAt") ? { updatedAt: this.now } : {}),
            ...(Object.hasOwn(columns, "updatedById")
                ? { updatedBy: Subject.object(this.stack.as) }
                : {}),
        };

        // write it
        const change = { table: object.table, before: row, after: { ...row, ...stamped } };
        await this.transaction.write(change);
    }

    /** Create missing records and update changed attached ones, through the type's verbs. */
    async #write(
        declaration: TypeDeclaration,
        desired: ReadonlyMap<string, unknown>,
    ): Promise<Step[]> {
        // write nothing for a type the stack declares nothing of
        if (desired.size === 0) {
            return [];
        }

        // create a missing record, or update a changed attached record against what the stack applied last
        const existing = await this.#records(declaration);
        const applied = StackPlan.#declarations(declaration, this.stack.options.applied);
        const steps: Step[] = [];
        for (const [name, resolved] of desired) {
            // read the declared input with the owner the stack supplies
            const input = JsonValue.object({
                ...DECLARED.parse(resolved),
                ...(await this.#supplied(declaration.object)),
            });
            const row = existing.get(name);
            if (row === undefined) {
                const scope = await this.#placed(declaration, name);
                steps.push(await this.#create(declaration, name, scope, input));
            }
            // leave a record detached from its declaration to whoever changes it
            else if (!Manager.isManaged(row)) {
                continue;
            }
            // update an attached record
            else {
                const last = JsonValue.object(JsonValue.of(DECLARED.parse(applied[name] ?? {})));
                steps.push(...(await this.#update(declaration, name, row, input, last)));
            }
        }

        return steps;
    }

    /** Read the owner a stack supplies a declaration: the scope enclosing the stack's. */
    async #supplied(object: ObjectType): Promise<JsonObject> {
        // supply nothing to a type without an owner
        const { ownerField } = object;
        if (ownerField === undefined) {
            return {};
        }
        const owner = await Scope.object(this.transaction.view(), await this.enclosing());

        return { [ownerField]: owner };
    }

    /** Create the record of a declaration missing one in its scope, as its manager. */
    async #create(
        declaration: TypeDeclaration,
        name: string,
        scope: string,
        input: JsonObject,
    ): Promise<Step> {
        // create it in its scope with its declarer as creator
        const { object } = declaration;
        const creator = ObjectType.creator(object, this.stack.options.declarer(object).subject);
        const created = { ...object.in(scope), ...input, ...creator };
        await this.mutate(object, [object.call("create", created)], name);

        return StackPlan.#creation(object.name, name);
    }

    /** Read the scope a declaration places its record in, the enclosing one from its home alone. */
    async #placed(declaration: TypeDeclaration, name: string): Promise<string> {
        // place it in the stack's scope by default
        const placement = StackPlan.#placements(declaration, this.stack.document).get(name);
        if (placement !== "enclosing") {
            return this.stack.scope;
        }
        // refuse the enclosing scope to a stack outside that scope's home
        else if (!this.stack.options.isHome) {
            throw ObjectError.of(
                "DECLARATION_INVALID",
                `${declaration.object.name} '${name}' is invalid: it is declared in the enclosing scope, which only its home's stack declares into`,
            );
        }

        return this.enclosing();
    }

    /** Read a record's declared fields: through the type's declared read, else its get. */
    async #declared(
        declaration: TypeDeclaration,
        row: Select<ManagedTable>,
    ): Promise<Readonly<Record<string, unknown>>> {
        const { object } = declaration;
        const declared =
            declaration.read === undefined
                ? await this.query(object.call("get", object.target(row)))
                : await declaration.read(row, this.transaction.view());

        return DECLARED.parse(declared);
    }

    /** Update an attached record whose declared fields changed, as a three-way merge. */
    async #update(
        declaration: TypeDeclaration,
        name: string,
        loaded: Select<ManagedTable>,
        input: JsonObject,
        last: JsonObject,
    ): Promise<Step[]> {
        // restore a deleted record and unarchive an archived one, reading it again after
        const { object } = declaration;
        const values: Row = loaded;
        const isDeleted = "deletedAt" in values && values["deletedAt"] !== null;
        const isArchived =
            object.lifecycle.archivable !== undefined && values["archivedAt"] !== null;
        if (isDeleted) {
            await this.mutate(object, [object.call("restore", object.target(loaded))], name);
        }
        if (isArchived) {
            await this.mutate(object, [object.call("unarchive", object.target(loaded))], name);
        }
        const row = isDeleted || isArchived ? await this.#reread(declaration, loaded) : loaded;

        // compare the declared fields with the record as its declaration reads it, leaving the detached ones
        const current = await this.#declared(declaration, row);
        const created = new Set(Object.keys(InputSchema.fields(object.input("create")).shape));
        const detached = new Set(row.detachedFields);
        const compared = new Set(
            [
                ...Object.keys(input),
                ...Object.keys(last).filter(
                    (field) => created.has(field) && !object.supplied.includes(field),
                ),
            ].filter((field) => !detached.has(field)),
        );
        const table = object.table[TABLE];
        const defaults = table.defaults({});
        const fields: Record<string, { before: JsonValue; after: JsonValue }> = {};
        const owned = [
            ...Object.keys(JsonValue.object(input[LABELS_FIELD] ?? {})),
            ...Object.keys(JsonValue.object(last[LABELS_FIELD] ?? {})),
        ];

        // read the declared fields as the record stores them, each reference whole in its scope
        const declared = table.record(table.row({ ...input, scope: row.scope }));
        for (const field of compared) {
            // compare each field written now or last, a field the record leaves out as null and one the document leaves out at its default
            const existing = JsonValue.of(current[field] ?? null);
            const after = JsonValue.of(declared[field] ?? defaults[field] ?? null);

            // compare only the labels the declaration sets now or set last, as it owns those keys alone (server-side apply)
            const before = field === LABELS_FIELD ? StackPlan.#keysOf(existing, owned) : existing;
            if (canonicalize(before) !== canonicalize(after)) {
                fields[field] = { before, after };
            }
        }
        if (Object.keys(fields).length === 0 && !isDeleted && !isArchived) {
            return [];
        }

        // refuse changing a field the declaration sets once
        const fixed = Object.keys(fields).find((field) =>
            (declaration.immutable ?? []).some((column) => column === field),
        );
        if (fixed !== undefined) {
            throw ObjectError.of(
                "DECLARATION_INVALID",
                `${object.name} '${name}' is invalid: it cannot change '${fixed}' from applied '${canonicalize(fields[fixed]?.before ?? null)}' to declared '${canonicalize(fields[fixed]?.after ?? null)}'`,
            );
        }

        // replace a record whose type does not update a changed field: release and retire it, then declare anew
        const updatable =
            "update" in object.methods ? InputSchema.fields(object.input("update")).shape : {};
        const target = Address.join(object.name, name);
        if (Object.keys(fields).some((field) => !(field in updatable))) {
            const released = { ...row, ...Manager.values(null) };
            await this.#writeManager(object, row, { ...Manager.values(null) });
            await this.#retireRecord(declaration, name, released, "apply");
            await this.#create(declaration, name, row.scope, input);

            // replace destructively unless the type archives or retains what it retires
            const risk = declaration.retire === undefined ? "destructive" : "safe";

            return [{ action: "replace", target, risk, detail: "replace", fields }];
        }

        // update the changed fields as the record's manager, its declared labels beside the others' keys
        const changed = Object.fromEntries(
            Object.entries(fields).map(([field, value]) => [
                field,
                field === LABELS_FIELD
                    ? {
                          ...StackPlan.#keysOutside(JsonValue.of(current[field] ?? null), owned),
                          ...JsonValue.object(value.after),
                      }
                    : value.after,
            ]),
        );
        if (Object.keys(changed).length > 0) {
            await this.mutate(
                object,
                [object.call("update", { ...object.target(row), ...changed })],
                name,
            );
        }

        // list the restore and the update of the changed fields
        const restored: Step = {
            action: "restore",
            target,
            risk: "safe",
            detail: "restore",
            fields: {
                deletedAt: {
                    before: StackPlan.#jsonOf(object.table, "deletedAt", values["deletedAt"]),
                    after: null,
                },
            },
        };
        const unarchived: Step = {
            action: "update",
            target,
            risk: "safe",
            detail: "unarchive",
            fields: {
                archivedAt: {
                    before: StackPlan.#jsonOf(object.table, "archivedAt", values["archivedAt"]),
                    after: null,
                },
            },
        };
        const updated: Step = {
            action: "update",
            target,
            risk: "safe",
            detail: "change declared fields",
            fields,
        };

        return [
            ...(isDeleted ? [restored] : []),
            ...(isArchived ? [unarchived] : []),
            ...(Object.keys(changed).length > 0 ? [updated] : []),
        ];
    }

    /** Allow the stack's principal in its scope in the stack's transaction, for access writes. */
    authorization(): Promise<Authorization> {
        return this.stack.options.store.authorizeHere(
            this.transaction,
            this.stack.scope,
            this.caller,
        );
    }

    /** Retire the attached records the manager no longer declares, as the type retires them. */
    async #retire(
        declaration: TypeDeclaration,
        desired: ReadonlyMap<string, unknown>,
        mode: "apply" | "plan",
    ): Promise<Step[]> {
        // retire each undeclared record, or plan its retirement alone
        const steps: Step[] = [];
        for (const [name, row] of await this.#records(declaration)) {
            if (Manager.isManaged(row) && !desired.has(name)) {
                steps.push(...(await this.#retireRecord(declaration, name, row, mode)));
            }
        }

        return steps;
    }

    /** Retire one record as its type retires records, or plan it alone. */
    async #retireRecord(
        declaration: TypeDeclaration,
        name: string,
        row: Select<ManagedTable>,
        mode: "apply" | "plan",
    ): Promise<Step[]> {
        // skip a retained record, and one already retiring
        const { retire, object } = declaration;
        const values: Row = row;
        const isDeletable = "deletedAt" in object.table[TABLE].columns;
        if (
            retire === "retained" ||
            (isDeletable && values["deletedAt"] !== null) ||
            (retire === "archived" && values["archivedAt"] !== null)
        ) {
            return [];
        }
        const target = Address.join(object.name, name);

        // archive the record, retained for what refers to it
        if (retire === "archived") {
            if (mode === "apply") {
                await this.mutate(object, [object.call("archive", object.target(row))], name);
            }

            return [{ action: "update", target, risk: "safe", detail: "archive" }];
        }
        // delete it through its type
        else {
            if (mode === "apply") {
                await this.mutate(object, [object.call("delete", object.target(row))], name);
            }

            return [{ action: "delete", target, risk: "destructive", detail: "retire" }];
        }
    }

    /** Plan creating a declared record of a type under its declared name. */
    static #creation(type: string, name: string): Step {
        return {
            action: "create",
            target: Address.join(type, name),
            risk: "safe",
            detail: "declare",
        };
    }

    /** Read an object type's declarations from a document, parsed by its declaration schema. */
    static #declarations(
        declaration: TypeDeclaration,
        document: JsonObject,
    ): Readonly<Record<string, unknown>> {
        // parse each entry of the type's collection with its declaration schema
        const { object } = declaration;
        const declarationSchema = object.lifecycle.declarationSchema;
        const entries = Object.entries(DECLARED.parse(document[object.collection] ?? {}));

        return Object.fromEntries(
            entries.map(([name, value]) => {
                const { scope: _scope, ...declared } = DECLARED.parse(value);

                return [name, declarationSchema ? declarationSchema.parse(declared) : declared];
            }),
        );
    }

    /** Read the scope each declaration of a type places its record in. */
    static #placements(
        declaration: TypeDeclaration,
        document: JsonObject,
    ): ReadonlyMap<string, StackScope> {
        const entries = Object.entries(
            DECLARED.parse(document[declaration.object.collection] ?? {}),
        );

        return new Map(
            entries.map(([name, value]) => [
                name,
                schema.enum(STACK_SCOPES).default("self").parse(DECLARED.parse(value)["scope"]),
            ]),
        );
    }

    /** Write a column value in its JSON form, null for a missing one. */
    static #jsonOf(table: Table, column: string, value: ColumnValue | undefined): JsonValue {
        return value === undefined || value === null
            ? null
            : table[TABLE].column(column).definition.toJson(value);
    }

    /** Apply the planned steps unchanged, refusing a plan another commit made stale. */
    async apply(): Promise<void> {
        await this.transaction.commit();
    }
}

/** Stop applying until a row of an object type meets a condition. */
class DependencyWait extends Error {
    /** The row waited for. */
    readonly wait: PlanWait;

    /** Store the report and the row waited for. */
    constructor(message: string, wait: PlanWait) {
        super(message);
        this.wait = wait;
    }
}

/** A stack's declarations in dependency order, and the entries left to the types it installs. */
interface DeclarationOrder {
    /** The declared object types in dependency order. */
    readonly ordered: readonly TypeDeclaration[];
    /** The document's collections no served type declares. */
    readonly installing: readonly string[];
}
