import {
    installation,
    ObjectBindingKind,
    Binding,
    Database,
    database,
    Deployment,
    deployment,
    Installation,
    installationRevision,
    type InstallationRevision,
    type ResourceRequirement,
    databaseState,
} from "@destack/installation/object";
import { Space, space } from "@destack/account/object";
import { MAIN_DATABASE } from "@destack/installation/declare";
import {
    type BindingKind,
    type BindingSelection,
    CONSUMER,
    type MethodCall,
    ObjectController,
    type ObjectServer,
    type ObjectType,
    Provisioned,
    type Resource,
    ResourceState,
    type ResourceType,
} from "@destack/object";
import { AccessContext, accessRelationship, Caller, principal } from "@destack/access";
import { and, type Condition, eq, type Row, Table, TABLE, DatabaseState } from "@destack/db";
import {
    type Controller,
    type DatabaseConnection,
    DatabaseHandle,
    type Snapshot,
    type Watch,
} from "@destack/db/database";
import { PackageId, Kind, type Provisioning } from "@destack/package";
import { type ObjectReference, RequestId } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import {
    type ObjectStore,
    type PlanWait,
    ResourceController,
    Stack,
    StackPlan,
} from "@destack/object/server";
import {
    canonicalize,
    Digest,
    type Identifier,
    type JsonObject,
    present,
    schema,
} from "@destack/schema";
import { InstallationError } from "@destack/installation/error";

/** A resource kind bindings target, whose providers provision its objects. */
export interface ResourceBindingKind extends BindingKind<ResourceType<typeof space>> {
    /** The resource kind the objects are. */
    readonly kind: Kind<schema.Schema, Provisioning>;
    /** Read the record an installation's own requirement declares, as its type's declaration. */
    readonly declare: (requirement: ResourceRequirement, installation: string) => JsonObject;
}

/** Resource kinds as bindings target them. */
export const ResourceBindingKind = {
    /** Bind resources of one kind, at their generation or a binding's pinned version. */
    of(
        kind: Kind<schema.Schema, Provisioning>,
        object: ResourceType<typeof space>,
    ): ResourceBindingKind {
        return {
            object,
            kind,
            used: [object],
            version: (target, pin) => pin ?? target.generation,
            uses: async (bound) => [object.reference(bound.scope, bound.target)],
            declare: (requirement, installationName) => ({
                name: `${installationName}.${requirement.name}`,
                definitionPackageId: requirement.package.id,
                definitionVersion: requirement.package.version,
                definitionName: requirement.name,
                spec: requirement.spec,
            }),
        };
    },
};

/** Bind declarations to objects of each bindable kind, and capture what deployments run with. */
export class Binder {
    /** The bindable kinds. */
    readonly #kinds: readonly BindingKind[];
    /** The bindable resource kinds, by their kind's name. */
    readonly #resources: ReadonlyMap<string, ResourceBindingKind>;
    /** The kinds packages serve, by their declaration kind. */
    readonly #objects: ReadonlyMap<string, ObjectBindingKind>;
    /** The state of the tables every space's main database replicates. */
    readonly #replicated: DatabaseState | undefined;
    /** The blob digest of the replicated state, written once per binder. */
    #replicatedDigest: Promise<Digest> | undefined;
    /** The table cache versions of the last completed specify pass, by scope. */
    readonly #specifiedVersions = new Map<string, readonly number[]>();
    /** The cached managed-row index and retained/planned flags per scope and declarable table. */
    readonly #tableState = new Map<
        string,
        {
            readonly database: DatabaseConnection;
            readonly version: number;
            readonly managed: ReadonlyMap<string, ReadonlySet<PackageId>>;
            readonly hasRetained: boolean;
            readonly hasPlanned: boolean;
        }
    >();
    /** The tables every space's main database replicates. */
    readonly #replicatedTables: readonly Table[];

