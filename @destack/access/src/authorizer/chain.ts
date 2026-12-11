import {
    ReplicaSet,
    Scope,
    ObjectReference,
    ObjectTypeReference,
    type QuerySelection,
    type ScopeLink,
    Subject,
    replicaKey,
    type Subscription,
} from "@destack/sync";
import { Identifier } from "@destack/schema";
import type { Policy } from "../declare/index.ts";
import { Table, Condition, TABLE, Key, type Relation, type RowImage } from "@destack/db";
import { type Transaction, Snapshot } from "@destack/db/database";
import { Replica, Watch } from "@destack/sync/dataflow";
import type { FamilyError } from "@destack/error";
import { AccessError, type AccessReason } from "../error/index.ts";
import { decisionTables } from "../replica/replica.ts";
import { accessRelationship } from "../relationship/table.ts";
import { accessRole } from "../role/table.ts";
import { accessGrant } from "../grant/table.ts";
import { TableMapping } from "./mapping.ts";
import { AccessSchema, ChainParameters } from "./schema.ts";

/** The identifier of a wildcard subject, matching every identity of its type. */
const WILDCARD = "*";

/** The relation from a relationship with a subject set to the relationships of that set. */
const SUBJECTS: Relation = {
    table: accessRelationship,
    cardinality: "many",
    on: { kind: "key", column: "objectKey", parent: "subjectSetKey" },
};

/** A table a chain replica reads: its row condition, absent for all rows, and its scopes. */
type ChainTable = [Table, Condition | undefined, readonly string[]];

/** The scope chains of a database: where scopes live, and which rows their replicas take. */
export class ScopeChain {
    /** The access model the chains follow. */
    readonly schema: AccessSchema;

    /** The global scope types declared at the universe, such as users, by name. */
    readonly #universal: ReadonlyMap<string, Policy>;