    /** Index the kinds a machine serves, and describe the tables every main database replicates. */
    constructor(
        resources: readonly ResourceBindingKind[],
        objects: readonly ObjectBindingKind[],
        replicated: readonly Table[],
    ) {
        // describe the replicated tables as one state of the main database, none without any
        const names = new Set(replicated.map((table) => table[TABLE].sqlName));
        this.#replicatedTables = replicated;
        this.#replicated =
            replicated.length === 0
                ? undefined
                : DatabaseState.of(replicated, { replicated: names });

        // index the kinds by resource kind and by declaration kind
        this.#kinds = [...resources, ...objects];
        this.#resources = new Map(
            resources.map((each) => [Kind.key(each.kind.packageId, each.kind.name), each]),
        );
        this.#objects = new Map(
            objects.map((each) => [Kind.key(each.kind.packageId, each.kind.name), each]),
        );
    }

    /** List the kinds packages serve to workloads, such as secrets. */
    objects(): readonly ObjectBindingKind[] {
        return [...this.#objects.values()];
    }

    /** List the resource types, such as databases. */
    resources(): readonly ResourceType<typeof space>[] {
        return [...this.#resources.values()].map((each) => each.object);
    }

    /** Purge the tables of a package from a database. */
    databases(): ObjectServer<typeof database> {
        return {
            methods: {
                purge: async (context) => {
                    // read the database's states
                    const { target, input } = context;
                    const { packageId } = input;
                    const { blobs } = context.execution.store;
                    const desired = await ResourceState.read(context, database, target);
                    const needed = desired.filter((state) => state.phase !== "retained");
                    const retained = desired.filter((state) => state.phase === "retained");

                    // retain the other packages' old tables
                    const old = await Promise.all(
                        retained.map((state) => blobs.readJson(state.state, DatabaseState)),
                    );
                    const other = (dialect: "sqlite" | "postgresql") =>
                        old.flatMap((state) =>
                            state.tables[dialect].filter((each) => each.package.id !== packageId),
                        );
                    const left = {
                        tables: { sqlite: other("sqlite"), postgresql: other("postgresql") },
                    };
                    const isLeft =
                        left.tables.sqlite.length > 0 || left.tables.postgresql.length > 0;
                    const digest = isLeft ? await blobs.writeJson(left) : undefined;

                    // replace the retained state
                    const resource = database.reference(context.scope, target.id);
                    await context.mutate(context.self, [
                        ...retained
                            .filter((state) => state.state !== digest)
                            .map((state) =>
                                databaseState.call("delete", databaseState.target(state)),
                            ),
                        ...(digest === undefined || retained.some((state) => state.state === digest)
                            ? []
                            : [
                                  databaseState.call("create", {
                                      ...databaseState.in(context.scope),
                                      resource,
                                      state: digest,
                                      phase: "retained",
                                  }),
                              ]),
                    ]);

                    // drop the package's old data at commit
                    const states = await Promise.all(
                        [
                            ...ResourceState.applied(needed),
                            ...(digest === undefined ? [] : [digest]),
                        ].map((each) => blobs.readJson(each, DatabaseState)),
                    );
                    Binder.#migrateAtCommit(context, target.id, states, [packageId]);

                    return target;
                },
            },
        };
    }

    /** List the object types bindings target. */
    targets(): readonly ObjectType[] {
        return this.#kinds.map((kind) => kind.object);
    }

    /** Watch the logged fields of bound types and their states, apart from installations. */
    watches(): Watch[] {
        return this.targets()
            .filter((object) => !object.same(installation))
            .flatMap((object) => Provisioned.types(object))
            .map((object) => ({
                table: object.table,
                fields: Object.keys(object.table[TABLE].logged),
            }));
    }

    /** Report whether a target is an object of a kind the binder binds on this machine. */
    isBindable(target: string): boolean {
        return this.#kinds.some((kind) => kind.object.identifies(target));
    }

    /** Report whether a declaration binds: every resource, and another kind by its identity. */
    binds(declaration: {
        readonly kind: string;
        readonly kindPackageId: string;
        readonly provisioned?: true;
    }): boolean {
        return (
            declaration.provisioned === true ||
            this.#kinds.some((each) => each.kind.has(declaration))
        );
    }

    /** List the kinds of requirements no provider here serves yet, which wait for one. */
    unprovided(requirements: readonly ResourceRequirement[]): string[] {
        const kinds = requirements
            .filter(
                (requirement) =>
                    !this.#resources.has(Binder.#key(requirement)) &&
                    !this.#objects.has(Binder.#key(requirement)),
            )
            .map((requirement) => requirement.kind);

        return [...new Set(kinds)];
    }

    /** Bind each requirement to its installation's selected target, else to its declared record. */
    async bind(
        context: MethodCall,
        target: Installation,
        requirements: readonly ResourceRequirement[],
        running: readonly ResourceRequirement[],
    ): Promise<Binding[]> {
        // bind each requirement the installation selects a target for, at the target's version unless pinned
        const bound: Binding[] = [];
        const set = (requirement: ResourceRequirement, selection: BindingSelection) => {
            const selected = selection.target;
            bound.push({
                packageId: requirement.package.id,
                name: requirement.name,
                target: Binder.#targetOf(selected),
                targetSpaceId: Binder.#spaceOf(selected),
                version: selection.version ?? null,
            });
        };
        for (const requirement of requirements) {
            const declared = target.bindings[requirement.package.id]?.[requirement.name];
            if (declared !== undefined) {
                set(requirement, await this.#select(context, target, requirement, declared));
            }
        }

        // refuse an external kind's requirement nothing binds, as only the stack or the installing person supplies one
        const isUnselected = (requirement: ResourceRequirement) =>
            target.bindings[requirement.package.id]?.[requirement.name] === undefined;
        const unbound = requirements.find(
            (each) =>
                this.#resources.get(Binder.#key(each))?.kind.provisioned.management ===
                    "external" && isUnselected(each),
        );
        if (unbound !== undefined) {
            throw InstallationError.of(
                "RESOURCE_BLOCKED",
                `cannot install '${unbound.package.name}': needs ${unbound.kind} '${unbound.name}', so bind one at install`,
            );
        }

        // declare the installation's own targets, then bind each to its managed record at its version
        await this.declare(context, target, { requirements, running }, bound);
        for (const requirement of requirements.filter((each) => this.#isOwned(target, each))) {
            const row = await this.#managed(context, target, requirement);
            if (row !== undefined) {
                const selection = {
                    target: { type: requirement.kind, id: schema.anyIdentifier().parse(row.id) },
                };
                set(requirement, await this.#select(context, target, requirement, selection));
            }
        }

        // order them by package and name, as the revision's digest covers them
        return bound.toSorted((left, right) =>
            `${left.packageId} ${left.name}`.localeCompare(`${right.packageId} ${right.name}`),
        );
    }

    /** Resolve a requirement to its selected target, at that target's version unless pinned. */
    async #select(
        context: MethodCall,
        target: Installation,
        requirement: ResourceRequirement,
        declared: BindingSelection,
    ): Promise<BindingSelection> {
        // bind another space's installation by its name, unpinned
        const selected = declared.target;
        if ("spaceId" in selected) {
            return { target: selected };
        }
        // require the record here, and take its version unless the selection pins one
        else if ("id" in selected) {
            const kind = Binder.#kind(selected.id, this.#kinds);
            const row = await context
                .read(kind.object.table)
                .findFirst({ where: { id: selected.id, scope: target.scope } });
            if (row === undefined) {
                throw InstallationError.of(
                    "DEFINITION_INVALID",
                    `binding '${requirement.name}' of '${target.name}' is invalid: targets unknown ${kind.object.name} '${selected.id}'`,
                );
            }
            const version = kind.version(row, declared.version ?? null);

            return { target: selected, ...(version === null ? {} : { version }) };
        }
        throw InstallationError.of(
            "DEFINITION_INVALID",
            `binding '${requirement.name}' of '${target.name}' is invalid: selects an unresolved target`,
        );
    }

    /** Report whether a revision's bindings are those bind gives the installation now. */
    async isCurrent(
        reader: Pick<Snapshot, "read">,
        target: Installation,
        revision: InstallationRevision,
        declarations: readonly {
            readonly name: string;
            readonly kind: string;
            readonly kindPackageId: string;
            readonly provisioned?: true;
        }[],
    ): Promise<boolean> {
        // require each of the build's own declarations the binder binds bound, as bind binds every one it owns
        const { bindings, packageId } = target;
        const declared = declarations.filter((each) => this.binds(each));
        const isEachBound = declared.every((declaration) =>
            revision.bindings.some(
                (entry) => entry.packageId === packageId && entry.name === declaration.name,
            ),
        );
        if (!isEachBound) {
            return false;
        }

        // require each selected binding bound to the target it selects, none selected since the revision
        const selected = Object.entries(bindings).flatMap(([selectedPackage, names]) =>
            Object.entries(names).map(([name, selection]) => ({
                selectedPackage,
                name,
                selection,
            })),
        );
        const isSelectedBound = selected.every(({ selectedPackage, name, selection }) =>
            revision.bindings.some(
                (entry) =>
                    entry.packageId === selectedPackage &&
                    entry.name === name &&
                    entry.target === Binder.#targetOf(selection.target) &&
                    entry.targetSpaceId === Binder.#spaceOf(selection.target),
            ),
        );
        if (!isSelectedBound) {
            return false;
        }

        // require each other binding to target the record the installation still manages under its name
        for (const entry of revision.bindings) {
            if (bindings[entry.packageId]?.[entry.name] === undefined) {
                const kind = Binder.#kind(entry.target, this.#kinds);
                const [row] = await reader.read(Binder.#declarable(kind.object).table).findMany({
                    where: {
                        ...Binder.#managedBy(
                            target,
                            schema.identifier("package").parse(entry.packageId),
                        ),
                        managerName: entry.name,
                    },
                });
                if (row?.id !== entry.target) {
                    return false;
                }
            }
        }

        // require each local target at the version the revision bound
        return !(await this.isOutdated(reader, target, revision));
    }

    /** Report whether a bound target here moved past the version a revision runs it at. */
    async isOutdated(
        reader: Pick<Snapshot, "read">,
        target: Installation,
        revision: InstallationRevision,
    ): Promise<boolean> {
        // read each local target, and compare its version at the selection's pin
        for (const entry of revision.bindings.filter((each) => each.targetSpaceId === null)) {
            const kind = Binder.#kind(entry.target, this.#kinds);
            const row = await reader
                .read(kind.object.table)
                .findFirst({ where: { id: schema.anyIdentifier().parse(entry.target) } });
            const pinned = target.bindings[entry.packageId]?.[entry.name]?.version;
            if (row === undefined || kind.version(row, pinned ?? null) !== entry.version) {
                return true;
            }
        }

        return false;
    }

    /** Declare the installation's own and running targets, answering a deferred one's wait. */
    async declare(
        context: MethodCall,
        target: Installation,
        declared: {
            readonly requirements: readonly ResourceRequirement[];
            readonly running: readonly ResourceRequirement[];
        },
        bindings: readonly Binding[],
    ): Promise<PlanWait | undefined> {
        // keep what a live deployment still runs beside the build's own requirements
        const owned = declared.requirements.filter((requirement) =>
            this.#isOwned(target, requirement),
        );
        const kept = declared.running.filter(
            (requirement) =>
                this.#isOwned(target, requirement) &&
                !owned.some(
                    (each) =>
                        each.package.id === requirement.package.id &&
                        each.name === requirement.name,
                ),
        );

        return await this.#declare(context, target, [...owned, ...kept], bindings);
    }

    /** Report whether a requirement is the installation's own: a declarable kind nothing binds. */
    #isOwned(target: Installation, requirement: ResourceRequirement): boolean {
        // leave an external kind's requirement to the stack or the person who supplies it
        const resource = this.#resources.get(Binder.#key(requirement));
        const isDeclarable =
            resource === undefined
                ? this.#objects.has(Binder.#key(requirement))
                : resource.kind.provisioned.management !== "external";
        const isSelected =
            target.bindings[requirement.package.id]?.[requirement.name] !== undefined;

        return isDeclarable && !isSelected;
    }

    /** Retire a removed installation's records: its own kinds' while it runs, then the others. */
    async retire(
        context: MethodCall,
        target: Installation,
        kept: readonly ResourceRequirement[],
        bindings: readonly Binding[],
    ): Promise<void> {
        // keep declaring the requirements of other packages' kinds, which their consumers stop using first
        const others = kept.filter(
            (requirement) =>
                this.#isOwned(target, requirement) &&
                this.#bindingKind(requirement).object.package.id !== target.packageId,
        );
        await this.#declare(context, target, others, bindings);
    }

    /** Read the bindable kind of a requirement's kind. */
    #bindingKind(requirement: ResourceRequirement): BindingKind {
        return present(
            this.#resources.get(Binder.#key(requirement)) ??
                this.#objects.get(Binder.#key(requirement)),
            `the bindable kind ${requirement.kind}`,
        );
    }

    /** Read the key of a requirement's kind: its package and name. */
    static #key(requirement: ResourceRequirement): string {
        return Kind.key(requirement.kindPackageId, requirement.kind);
    }

    /** Report whether a removed installation still manages records its own code finalizes. */
    async isFinalizing(context: MethodCall, target: Installation): Promise<boolean> {
        const own = this.targets().filter((object) => object.package.id === target.packageId);
        for (const object of own) {
            const [row] = await context.read(Binder.#declarable(object).table).findMany({
                where: { scope: target.scope, managerInstallationId: target.id },
            });
            if (row !== undefined) {
                return true;
            }
        }

        return false;
    }

    /** Let go of the retired records a removed installation still manages, which types keep. */
    async disown(context: MethodCall, target: Installation): Promise<void> {
        // release each managed record by its declared name, one document per declaring package
        for (const [packageId, types] of await this.#managers(context, target)) {
            const released = [];
            for (const type of types) {
                const object = Binder.#declarable(type);
                const rows = await context.read(object.table).findMany({
                    where: Binder.#managedBy(target, packageId),
                });
                for (const row of rows) {
                    released.push(`${object.collection}/${String(row.managerName)}`);
                }
            }
            await this.#apply(context, target, packageId, { released }, [...types]);
        }
    }

    /** Declare an installation's own targets as their manager, one document per package. */
    async #declare(
        context: MethodCall,
        target: Installation,
        requirements: readonly ResourceRequirement[],
        bindings: readonly Binding[],
    ): Promise<PlanWait | undefined> {
        // read managed types for an installation that has revised or deployed before
        const isFresh = target.current === null && target.desired === null;
        const managed = isFresh
            ? new Map<PackageId, Set<ObjectType>>()
            : await this.#managers(context, target);
        const packages = new Set([
            ...requirements.map((requirement) => requirement.package.id),
            ...managed.keys(),
        ]);
        let waiting: PlanWait | undefined;
        for (const packageId of packages) {
            // declare each requirement's record in its type's collection, adopting a retained one of the same declaration
            const document: Record<string, Record<string, JsonObject>> = {};
            const adopted: Record<string, string> = {};
            const declaredTypes = new Set<ObjectType>();
            for (const requirement of requirements.filter(
                (each) => each.package.id === packageId,
            )) {
                const declared = this.#declaration(requirement, target, bindings);
                if (declared !== undefined) {
                    const { collection } = declared.object;
                    declaredTypes.add(declared.object);
                    document[collection] = {
                        ...document[collection],
                        [requirement.name]: declared.input,
                    };
                    const retained = await this.#retained(context, target, requirement);
                    if (retained !== undefined) {
                        adopted[`${collection}/${requirement.name}`] = retained;
                    }
                }
            }
            const objects = this.#types(declaredTypes, managed.get(packageId));
            if (objects.length > 0) {
                waiting ??= await this.#apply(
                    context,
                    target,
                    packageId,
                    { ...document, adopted },
                    objects,
                );
            }
        }

        return waiting;
    }

    /** Collect the bindable types a document declares or manages, plus any they reference. */
    #types(
        declared: ReadonlySet<ObjectType>,
        existing: ReadonlySet<ObjectType> | undefined,
    ): readonly ObjectType[] {
        // seed with declared and currently managed types
        const selected = new Set<ObjectType>([...declared, ...(existing ?? [])]);
        const targets = this.targets();

        // close over bindable stack targets and ordering dependencies
        for (const type of selected) {
            for (const reference of Object.values(type.stackTargets)) {
                if (reference !== "object" && reference !== "subject") {
                    const bindable = targets.find((each) => each.same(reference));
                    if (bindable !== undefined) {
                        selected.add(bindable);
                    }
                }
            }

            // include any bindable type listed in declaration ordering
            const after = type.declaration?.after;
            if (after !== undefined && after !== "every") {
                for (const dependency of after) {
                    const bindable = targets.find((each) => each.same(dependency));
                    if (bindable !== undefined) {
                        selected.add(bindable);
                    }
                }
            }
        }

        return [...selected];
    }

    /** Read the record a requirement declares and its type, none while a binding is missing. */
    #declaration(
        requirement: ResourceRequirement,
        target: Installation,
        bindings: readonly Binding[],
    ): { readonly object: ObjectType; readonly input: JsonObject } | undefined {
        // declare a resource under the installation's name
        const resource = this.#resources.get(Binder.#key(requirement));
        if (resource !== undefined) {
            return {
                object: resource.object,
                input: resource.declare(requirement, target.name),
            };
        }

        // declare another kind's record once the bindings it needs exist
        const bindable = present(
            this.#objects.get(Binder.#key(requirement)),
            `the object kind ${requirement.kind}`,
        );
        const input = bindable.declare(requirement, bindings);

        return input === undefined ? undefined : { object: bindable.object, input };
    }

    /** Apply an installation's document of one package's declarations in the call's transaction. */
    async #apply(
        context: MethodCall,
        target: Installation,
        packageId: PackageId,
        document: JsonObject,
        objects: readonly ObjectType[],
    ): Promise<PlanWait | undefined> {
        // plan the document as the installation's stack, answering what it defers
        const { store, transaction } = context.execution;
        const stack = new Stack({
            database: store.database,
            objects,
            manager: { installationId: target.id, packageId },
            as: store.principal,
            declarer: (object) => Binder.#caller(context, target, object),
            scope: target.scope,
            document,
            applied: {},
            store,
            ...(store.directory === undefined ? {} : { directory: store.directory }),
        });
        const planned = await StackPlan.open(stack, context.now, transaction);

        return planned.waiting;
    }

    /** List the resource types in a space that may have a pending approval plan. */
    async plannedResources(
        context: MethodCall,
        scope: string,
    ): Promise<ResourceType<typeof space>[]> {
        const planned: ResourceType<typeof space>[] = [];
        for (const resource of this.resources()) {
            const cached = await this.#readTableState(context, scope, resource);
            if (cached === undefined || cached.hasPlanned) {
                planned.push(resource);
            }
        }

        return planned;
    }

    /** Read the managed-row index, retained flag and planned flag for a declarable table. */
    async #readTableState(
        context: MethodCall,
        scope: string,
        type: ObjectType,
    ): Promise<
        | {
              readonly managed: ReadonlyMap<string, ReadonlySet<PackageId>>;
              readonly hasRetained: boolean;
              readonly hasPlanned: boolean;
          }
        | undefined
    > {
        // bypass the cache when the table has uncommitted writes in this transaction or is unversioned
        const table = Binder.#declarable(type).table;
        const tableName = table[TABLE].sqlName;
        if (context.transaction.changes.writtenRows(table).size > 0) {
            return undefined;
        }
        const connection = context.execution.store.database;
        const [version] = connection.cacheVersions([tableName]) ?? [];
        if (version === undefined) {
            return undefined;
        }

        // reuse the cached per-scope index while the database and table commit version match
        const key = `${scope}\0${tableName}`;
        const existing = this.#tableState.get(key);
        if (existing?.database === connection && existing.version === version) {
            return existing;
        }

        // scan the scope's rows once per table commit to index managers, retained and planned records
        const rows = await connection.snapshot().read(table).findMany({ where: { scope } });
        const managed = new Map<string, Set<PackageId>>();
        let hasRetained = false;
        let hasPlanned = false;
        for (const row of rows) {
            if (row.managerInstallationId !== null && row.managerPackageId !== null) {
                const packageId = PackageId.parse(row.managerPackageId);
                const set = managed.get(row.managerInstallationId) ?? new Set<PackageId>();
                set.add(packageId);
                managed.set(row.managerInstallationId, set);
            }
            if (
                row.managerInstallationId === null &&
                "deletedAt" in row &&
                row.deletedAt !== null
            ) {
                hasRetained = true;
            }
            if ("plan" in row && row.plan !== null) {
                hasPlanned = true;
            }
        }
        const entry = { database: connection, version, managed, hasRetained, hasPlanned };
        this.#tableState.set(key, entry);

        return entry;
    }

    /** List the packages and object types whose records an installation manages. */
    async #managers(
        context: MethodCall,
        target: Installation,
    ): Promise<Map<PackageId, Set<ObjectType>>> {
        const packages = new Map<PackageId, Set<ObjectType>>();
        for (const type of this.targets()) {
            const cached = await this.#readTableState(context, target.scope, type);
            if (cached !== undefined) {
                for (const packageId of cached.managed.get(target.id) ?? []) {
                    const types = packages.get(packageId) ?? new Set<ObjectType>();
                    types.add(type);
                    packages.set(packageId, types);
                }
                continue;
            }
            const rows = await context.read(Binder.#declarable(type).table).findMany({
                where: { scope: target.scope, managerInstallationId: target.id },
            });
            for (const row of rows) {
                const packageId = PackageId.parse(row.managerPackageId);
                const types = packages.get(packageId) ?? new Set<ObjectType>();
                types.add(type);
                packages.set(packageId, types);
            }
        }

        return packages;
    }

    /** Find the record an installation manages for a requirement, absent while it waits. */
    async #managed(
        context: MethodCall,
        target: Installation,
        requirement: ResourceRequirement,
    ): Promise<{ readonly id: string } | undefined> {
        const kind = this.#bindingKind(requirement);
        const [row] = await context.read(Binder.#declarable(kind.object).table).findMany({
            where: {
                ...Binder.#managedBy(target, requirement.package.id),
                managerName: requirement.name,
            },
        });

        return row;
    }

    /** Find a retained, unmanaged resource of a requirement's declaration, to adopt again. */
    async #retained(
        context: MethodCall,
        target: Installation,
        requirement: ResourceRequirement,
    ): Promise<string | undefined> {
        // look for the retained resource of the installation's name only
        const kind = this.#resources.get(Binder.#key(requirement));
        if (kind === undefined) {
            return undefined;
        }
        const scope = Installation.space(target);
        const cached = await this.#readTableState(context, scope, kind.object);
        if (cached !== undefined && !cached.hasRetained) {
            return undefined;
        }
        const [named] = await context.read(kind.object.table).findMany({
            where: {
                scope,
                name: `${target.name}.${requirement.name}`,
            },
        });

        // adopt one of the same package's declaration, deleted with its content retained and unmanaged
        const isAdoptable =
            named !== undefined &&
            named.deletedAt !== null &&
            named.retention !== "delete" &&
            named.managerInstallationId === null &&
            named.definitionPackageId === requirement.package.id &&
            named.definitionName === requirement.name;

        return isAdoptable ? named.id : undefined;
    }

    /** Wait for a row of an object type by its identifier, once it is ready as a condition says. */
    static #waitFor(object: ObjectType, id: string, ready: Condition = {}): PlanWait {
        return { object, condition: { id, ...ready } };
    }

    /** Require a bindable kind's type to be declarable, as installations declare its records. */
    static #declarable(object: ObjectType) {
        if (!object.isDeclarable()) {
            throw new TypeError(`${object.name} records are bound, so they must be declarable`);
        }

        return object;
    }

    /** Key a desired state by its digest and phase. */
    static #stateKey(state: { readonly state: Digest; readonly phase: string }): string {
        return `${state.state}:${state.phase}`;
    }

    /** Wait for a resource to apply a state, refusing a state it failed. */
    static async #settled(
        context: MethodCall,
        object: ResourceType<typeof space>,
        row: Pick<Resource, "scope" | "id" | "name">,
        state: Digest,
    ): Promise<PlanWait | undefined> {
        // read the resource's state
        const type = present(Provisioned.states(object), `the state type of ${object.name}`);
        const where = { scope: row.scope, resource: { id: row.id }, state };
        const found = await context.read(type.table).findFirst({ where });

        // refuse a failed state with its message
        if (found?.status === "failed") {
            throw InstallationError.of(
                "PLAN_BLOCKED",
                `cannot apply ${object.name} '${row.name}': '${present(found.message, "the failed state's message")}'`,
            );
        }
        // ready an applied state
        else if (found?.status === "applied") {
            return undefined;
        }
        // wait for the state to settle
        else {
            return { object: type, condition: { ...where, status: { in: ["applied", "failed"] } } };
        }
    }

    /** Read the target a binding records for a selection: its record's id, else its name. */
    static #targetOf(selected: BindingSelection["target"]): string {
        return "id" in selected ? selected.id : selected.name;
    }

    /** Read the space a selection's target lives in, none for a target here. */
    static #spaceOf(selected: BindingSelection["target"]): Identifier<"space"> | null {
        return "spaceId" in selected ? selected.spaceId : null;
    }

    /** Match the records an installation manages under one package's declarations. */
    static #managedBy(target: Installation, packageId: PackageId) {
        return {
            scope: target.scope,
            managerInstallationId: target.id,
            managerPackageId: packageId,
        };
    }

    /** Ready the resources a revision requires at its states, answering each not ready. */
    async ready(
        context: MethodCall,
        target: Installation,
        revision: Pick<InstallationRevision, "bindings" | "states">,
        requirements: readonly ResourceRequirement[],
    ): Promise<PlanWait[]> {
        // ready each bound requirement whose target is in the space and whose kind prepares its targets
        const { bindings, states } = revision;
        const unready: PlanWait[] = [];
        for (const requirement of requirements) {
            const bound = bindings.find(
                (entry) =>
                    entry.packageId === requirement.package.id &&
                    entry.name === requirement.name &&
                    entry.targetSpaceId === null,
            );
            // wait for its manager to target a revision binding an own record that arrived, and pass over the others
            if (bound === undefined) {
                const managed = this.#isOwned(target, requirement)
                    ? await this.#managed(context, target, requirement)
                    : undefined;
                if (managed !== undefined) {
                    const desired = present(target.desired, "the targeted revision");
                    unready.push({
                        object: installation,
                        condition: { id: target.id, desired: { id: { notIn: [desired.id] } } },
                    });
                }
                continue;
            }

            // ready a target its object kind prepares once its row and its provisioned parent arrived
            const bindable = this.#objects.get(Binder.#key(requirement));
            if (bindable !== undefined) {
                const declarer = Binder.#declarer(context, target, bindable.object);
                const waited = await Binder.#readyObject(
                    context,
                    bindable,
                    declarer,
                    bound,
                    requirement,
                );
                unready.push(...(waited === undefined ? [] : [waited]));
            }
            // ready a resource once its provider provisioned it and, for a stateful kind, it applied the revision's state
            else {
                const kind = Binder.#kind(bound.target, this.#resources.values());
                const id = kind.object.identifier(bound.target);
                const provisioned = present(
                    kind.object.provisioned,
                    `the kind of ${kind.object.name}`,
                );
                const state = provisioned.kind.isStateful() ? states[requirement.name] : undefined;
                const ready = await context.read(kind.object.table).findFirst({
                    where: { id, reference: { isNotNull: true } },
                });

                // wait for the provider, then for a stateful kind's state
                if (ready === undefined) {
                    unready.push(
                        Binder.#waitFor(kind.object, id, { reference: { isNotNull: true } }),
                    );
                } else if (state !== undefined) {
                    const waited = await Binder.#settled(context, kind.object, ready, state);
                    unready.push(...(waited === undefined ? [] : [waited]));
                }
            }
        }

        // ready the space's own main database for a revision binding main nowhere else, once it applied its tables
        const tables = states[MAIN_DATABASE];
        const isMainBound = bindings.some(
            (entry) => entry.name === MAIN_DATABASE && entry.targetSpaceId === null,
        );
        if (tables !== undefined && !isMainBound) {
            // wait for the main database, then for its tables
            const scope = Installation.space(target);
            const main = await Database.mainMaybe(context, scope);
            if (main === undefined) {
                unready.push({ object: database, condition: { scope, name: MAIN_DATABASE } });
            } else {
                const waited = await Binder.#settled(context, database, main, tables);
                unready.push(...(waited === undefined ? [] : [waited]));
            }
        }

        return unready;
    }

    /** Ready an object target, preparing it once its parent is provisioned. */
    static async #readyObject(
        context: MethodCall,
        bindable: ObjectBindingKind,
        declarer: AccessContext,
        bound: Binding,
        requirement: ResourceRequirement,
    ): Promise<PlanWait | undefined> {
        // wait for the target's row
        const waited = Binder.#waitFor(bindable.object, bound.target);
        const row: Row | undefined = await context
            .read(bindable.object.table)
            .findFirst({ where: { id: bound.target } });
        if (row === undefined) {
            return waited;
        }

        // wait for a nested target's provisioned parent
        const parent = bindable.object.parent;
        const parentId = row["parentId"];
        if (!(await Binder.#isParentProvisioned(context, bindable.object, row))) {
            return parent !== undefined && parent.object !== "any" && typeof parentId === "string"
                ? Binder.#waitFor(parent.object, parentId, { reference: { isNotNull: true } })
                : waited;
        }

        // take a ready target, else prepare it
        if (await bindable.ready(context, bound, requirement)) {
            return undefined;
        }
        await bindable.prepare(context, declarer, bound, requirement);

        // take it once preparing readied it in this call, as no later change of its row wakes the deploy
        return (await bindable.ready(context, bound, requirement)) ? undefined : waited;
    }

    /** Report whether a nested target's parent is provisioned, true for a target without one. */
    static async #isParentProvisioned(
        context: MethodCall,
        object: ObjectType,
        row: Row,
    ): Promise<boolean> {
        // pass a target whose parent type provisions nothing
        const declared = object.parent;
        const parentId = row["parentId"];
        if (
            declared === undefined ||
            declared.object === "any" ||
            !Provisioned.is(declared.object) ||
            typeof parentId !== "string"
        ) {
            return true;
        }

        // read whether its provider provisioned the parent
        const parent = await context
            .read<Table>(declared.object.table)
            .findFirst({ where: { id: parentId } });
        const reference = schema
            .string()
            .nullable()
            .parse(parent?.["reference"] ?? null);

        return parent !== undefined && Provisioned.isProvisioned({ reference });
    }

    /** Relate an installation as consumer of the objects its live deployments' revisions bind. */
    async relate(
        context: MethodCall,
        target: Installation,
        knownRevision?: InstallationRevision,
    ): Promise<void> {
        // read the bindings of its revisions and the objects they allow
        const scope = TelemetryScope.of(import.meta.destack.package, context.environment.telemetry);
        const bound = await scope.span("destack.binder.relate.read", {}, async () =>
            this.#bound(context, target, knownRevision),
        );
        const wanted = await scope.span("destack.binder.relate.uses", {}, async () =>
            this.#uses(context, target, bound),
        );
        const consumed = await scope.span(
            "destack.binder.relate.consumed",
            {},
            async () => await this.#consumed(context, wanted),
        );

        // read the objects it consumes now
        const consumer = principal.installation.reference(target.scope, target.id);
        const related = await context.read(accessRelationship).findMany({
            where: { scope: target.scope, relation: CONSUMER, subject: consumer },
        });

        // relate it to each used type's objects through their declarer where they differ
        for (const { object, ids } of consumed) {
            const { packageId } = object.policy.definition;
            const current = related
                .filter(
                    (row) => row.object.packageId === packageId && row.object.type === object.name,
                )
                .map((row) => row.object.id)
                .toSorted();
            if (canonicalize(current) !== canonicalize(ids)) {
                const declarer = Binder.#declarer(context, target, object);
                await context.mutate(declarer, [object.call("bind", { consumer, ids })]);
            }
        }
    }

    /** Read the bindings of an installation's revisions to its own space. */
    async #bound(
        context: MethodCall,
        target: Installation,
        knownRevision?: InstallationRevision,
    ): Promise<Binding[]> {
        // read the revisions it runs: its live deployments', and the applied one of a live installation
        const live = await context.read(deployment.table).findMany({
            where: {
                ...Deployment.live(),
                scope: Installation.space(target),
                installation: { id: target.id },
            },
        });
        const current = await context
            .read(installation.table)
            .findFirst({ where: { id: target.id } });
        const applied =
            current?.deletedAt === null && current.status === "enabled"
                ? [Installation.revision(current)?.id].filter((id) => id !== undefined)
                : [];
        const running = [
            ...new Set([...live.map((entry) => entry.installationRevision.id), ...applied]),
        ];

        // read the bindings of those revisions to targets in its own space
        if (running.length === 0) {
            return [];
        }
        const revisions =
            knownRevision !== undefined && running.every((id) => id === knownRevision.id)
                ? [knownRevision]
                : await context.read(installationRevision.table).findMany({
                      where: { id: { in: running } },
                  });

        return revisions
            .flatMap((revision) => revision.bindings)
            .filter((entry) => entry.targetSpaceId === null && this.isBindable(entry.target));
    }

    /** Read the objects an installation's bindings allow. */
    async #uses(
        context: MethodCall,
        target: Installation,
        bound: readonly Binding[],
    ): Promise<ObjectReference[]> {
        const wanted = await Promise.all(
            bound.map((entry) =>
                Binder.#kind(entry.target, this.#kinds).uses(
                    { ...entry, scope: target.scope },
                    context,
                ),
            ),
        );

        return wanted.flat();
    }

    /** Group an installation's used objects by type. */
    async #consumed(context: MethodCall, wanted: readonly ObjectReference[]) {
        // list the objects of each used type the space serves, since only its installed packages store objects
        const used = [...new Set(this.#kinds.flatMap((kind) => kind.used))].filter((object) =>
            context.objects.some((served) => served.same(object)),
        );
        const consumed = used.map((object) => {
            const { packageId } = object.policy.definition;
            const ids = wanted
                .filter((entry) => entry.packageId === packageId && entry.type === object.name)
                .map((entry) => entry.id)
                .toSorted();

            return { object, ids };
        });

        return consumed;
    }

    /** Find the kind whose objects have a target's identifier, refusing a target of no kind. */
    static #kind<Kind extends BindingKind>(target: string, kinds: Iterable<Kind>): Kind {
        const kind = [...kinds].find((each) => each.object.identifies(target));
        if (kind === undefined) {
            throw InstallationError.of(
                "DEFINITION_INVALID",
                `target '${target}' is invalid: not an identifier of any bindable kind`,
            );
        }

        return kind;
    }

    /** Read who declares an installation's records: itself for its kind, else its consenter. */
    static #declarer(context: MethodCall, target: Installation, object: ObjectType): AccessContext {
        return AccessContext.of(Binder.#caller(context, target, object), context.now);
    }

    /** Read the caller declaring an installation's records of a type, acting through the stack. */
    static #caller(context: MethodCall, target: Installation, object: ObjectType): Caller {
        const owner = principal.installation.reference(target.scope, target.id);
        const declarer =
            object.package.id === target.packageId ? owner : Installation.consenter(target);

        return Caller.onBehalfOf(declarer, context.self.subject);
    }

    /** Write desired states and approval threshold for every changed resource in a space. */
    async specify(
        store: ObjectStore,
        scope: Identifier<"space">,
        known?: {
            readonly approval?: (typeof space.table.$inferSelect)["approval"];
            readonly installed?: readonly Installation[];
            readonly revisions?: ReadonlyMap<string, InstallationRevision>;
        },
    ): Promise<void> {
        // skip when no table specify reads has changed since the last pass for this scope
        const connection = store.database;
        const resources = this.#resourceObjects();
        const watchedTables = [
            space.table[TABLE].sqlName,
            installation.table[TABLE].sqlName,
            installationRevision.table[TABLE].sqlName,
            deployment.table[TABLE].sqlName,
            ...resources.map((object) => object.table[TABLE].sqlName),
        ];
        const versions = connection.cacheVersions(watchedTables);
        const previous = this.#specifiedVersions.get(scope);
        if (
            versions !== undefined &&
            previous !== undefined &&
            versions.length === previous.length &&
            versions.every((value, index) => value === previous[index])
        ) {
            return;
        }

        // read the primary space's approval threshold, leaving non-primary spaces untouched
        let approval = known?.approval;
        if (approval === undefined) {
            const [served] = await connection
                .select({ approval: space.table.approval })
                .from(space.table)
                .where(and(eq(space.table.id, scope), Space.primary.where()));
            if (served === undefined) {
                return;
            }
            approval = served.approval;
        }

        // read the space's installations, live deployments and their revisions once for all resources
        const snapshot = connection.snapshot();
        const spaceConsumers = await readSpaceConsumers(snapshot, scope, known);
        const replicated =
            this.#replicated === undefined ? [] : [await this.#writeReplicated(store)];

        // specify every changed resource of each bindable kind in one mutation per kind
        for (const object of resources) {
            const rows = await snapshot.read(object.table).findMany({ where: { scope } });
            const type = Provisioned.states(object);
            const specified =
                type === undefined
                    ? []
                    : await snapshot.read(type.table).findMany({ where: { scope } });
            const calls = [];
            for (const row of rows) {
                const current = specified.filter((state) => state.resource.id === row.id);
                const input = await Binder.#specification(
                    spaceConsumers,
                    replicated,
                    object,
                    row,
                    current,
                    approval,
                    store,
                );
                if (input !== undefined) {
                    calls.push(object.call("specify", input));
                }
            }
            if (calls.length > 0) {
                await store.mutate(
                    store.as(object),
                    { id: RequestId.create(store.environment), calls },
                    { scope, component: "specification" },
                );
            }
        }

        // record the post-specify table versions so unchanged passes skip re-scanning
        const after = connection.cacheVersions(watchedTables);
        if (after !== undefined) {
            this.#specifiedVersions.set(scope, after);
        }
    }

    /** Write the binder's replicated database state once and reuse its blob digest. */
    #writeReplicated(store: ObjectStore): Promise<Digest> {
        const replicated = present(this.#replicated, "the binder's replicated state");
        this.#replicatedDigest ??= store.blobs.writeJson(replicated).catch((error: unknown) => {
            this.#replicatedDigest = undefined;
            throw error;
        });

        return this.#replicatedDigest;
    }

    /** List the objects of the bindable resource kinds. */
    #resourceObjects(): readonly ResourceType<typeof space>[] {
        return [...this.#resources.values()].map((kind) => kind.object);
    }

    /** Declare a controller per bindable kind, stopping what a draining resource drains. */
    drains(store: ObjectStore): Controller[] {
        return this.#resourceObjects().map((object) => ({
            name: ObjectController.job(object, "drain"),
            table: object.table,
            // take the resources with an approved plan
            when: object.table[TABLE].condition({ approvedPlan: { isNotNull: true } }),
            reconcile: async (rows) => {
                // stop the draining deployments of an approved recreation
                for (const row of rows.map((each) => Table.record(object.table, each))) {
                    if (await ResourceController.isStopping(row, store.environment.crypto)) {
                        const isMain = object === database && row.name === MAIN_DATABASE;
                        await this.#stopDraining(row, isMain, store);
                    }
                }
            },
        }));
    }

    /** Declare the tables main replicates once it applied them. */
    async declareReplicas(
        store: ObjectStore,
        scope: Identifier<"space">,
    ): Promise<Database | undefined> {
        // read the space's main database
        const main = await Database.mainMaybe(store.database.snapshot(), scope);
        if (main === undefined) {
            return undefined;
        }

        // declare them once main settled every desired state
        const states = await ResourceState.read(store.database.snapshot(), database, main);
        if (!ResourceState.isPending(states)) {
            store.database.state.declare(this.#replicatedTables);
        }

        return main;
    }

    /** Migrate the space's own database to its desired states at the call's commit. */
    static #migrateAtCommit(
        call: Pick<MethodCall, "execution" | "scope">,
        manager: string,
        states: readonly unknown[],
        purged: readonly string[],
    ): void {
        // plan and apply on the committing connection, so the tables commit with the rows
        const desired = schema.array(DatabaseState).parse(states);
        call.execution.transaction.record(
            async (committing) => {
                const declared = desired.map((state) => state.tables[committing.dialect]);
                await committing.migrate([], {
                    scope: call.scope,
                    states: declared,
                    manager,
                    purged,
                });
            },
            `migrate:${manager}:${purged.join(",")}`,
        );
    }

    /** Read a resource's specification once its consumers' states or its threshold moved. */
    static async #specification(
        spaceConsumers: SpaceConsumers,
        replicated: readonly Digest[],
        object: ResourceType<typeof space>,
        row: Resource,
        current: readonly ResourceState[],
        approval: NonNullable<Resource["approval"]>,
        store: ObjectStore,
    ) {
        // read the states its consumers require by digest, and main's replicated tables beside them
        const isMain = object === database && row.name === MAIN_DATABASE;
        const consumed = consumedStates(spaceConsumers, object, row, isMain);
        const desired = desiredStates(consumed);
        const active = [...(isMain ? replicated : []), ...desired.active];
        const retained = await Binder.#retain(object, active, desired.draining, current, store);
        const states = [
            ...active.map((state) => ({ state, phase: "active" as const })),
            ...desired.draining.map((state) => ({ state, phase: "draining" as const })),
            ...retained.map((state) => ({ state, phase: "retained" as const })),
        ];

        // compare them with the current states and threshold
        const wanted = new Set(states.map((each) => Binder.#stateKey(each)));
        const isChanged =
            wanted.size !== current.length ||
            current.some((each) => !wanted.has(Binder.#stateKey(each))) ||
            approval !== row.approval;

        return isChanged ? { id: row.id, states, approval } : undefined;
    }

    /** Fold the applied states no consumer needs into one retained state of a database. */
    static async #retain(
        object: ResourceType<typeof space>,
        active: readonly Digest[],
        draining: readonly Digest[],
        current: readonly ResourceState[],
        store: ObjectStore,
    ): Promise<Digest[]> {
        // take the left states and the retained one
        const needed = new Set([...active, ...draining]);
        const older = current.filter(
            (state) =>
                state.phase === "retained" ||
                (state.status === "applied" && !needed.has(state.state)),
        );
        if (object !== database || older.length === 0) {
            return [];
        }

        // retain their tables and columns the active states leave out
        const read = (digest: Digest) => store.blobs.readJson(digest, DatabaseState);
        const activeStates = await Promise.all(active.map((digest) => read(digest)));
        const olderStates = await Promise.all(
            older
                .toSorted(
                    (one, other) =>
                        Number(one.phase === "retained") - Number(other.phase === "retained"),
                )
                .map((state) => read(state.state)),
        );
        const retain = (dialect: "sqlite" | "postgresql") =>
            DatabaseHandle.retain(
                activeStates.map((state) => state.tables[dialect]),
                olderStates.map((state) => state.tables[dialect]),
            );
        const retained = { tables: { sqlite: retain("sqlite"), postgresql: retain("postgresql") } };

        // write it unless empty
        return retained.tables.sqlite.length === 0 && retained.tables.postgresql.length === 0
            ? []
            : [await store.blobs.writeJson(retained)];
    }

    /** Stop the draining deployments whose revision binds a resource. */
    async #stopDraining(
        row: Pick<Resource, "id" | "scope">,
        isMain: boolean,
        store: ObjectStore,
    ): Promise<void> {
        // find the deployments whose revision binds the resource on their way out: draining, or active on a revision their installation no longer targets
        const scope = schema.identifier("space").parse(row.scope);
        const spaceConsumers = await readSpaceConsumers(store.database.snapshot(), scope);
        const { running } = consumersOf(spaceConsumers, row.id, isMain);
        const draining = running.filter(
            (entry) => !entry.isCurrent && entry.deployment.status !== "retired",
        );
        await store.mutate(
            store.as(deployment),
            {
                id: RequestId.create(store.environment),
                calls: draining
                    .filter((entry) => ["draining", "active"].includes(entry.deployment.status))
                    .map((entry) =>
                        deployment.call("update", {
                            ...deployment.target(entry.deployment),
                            status: "stopping",
                        }),
                    ),
            },
            { component: "specification" },
        );
    }
}

/** A space's installations, available deployments and their revisions, read once per pass. */
interface SpaceConsumers {
    /** The space's installations. */
    readonly installed: readonly Installation[];
    /** The space's available deployments. */
    readonly deployed: readonly Deployment[];
    /** The revisions referenced by those installations and deployments, by identifier. */
    readonly revisions: ReadonlyMap<string, InstallationRevision>;
}

/** The states a resource's consumers require: targeted revisions' and deployed revisions'. */
interface ConsumedStates {
    /** The state each installation's targeted revision requires, with its package. */
    readonly targeted: readonly { readonly packageId: string; readonly state: Digest }[];
    /** The state each deployment's revision requires, current while its revision is targeted. */
    readonly running: readonly { readonly isCurrent: boolean; readonly state: Digest }[];
}

/** Read a space's installations, available deployments and their revisions once. */
async function readSpaceConsumers(
    reader: Pick<Snapshot, "read">,
    scope: Identifier<"space">,
    known?: {
        readonly installed?: readonly Installation[];
        readonly revisions?: ReadonlyMap<string, InstallationRevision>;
    },
): Promise<SpaceConsumers> {
    // read the space's installations (unless already loaded) and its available deployments
    const installed =
        known?.installed ?? (await reader.read(installation.table).findMany({ where: { scope } }));
    const deployed = await reader
        .read(deployment.table)
        .findMany({ where: { ...Deployment.available(), scope } });

    // read only the revisions not already loaded for this snapshot
    const knownRevisions = known?.revisions;
    const ids = [
        ...installed.flatMap((row) => (row.desired === null ? [] : [row.desired.id])),
        ...deployed.map((entry) => entry.installationRevision.id),
    ];
    const missing = [...new Set(ids)].filter((id) => !(knownRevisions?.has(id) ?? false));
    const revisions = new Map<string, InstallationRevision>(knownRevisions ?? []);
    if (missing.length > 0) {
        const fetched = await reader
            .read(installationRevision.table)
            .findMany({ where: { id: { in: missing } } });
        for (const revision of fetched) {
            revisions.set(revision.id, revision);
        }
    }

    return { installed, deployed, revisions };
}

/** Read the states consumers require of a resource: every installation's for main. */
function consumedStates(
    spaceConsumers: SpaceConsumers,
    object: ResourceType<typeof space>,
    row: Resource,
    isMain: boolean,
): ConsumedStates {
    // require no states of a kind without a state
    const { kind } = present(object.provisioned, `the kind of ${object.name}`);
    if (!kind.isStateful()) {
        return { targeted: [], running: [] };
    }

    // take the state each consumer's declaration requires of it
    const { targeted, running } = consumersOf(spaceConsumers, row.id, isMain);

    return {
        targeted: targeted.flatMap((entry) => {
            const state = entry.revision.states[entry.name];

            return state === undefined ? [] : [{ packageId: entry.packageId, state }];
        }),
        running: running.flatMap((entry) => {
            const state = entry.revision.states[entry.name];

            return state === undefined ? [] : [{ isCurrent: entry.isCurrent, state }];
        }),
    };
}

/** Read the revisions binding a resource: those installations target and deployments run. */
function consumersOf(
    { installed, deployed, revisions }: SpaceConsumers,
    id: string,
    isMain: boolean,
): {
    readonly targeted: readonly {
        readonly packageId: string;
        readonly name: string;
        readonly revision: InstallationRevision;
    }[];
    readonly running: readonly {
        readonly name: string;
        readonly revision: InstallationRevision;
        readonly deployment: Deployment;
        readonly isCurrent: boolean;
    }[];
} {
    // take the declarations binding the resource: main for a revision keeping tables there, else its bindings
    const binders = (revision: InstallationRevision): string[] =>
        isMain
            ? revision.states[MAIN_DATABASE] === undefined
                ? []
                : [MAIN_DATABASE]
            : revision.bindings
                  .filter((entry) => entry.targetSpaceId === null && entry.target === id)
                  .map((entry) => entry.name);

    // list the targeted revisions of live installations, and the deployments running a revision
    const targeted = installed.flatMap((row) => {
        const revision = row.desired === null ? undefined : revisions.get(row.desired.id);
        const isLive = !isMain || row.deletedAt === null;

        return revision === undefined || !isLive
            ? []
            : binders(revision).map((name) => ({ packageId: row.packageId, name, revision }));
    });
    const running = deployed.flatMap((entry) => {
        // count a deployment current while active on the revision its live installation targets
        const revision = revisions.get(entry.installationRevision.id);
        const owner = installed.find((each) => each.id === entry.installation.id);
        const isCurrent =
            entry.status === "active" &&
            owner !== undefined &&
            owner.deletedAt === null &&
            owner.desired?.id === entry.installationRevision.id;

        return revision === undefined
            ? []
            : binders(revision).map((name) => ({ name, revision, deployment: entry, isCurrent }));
    });

    return { targeted, running };
}

/** List the distinct desired states of a resource, active and draining, by digest in order. */
function desiredStates(consumed: ConsumedStates): {
    readonly active: Digest[];
    readonly draining: Digest[];
} {
    // list each targeted or current state once, then the states of deployments on their way out as draining
    const active = new Set([
        ...consumed.targeted.map((entry) => entry.state),
        ...consumed.running.filter((entry) => entry.isCurrent).map((entry) => entry.state),
    ]);
    const draining = new Set(
        consumed.running
            .filter((entry) => !entry.isCurrent && !active.has(entry.state))
            .map((entry) => entry.state),
    );

    return { active: [...active].toSorted(), draining: [...draining].toSorted() };
}