    /** Follow the chains of a compiled access model. */
    constructor(schema: AccessSchema) {
        // follow the model
        this.schema = schema;

        // take the global scope types declared in the universe alone
        const universal = new Map<string, Policy>();
        for (const policy of schema.policies()) {
            // skip a type that is local, no scope, or in any or another scope
            const { isGlobal, scope, scopes } = policy.definition;
            if (isGlobal !== true || scope !== true || scopes?.length !== 0) {
                continue;
            }

            // refuse two such types of one name, whose identifiers would match both
            if (universal.has(policy.name)) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `global scope type '${policy.name}' is declared twice`,
                );
            }
            universal.set(policy.name, policy);
        }
        this.#universal = universal;
    }

    /** Read a scope's chain, nearest first, ending at the universe, refusing an unknown one. */
    async of(reader: Pick<Snapshot, "read">, scope: string): Promise<[...ScopeLink[], ScopeLink]> {
        const chained = (await this.each(reader, [scope])).get(scope);
        if (chained === undefined) {
            throw AccessError.of("SCOPE_NOT_FOUND", `scope '${scope}' not found`);
        }

        return chained;
    }

    /** Read some scopes' chains from their rows and declarations, absent for an unknown one. */
    async each(
        reader: Pick<Snapshot, "read">,
        scopes: readonly string[],
    ): Promise<Map<string, [...ScopeLink[], ScopeLink]>> {
        // read the stored rows, and the declared rows of the scopes and ancestors among them
        const rows = await Scope.rows(reader, scopes);
        const ancestors = [...rows.values()].flatMap((row) => row.ancestors);
        for (const id of new Set([...scopes, ...ancestors])) {
            const declared = this.#declared(id);
            if (declared !== undefined) {
                rows.set(id, ScopeChain.#placed(rows.get(id), declared));
            }
        }

        // keep the chains known in full
        const chains = new Map<string, [...ScopeLink[], ScopeLink]>();
        for (const scope of scopes) {
            const linked = Scope.linked(rows, scope);
            if (linked !== undefined) {
                chains.set(scope, linked);
            }
        }

        return chains;
    }

    /** Read a scope's object, refusing an unknown scope. */
    async object(reader: Pick<Snapshot, "read">, scope: string): Promise<ObjectReference> {
        const [link] = await this.of(reader, scope);

        return link.object;
    }

    /** Derive the row of a scope its global type declares at the universe, absent for any other. */
    #declared(scope: string): RowImage<typeof Scope.table> | undefined {
        // find the global type whose identifiers the scope's matches
        const policy = [...this.#universal.values()].find(
            (each) => Identifier.filter(each.name, [scope]).length > 0,
        );
        if (policy === undefined) {
            return undefined;
        }

        // place it below the universe, in its own partition when its type partitions
        const { packageId, partition } = policy.definition;
        const universe = Scope.universe.id;

        return Table.complete(Scope.table, {
            scope,
            parent: universe,
            partition: partition === true ? scope : universe,
            packageId,
            type: policy.name,
            ancestors: [],
        });
    }

    /** Take a declared scope's stored row, refusing one its declaration contradicts. */
    static #placed(
        stored: RowImage<typeof Scope.table> | undefined,
        declared: RowImage<typeof Scope.table>,
    ): RowImage<typeof Scope.table> {
        // take the declared row while none is stored
        if (stored === undefined) {
            return declared;
        }

        // refuse a row placing the scope elsewhere than its declaration
        const isPlaced =
            stored.parent === declared.parent &&
            stored.partition === declared.partition &&
            stored.packageId === declared.packageId &&
            stored.type === declared.type;
        if (!isPlaced) {
            throw AccessError.of(
                "SCOPE_INVALID",
                `scope '${stored.scope}' is invalid: its row contradicts its declaration`,
            );
        }

        return stored;
    }

    /** Read the scope deciding an object's access: a scope object itself, else its scope. */
    governingScope(target: ObjectReference): string {
        return this.schema.policy(target).definition.scope === true ? target.id : target.scope;
    }

    /** Decide whether the transaction's database stores an object's access rows. */
    async isLocal(transaction: Transaction, object: ObjectReference): Promise<boolean> {
        // store a role's and a scope object's access at the home of the scope containing it
        const isScoped =
            this.schema.mapping(object)?.table === accessRole ||
            this.schema.policy(object).definition.scope === true;
        if (isScoped) {
            return this.isHome(transaction.view(), object.scope);
        }
        // store another type's access where its rows are local, or where this database homes the row's scope
        else {
            const isLocalType = this.schema.local.some(
                (type) => type.packageId === object.packageId && type.type === object.type,
            );

            return isLocalType || (await this.isHome(transaction.view(), object.scope));
        }
    }

    /** Decide whether a snapshot's database is a scope's home: its partition's, and no copy. */
    async isHome(snapshot: Snapshot, scope: string): Promise<boolean> {
        // home the universe at the database of its partition alone
        if (scope === Scope.universe.id) {
            return this.schema.partition === Scope.universe.id;
        }

        // require the scope's row in this database's partition, stored by no replica, reading both together
        const [[row], isCopied] = await Promise.all([
            Scope.read(snapshot, [scope]),
            ScopeChain.#isCopied(snapshot, scope),
        ]);
        const isPartition =
            this.schema.partition !== undefined && row?.partition === this.schema.partition;

        return isPartition && !isCopied;
    }

    /** Decide whether a replica stored a scope's row here, by key or with the whole scope. */
    static async #isCopied(snapshot: Pick<Snapshot, "read">, scope: string): Promise<boolean> {
        const [stored, isReplicated] = await Promise.all([
            snapshot.read(replicaKey).findFirst({
                where: { table: Scope.table[TABLE].sqlName, key: Key.name(Scope.table, { scope }) },
            }),
            ReplicaSet.isReplicated(snapshot, scope, Scope.table),
        ]);

        return stored !== undefined || isReplicated;
    }

    /** Refuse writing the access rows of an object another database stores. */
    async requireLocal(transaction: Transaction, object: ObjectReference): Promise<void> {
        if (!(await this.isLocal(transaction, object))) {
            throw await this.#notLocal(transaction, object, object.scope);
        }
    }

    /** Refuse writing an object's access rows in a scope another database homes. */
    async requireHome(
        transaction: Transaction,
        object: ObjectReference,
        scope: string,
    ): Promise<void> {
        if (!(await this.isHome(transaction.view(), scope))) {
            throw await this.#notLocal(transaction, object, scope);
        }
    }

    /** Build the refusal of a write another database stores: a home, or a replica's source. */
    async #notLocal(
        transaction: Transaction,
        object: ObjectReference,
        scope: string,
    ): Promise<FamilyError<AccessReason>> {
        // name the scope this database lacks, the one it replicates, or the one homed elsewhere
        const view = transaction.view();
        const [row] = await Scope.read(view, [scope]);

        // refuse a scope this database lacks
        if (row === undefined) {
            return AccessError.of(
                "ACCESS_DENIED",
                `access of ${object.type} '${object.id}' is forbidden: this database lacks scope '${scope}'`,
            );
        }
        // refuse a scope this database replicates
        else if (await ScopeChain.#isCopied(view, scope)) {
            return AccessError.of(
                "ACCESS_DENIED",
                `access of ${object.type} '${object.id}' is forbidden: this database has a replica of scope '${scope}'`,
            );
        }
        // refuse a scope another database homes
        else {
            return AccessError.of(
                "ACCESS_DENIED",
                `access of ${object.type} '${object.id}' is forbidden: scope '${scope}' has its home in another database`,
            );
        }
    }

    /** Build the one replica of a target's chain over each replicated scope. */
    replicateChain(
        request: Pick<Subscription, "name" | "scope" | "target">,
        parameters: ChainParameters,
    ): Replica {
        const arms = parameters.replicated.map(({ scope, types }) =>
            this.#chainScope({ ...request, scope }, parameters, types),
        );

        return Replica.union(request.name, request.scope, arms);
    }

    /** Build the rows a chain replica reads of one scope: its access rows and propagated rows. */
    #chainScope(
        request: Pick<Subscription, "name" | "scope" | "target">,
        parameters: ChainParameters,
        types: readonly ObjectTypeReference[],
    ): Replica {
        // read the replicated scope, and the outside scopes and those between for a follower
        const { name, scope, target } = request;
        const { local, via, between } = parameters;
        const scopes = [scope, ...between, ...via];
        const isGranting = scope === Scope.universe.id && via.length === 0;
        const where = new Map<Table, Condition>();

        // read the universe's relationships on chain objects alone, and elsewhere the chain's scope objects alone
        const isUniverse = scope === Scope.universe.id;
        const chainObjects = [...new Set([scope, ...parameters.scopes, ...between, ...via])];
        const contentRelationships = isUniverse
            ? { scope: { ne: scope } }
            : { NOT: { OR: this.#scopeTypes().map((type) => ScopeChain.#objectType(type)) } };
        const relationships = {
            OR: [contentRelationships, { object: { id: { in: chainObjects } } }],
        };

        // leave out of the target's own scope the access rows of the objects it homes
        const foreignRelationships = {
            NOT: { OR: local.map((type) => ScopeChain.#objectType(type)) },
        };
        const isHomed = !isUniverse && scope === target && local.length > 0;
        where.set(
            accessRelationship,
            isHomed ? { AND: [relationships, foreignRelationships] } : relationships,
        );

        // read the grants to the principals in the target and to delegates acting in it, from every scope
        if (isGranting) {
            where.set(accessGrant, {
                OR: [{ delegate: { scope: target } }, { delegateSpaceId: target }],
            });
        }
        const access = [...decisionTables, ...(isGranting ? [accessGrant] : [])];

        // take the stored types the scope propagates or stores for a follower outside
        const stored = types.filter((type) => {
            const mapping = this.schema.mapping(type);

            return mapping !== undefined && this.schema.hasTable(mapping);
        });

        // read each typed table once, with its condition
        const typed = ScopeChain.#merged(
            stored.flatMap((type) => this.#replicatedRows(type, scopes, via)),
        );
        for (const [table, condition] of typed) {
            if (condition !== undefined) {
                where.set(table, condition);
            }
        }

        // replicate the scope types' rows from every scope
        const tables = [...access, ...typed.map(([table]) => table)];
        const scopeTables = stored
            .filter((type) => this.schema.requireMapping(type).policy.definition.scope === true)
            .map((type) => this.#replicatedTable(type));

        return new Replica({
            name,
            scope,
            tables,
            where,
            scopes: new Map([
                ...access.map((table): [Table, readonly string[]] => [
                    table,
                    table === accessGrant ? [scope] : scopes,
                ]),
                ...typed.map(([table, , living]): [Table, readonly string[]] => [table, living]),
            ]),
            everywhere: new Set([...(isGranting ? [accessGrant] : []), ...scopeTables]),
            ...(isUniverse && this.schema.setDepth > 0
                ? {
                      includes: new Map([
                          [accessRelationship, ScopeChain.#subjects(this.schema.setDepth)],
                      ]),
                      relations: new Map([[accessRelationship, { subjects: SUBJECTS }]]),
                  }
                : {}),
        });
    }

    /** List the object types that are scopes. */
    #scopeTypes(): ObjectTypeReference[] {
        return this.schema
            .policies()
            .filter((policy) => policy.definition.scope === true)
            .map((policy) => policy.typeReference);
    }

    /** Match the relationships on objects of one type. */
    static #objectType(type: ObjectTypeReference): Condition {
        return { object: { packageId: type.packageId, type: type.type } };
    }

    /** Merge the typed reads of one table: any type's rows, in every type's scopes. */
    static #merged(reads: readonly ChainTable[]): ChainTable[] {
        // group the reads by table, in the first one's order
        const merged = new Map<Table, ChainTable>();
        for (const [table, condition, living] of reads) {
            const known = merged.get(table);
            // take the first type's read of a table
            if (known === undefined) {
                merged.set(table, [table, condition, living]);
            }
            // read every row once a type reads them all, else any type's rows, in the scopes of both
            else {
                const [, before, scoped] = known;
                const either =
                    before === undefined || condition === undefined
                        ? undefined
                        : { OR: [before, condition] };
                merged.set(table, [table, either, [...new Set([...scoped, ...living])]]);
            }
        }

        return [...merged.values()];
    }

    /** Nest the includes of the subjects' relationships some levels deep. */
    static #subjects(depth: number): NonNullable<QuerySelection["with"]> {
        return { subjects: depth === 1 ? true : { with: ScopeChain.#subjects(depth - 1) } };
    }

    /** Decide whether a scope propagates rows of an object type. */
    propagates(type: ObjectTypeReference, scope: string): boolean {
        return this.#replicatedRows(type, [scope], []).length > 0;
    }

    /** Select a replicated type's rows in a chain replica. */
    #replicatedRows(
        type: ObjectTypeReference,
        scopes: readonly string[],
        via: readonly string[],
    ): ChainTable[] {
        const mapping = this.schema.requireMapping(type);
        const table = this.#replicatedTable(type);

        // replicate a propagated type's rows in the scopes its objects may live in
        if (mapping.propagated !== undefined) {
            const scope = mapping.scope;
            const living =
                scope === undefined
                    ? scopes
                    : scopes.filter(
                          (id) =>
                              TableMapping.column(table, scope).definition.schema.safeParse(id)
                                  .success,
                      );

            return living.length === 0 ? [] : [[table, mapping.propagated, living]];
        }
        // replicate a scoped type's rows living in the replicated scopes of a follower outside their chains
        else if (mapping.policy.definition.scope !== true && mapping.scope !== undefined) {
            const scope = mapping.scope;
            const living = via.filter(
                (id) => TableMapping.column(table, scope).definition.schema.safeParse(id).success,
            );

            return living.length === 0 ? [] : [[table, undefined, living]];
        }
        // refuse a type that is neither propagated, a scope nor replicated through its scopes
        else if (mapping.policy.definition.scope !== true) {
            throw AccessError.of("ROWS_NOT_FOUND", `propagated rows of ${type.type} not found`);
        }
        // replicate the scope objects' rows whose identifiers are of the scope type
        else {
            const scopeIdentifier = TableMapping.column(table, mapping.id).definition.schema;
            const identified = scopes.filter((id) => scopeIdentifier.safeParse(id).success);

            return identified.length === 0
                ? []
                : [[table, { [mapping.id]: { in: identified } }, identified]];
        }
    }

    /** Read the table of a requested object type, refusing a type without a stored table. */
    #replicatedTable(type: ObjectTypeReference): Table {
        const mapping = this.schema.tableMappings.get(ObjectTypeReference.key(type));
        if (mapping === undefined || mapping.table === Scope.table) {
            throw AccessError.of(
                "TYPE_NOT_FOUND",
                `object type ${type.type} to replicate not found`,
            );
        }

        return mapping.table;
    }

    /** List the access rows with changes that affect what a caller of a scope chain may have. */
    watch(chain: readonly string[], subjects: readonly Subject[] = []): Watch[] {
        const ids = [...new Set(subjects.map((subject) => subject.id))];

        return [
            ...decisionTables.map((table): Watch => ({ table, scopes: chain })),
            ...(ids.length === 0
                ? []
                : [
                      Watch.of(accessRelationship, "every", {
                          subjectId: { in: [...ids, WILDCARD] },
                      }),
                  ]),
        ];
    }
}
