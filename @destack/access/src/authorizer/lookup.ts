import { ObjectTypeReference, Scope, type ObjectReference } from "@destack/sync";
import {
    alias,
    listed,
    Predicate,
    textElements,
    type Binding,
    ROW_POSITION,
    rowsInHand,
    type Row,
    sql,
    type SQL,
    type SQLWrapper,
    TABLE,
    type Table,
} from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { present, schema } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { PermissionReference } from "../declare/permission.ts";
import { GrantPermission } from "../grant/permission.ts";
import {
    AccessSchema,
    type Arrow,
    type ChainStep,
    type PermissionCycle,
    type RowAccess,
    type Source,
} from "./schema.ts";
import {
    CONTAINED,
    type AccessExpression,
    type ConditionExpression,
} from "../declare/expression.ts";
import { AccessContext } from "../context/context.ts";
import { Relationship } from "../relationship/relationship.ts";
import { accessRelationship, type RelationshipColumnMap } from "../relationship/table.ts";
import { type Access, earliest } from "./access.ts";
import type { Authorizer } from "./authorizer.ts";
import { ANY_SCOPE, TableMapping } from "./mapping.ts";
import { TupleCondition } from "./condition.ts";
import { Tree } from "./tuple.ts";

/** The rows of a table a lookup reaches: every row, or the rows a condition matches. */
type Reach = "all" | SQL;

/** An object a grant is matched against: its columns, and its row where a condition may read it. */
interface GrantedObject {
    /** The object's mapping. */
    readonly mapping: TableMapping;
    /** The table of the object's row, absent for a bare reference. */
    readonly row: Table | undefined;
    /** The object's scope. */
    readonly scope: string | SQLWrapper;
    /** The object's identifier. */
    readonly id: SQLWrapper;
    /** Whether a source led to the object. */
    readonly isRelated?: boolean;
}

/** An expression following a relation to a related object's permission. */
type ThroughExpression = Extract<AccessExpression, { kind: "through" }>;

/** What a step decides of some objects: a permission, a role, a grant, or no limit. */
type StepKind = "permission" | "role" | "grant" | "open";

/** An arrow to objects that an earlier step decided. */
interface Step {
    /** What the step decides. */
    readonly kind: StepKind;
    /** The arrow. */
    readonly arrow: Arrow;
}

/** The rows a caller has a permission on, walked back from the caller. */
export class Lookup {
    /** The authorizer whose policies and mappings the walk follows. */
    readonly #authorizer: Authorizer;
    /** The snapshot the hops read. */
    readonly #snapshot: Snapshot;
    /** The resolved caller. */
    readonly #access: Access;
    /** The objects each step allowed, by its kind and permission, as their scope and key. */
    readonly #allowed: ReadonlyMap<string, readonly string[]>;
    /** Whether the rows decided are in hand, whose reads are recorded by object. */
    readonly #isInHand: boolean;
    /** When a relationship that the steps went through next starts or ends, absent for never. */
    readonly #until: number | undefined;
    /** Read a table as the snapshot has it. */
    readonly #stored: (table: Table) => SQL;
    /** The number of tables named so far. */
    #aliases = 0;
    /** The scopes of the chain with each permission of their enclosing objects, read once. */
    readonly #enclosed = new Map<string, Promise<readonly string[]>>();

    /** Look up rows for a caller resolved in a scope, reading hops from a snapshot. */
    constructor(
        authorizer: Authorizer,
        snapshot: Snapshot,
        access: Access,
        options: {
            /** The objects each step allowed. */
            readonly allowed?: ReadonlyMap<string, readonly string[]>;
            /** Whether the rows decided are in hand. */
            readonly isInHand?: boolean;
            /** When a relationship that the steps went through next starts or ends. */
            readonly until?: number | undefined;
            /** Read a table as the snapshot has it, the live table by default. */
            readonly source?: (table: Table) => SQL;
        } = {},
    ) {
        // take the caller, and what earlier steps allowed
        const { allowed = new Map(), isInHand = false } = options;
        const { source = (table) => sql`${table}` } = options;
        this.#allowed = allowed;
        this.#isInHand = isInHand;
        this.#until = options.until;
        this.#stored = source;
        this.#authorizer = authorizer;
        this.#snapshot = snapshot;
        this.#access = access;
    }

    /** Match a table's rows the caller may have a permission on, the mapped table by default. */
    async where(permission: PermissionReference, source?: Table): Promise<SQL> {
        // match every row of a past or layered snapshot, whose hops the live database does not have
        const mapping = this.#authorizer.schema.requireMapping(permission);
        const table = source ?? mapping.table;
        const { decidingTables } = this.#authorizer.schema;
        if (!(await this.#snapshot.isCurrentIn(decidingTables))) {
            return sql`true`;
        }

        // match every row of the chain where only rows in hand decide
        if (!this.isExact(permission)) {
            const chained = this.#chained(mapping, table);

            return sql`(${Lookup.#typed(mapping, table)} AND ${chained === "all" ? sql`true` : chained})`;
        }

        return await this.#condition(permission, mapping, table);
    }

    /** Report whether `where` matches exactly, without a step from rows in hand. */
    isExact(permission: PermissionReference): boolean {
        // step where the caller's grant gives single objects up a loop of its sources
        const { schema: declared } = this.#authorizer;
        const isSingle = this.#access.permissions?.some(({ objectId }) => objectId !== undefined);

        return (
            !declared.isStepped(permission) &&
            (isSingle !== true || declared.cycle(permission).size === 0)
        );
    }

    /** Match the rows of the chain with a permission, by the person's rights and the grant. */
    async #condition(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
    ): Promise<SQL> {
        // refuse at a gate
        if (this.#access.blocked(permission) !== undefined) {
            return sql`false`;
        }

        // require the chain, the permission and the grant
        const id = TableMapping.column(row, mapping.id);
        const allowed = Lookup.#intersection([
            this.#chained(mapping, row),
            await this.#permission(permission, mapping, row, new Set()),
            this.#granted(permission, {
                mapping,
                row,
                scope: this.#access.scope,
                id,
                isRelated: !this.#isOwn(permission, mapping),
            }),
        ]);

        return sql`(${Lookup.#typed(mapping, row)} AND ${allowed === "all" ? sql`true` : allowed})`;
    }

    /** Decide some rows in hand, answering the allowed ones' positions and until when it holds. */
    async decide(
        permission: PermissionReference,
        rows: readonly Row[],
        mapping = this.#authorizer.schema.requireMapping(permission),
    ): Promise<RowAccess> {
        // decide what the rows lead to, then the rows
        const steps = [
            ...this.#steps("permission", permission, mapping),
            ...this.#steps("grant", permission, mapping),
        ];
        const lookup = await this.#after(steps, mapping, rows, new Set());

        const { permitted, until } = await lookup.#match(mapping, rows, (over, row) =>
            over.#condition(permission, mapping, row),
        );

        // hold until the caller's access, or a relationship on the way, changes
        const next = earliest([this.#access.until, lookup.#until, until]);

        return { permitted, ...(next === undefined ? {} : { until: next }) };
    }

    /** Look up with what some steps from rows in hand allow. */
    async #after(
        steps: readonly Step[],
        mapping: TableMapping,
        rows: readonly Row[],
        path: ReadonlySet<string>,
    ): Promise<Lookup> {
        // decide each step's objects at once
        const allowed = new Map<string, readonly string[]>();
        const moments: (number | undefined)[] = [];
        const unique = new Map(steps.map((step) => [Lookup.#stepKey(step), step] as const));
        await Promise.all(
            [...unique].map(async ([key, step]) => {
                const decided = await this.#decideStep(step, mapping, rows, path);
                allowed.set(key, decided.allowed);
                moments.push(decided.until);
            }),
        );

        return new Lookup(this.#authorizer, this.#snapshot, this.#access, {
            allowed,
            isInHand: true,
            until: earliest(moments),
        });
    }

    /** Decide the objects that an arrow leads to from some rows, answering the allowed ones. */
    async #decideStep(
        { kind, arrow }: Step,
        mapping: TableMapping,
        rows: readonly Row[],
        path: ReadonlySet<string>,
    ): Promise<{ readonly allowed: readonly string[]; readonly until?: number | undefined }> {
        // collect the objects by scope
        const { target, permission, key } = arrow;
        const { packageId, name: type } = target.policy.definition;
        const reference = { packageId, type, name: permission };
        const name = `${kind} ${PermissionReference.key(reference)}`;
        const scopes = new Map<string, Set<string>>();
        for (const row of rows) {
            const object = Lookup.#objectOf(arrow, mapping, row);
            if (object !== undefined) {
                scopes.set(object.scope, (scopes.get(object.scope) ?? new Set()).add(object.key));
            }
        }
        const found = await Promise.all(
            [...scopes].map(([scope, keys]) =>
                TableMapping.read(this.#snapshot, target, scope, [...keys], key),
            ),
        );

        // leave out those the walk came from
        const nameOf = (row: Row) =>
            `${TableMapping.scope(target, row)} ${TableMapping.text(row, key)}`;
        const objects = found.flat().filter((row) => !path.has(`${name} ${nameOf(row)}`));
        if (objects.length === 0) {
            return { allowed: [] };
        }

        // decide what they lead to, then the objects
        const within = new Set([...path, ...objects.map((row) => `${name} ${nameOf(row)}`)]);
        const steps = this.#steps(kind, reference, target);
        const lookup = await this.#after(steps, target, objects, within);
        const { permitted, until } = await lookup.#match(target, objects, async (over, row) => {
            const reach = await over.#stepped({ kind, arrow }, reference, row);

            return reach === "all" ? sql`true` : reach;
        });

        return {
            allowed: objects.flatMap((row, position) =>
                permitted.has(position) ? [nameOf(row)] : [],
            ),
            until: earliest([lookup.#until, until]),
        };
    }

    /** Reach the objects a step allows. */
    #stepped(
        { kind, arrow }: Step,
        permission: PermissionReference,
        row: Table,
    ): Reach | Promise<Reach> {
        const { target: mapping } = arrow;
        switch (kind) {
            case "permission":
                return this.#permission(permission, mapping, row, new Set());
            case "role":
                return this.#grants(permission, mapping, row, new Set());
            case "open":
                return this.#open(mapping, row);
            case "grant":
                return this.#granted(permission, {
                    mapping,
                    row,
                    scope:
                        arrow.scope === ANY_SCOPE
                            ? ANY_SCOPE
                            : TableMapping.scopeColumn(row, mapping),
                    id: TableMapping.column(row, mapping.id),
                    isRelated: true,
                });
        }
    }

    /** List the steps that deciding a type's rows takes first. */
    #steps(
        kind: StepKind,
        permission: PermissionReference,
        mapping: TableMapping,
    ): readonly Step[] {
        // follow the sources of a grant
        const { schema: declared } = this.#authorizer;
        const isOwn = this.#isOwn(permission, mapping);
        if (kind === "grant") {
            const isLimited = this.#access.permissions !== undefined && isOwn;
            const names = isLimited ? this.#same(permission) : [];

            return names.flatMap((name) =>
                declared
                    .sources({ ...permission, name })
                    .flatMap((source) => this.#sourceArrows(source, mapping))
                    .map((arrow): Step => ({ kind, arrow })),
            );
        }

        // follow what the rows are in
        const steps: Step[] = declared
            .containers(mapping)
            .filter((arrow) => this.#isStep("open", arrow))
            .map((arrow) => ({ kind: "open", arrow }));
        if (kind === "open") {
            return steps;
        }

        // follow the arrows of the permission, and of the others on the same rows
        const isRule = kind === "permission" && isOwn;
        const names = isRule ? this.#same(permission) : [permission.name];
        for (const name of names) {
            const leaves = AccessSchema.leaves(declared.expression({ ...permission, name }));
            const arrows = isRule ? leaves.flatMap((leaf) => declared.arrows(mapping, leaf)) : [];
            steps.push(
                ...arrows
                    .filter((arrow) => this.#isStep("permission", arrow))
                    .map((arrow): Step => ({ kind: "permission", arrow })),
                ...this.#ownerArrows(name, mapping)
                    .filter((arrow) => this.#isStep("role", arrow))
                    .map((arrow): Step => ({ kind: "role", arrow })),
            );
        }

        return steps;
    }

    /** Report whether a permission is of a type itself, else it is about the objects in one. */
    #isOwn(permission: PermissionReference, mapping: TableMapping): boolean {
        return mapping.policy.same(this.#authorizer.schema.policy(permission));
    }

    /** List a permission and those it takes from the same row. */
    #same(permission: PermissionReference): readonly string[] {
        const names = new Set([permission.name]);
        for (const name of names) {
            const expression = this.#authorizer.schema.expression({ ...permission, name });
            for (const leaf of AccessSchema.leaves(expression)) {
                if (leaf.kind === "permission") {
                    names.add(leaf.name);
                }
            }
        }

        return [...names];
    }

    /** List a permission and those of the same row that its unions take. */
    #united(permission: PermissionReference): readonly PermissionReference[] {
        const names = new Set([permission.name]);
        for (const name of names) {
            const expression = this.#authorizer.schema.expression({ ...permission, name });
            for (const branch of AccessSchema.branches(expression)) {
                if (branch.kind === "permission") {
                    names.add(branch.name);
                }
            }
        }

        return [...names].map((name) => ({ ...permission, name }));
    }

    /** Report whether an arrow's objects are decided by an earlier step. */
    #isStep(kind: StepKind, { target, permission, type }: Arrow): boolean {
        const { schema: declared } = this.#authorizer;

        return (
            type !== undefined ||
            (kind === "permission"
                ? declared.isStepped(target.policy.permission(permission))
                : declared.isSteppedOpen(target))
        );
    }

    /** Match the rows an arrow leads from to an object that an earlier step allowed. */
    #isAllowed(kind: StepKind, arrow: Arrow, mapping: TableMapping, row: Table): SQL {
        // match the object among the allowed ones
        const allowed = this.#allowed.get(Lookup.#stepKey({ kind, arrow }));
        const names = JSON.stringify(present(allowed, `the step of '${arrow.permission}'`));
        const object = sql`(${this.#place(arrow, mapping, row)} || ' ' || ${TableMapping.column(row, arrow.id)})`;

        return sql`(${Lookup.#follows(arrow, row)} AND ${listed(object, sql`${names}`)})`;
    }

    /** Key a step by what it decides and where its arrow starts. */
    static #stepKey({ kind, arrow }: Step): string {
        const { packageId, name } = arrow.target.policy.definition;
        const { permission, id, key, relation, scope } = arrow;

        return JSON.stringify([kind, packageId, name, permission, id, key, relation, scope]);
    }

    /** Read the object an arrow leads to from a row, absent for another type or none. */
    static #objectOf(
        { target, id, type, scope }: Arrow,
        mapping: TableMapping,
        row: Row,
    ): { readonly scope: string; readonly key: string } | undefined {
        // take none for an empty field, or an object of another type
        const { packageId, name } = target.policy.definition;
        const key = row[id];
        const isTyped =
            type === undefined || (row[type.packageId] === packageId && row[type.type] === name);
        if (typeof key !== "string" || !isTyped) {
            return undefined;
        }

        // place it as the query does
        const place =
            target.scope === undefined
                ? Scope.universe.id
                : type !== undefined
                  ? TableMapping.text(row, type.scope)
                  : (scope ?? TableMapping.scope(mapping, row));

        return { scope: place, key };
    }

    /** Select the columns that the access rules read of some rows in hand. */
    static #hand(mapping: TableMapping, rows: readonly Row[]): SQL {
        const references = Object.values(mapping.references ?? {});
        const columns = new Set([
            mapping.id,
            ...(mapping.scope === undefined ? [] : [mapping.scope]),
            ...(mapping.isShared === true ? ["packageId", "type"] : []),
            ...TableMapping.accessColumns(mapping),
            ...references.flatMap(({ packageId, type, scope, id }) => [packageId, type, scope, id]),
            ...(mapping.table === accessRelationship ? ["relation"] : []),
        ]);

        return rowsInHand(mapping.table, [...columns], rows);
    }

    /** Match some rows in hand by a condition, answering the positions of the matching ones. */
    async #match(
        mapping: TableMapping,
        rows: readonly Row[],
        condition: (lookup: Lookup, row: Table) => Promise<SQL>,
    ): Promise<{ readonly permitted: ReadonlySet<number>; readonly until: number | undefined }> {
        // select the rows as a table of their type
        const row = this.#alias(mapping.table, "access_decided");
        const source = Lookup.#hand(mapping, rows);

        // record what the decision reads
        const until = await this.#readRows(mapping, rows);

        // match them over the tables as the snapshot has them
        const position = sql`${sql.identifier(row[TABLE].name)}.${sql.identifier(ROW_POSITION)}`;
        const matched = await this.#snapshot.query(
            async (read) => {
                const where = await condition(this.#over(read), row);

                return sql`SELECT ${position} AS position FROM (${source}) AS ${row} WHERE ${where}`;
            },
            schema.object({ position: schema.number() }),
        );

        return { permitted: new Set(matched.map((each) => each.position)), until };
    }

    /** Reach the objects the caller's grant gives a permission on, directly or by a source. */
    #granted(
        permission: PermissionReference,
        object: GrantedObject,
        seen: ReadonlySet<string> = new Set(),
    ): Reach {
        // reach every object without a grant
        const { permissions } = this.#access;
        if (permissions === undefined) {
            return "all";
        }

        // match the objects of the entries giving the permission
        const entries = permissions
            .filter(
                (entry) =>
                    !GrantPermission.isOnApproval(entry) &&
                    GrantPermission.implies(entry.permission, permission),
            )
            .map((entry) => this.#entry(entry, permission, object));

        // add nothing for a source met again, whose entries are matched above
        const key = PermissionReference.key(permission);
        if (seen.has(key)) {
            return sql`false`;
        }
        const within = new Set([...seen, key]);

        // match the objects one of its sources is given on
        const sources = this.#authorizer.schema
            .sources(permission)
            .filter(({ where }) => where === undefined || object.row !== undefined)
            .map((source) => this.#source(source, permission, object, within));

        return Lookup.#union([...entries, ...sources]);
    }

    /** Reach the objects one grant entry covers. */
    #entry(
        entry: GrantPermission,
        permission: PermissionReference,
        { mapping, row, scope, id, isRelated = false }: GrantedObject,
    ): Reach {
        // require the entry's scope, or a scope the type reads through
        const conditions: Reach[] = [];
        if (entry.scope !== undefined) {
            const { scopes } = this.#access;
            const isAlong = this.#authorizer.schema
                .path(permission)
                .some((_, depth) => scopes[depth]?.id === entry.scope);
            const along = isAlong ? [this.#access.scope, entry.scope] : [entry.scope];
            conditions.push(
                typeof scope === "string"
                    ? along.includes(scope)
                        ? "all"
                        : sql`false`
                    : listed(scope, sql`${JSON.stringify(along)}`),
            );
        }

        // require the entry's object, and its condition on a row of the type itself
        if (entry.objectId !== undefined) {
            conditions.push(sql`${id} = ${entry.objectId}`);
        }
        if (entry.where !== undefined) {
            conditions.push(
                row === undefined || isRelated
                    ? sql`false`
                    : this.#resource(
                          { kind: "resource", condition: entry.where },
                          mapping,
                          row,
                          false,
                      ),
            );
        }

        return Lookup.#intersection(conditions);
    }

    /** Reach the objects the grant gives a source of a permission on. */
    #source(
        source: Source,
        permission: PermissionReference,
        object: GrantedObject,
        seen: ReadonlySet<string>,
    ): Reach {
        // refuse an object without a row, and a related one under a condition
        const { mapping, row, isRelated = false } = object;
        if (row === undefined || (isRelated && source.where !== undefined)) {
            return sql`false`;
        }
        const limited =
            source.where === undefined
                ? "all"
                : this.#resource(
                      { kind: "resource", condition: source.where },
                      mapping,
                      row,
                      false,
                  );

        // follow a source on the same object
        const { relation } = source;
        if (relation === undefined) {
            const same = { ...permission, name: source.permission };

            return Lookup.#intersection([limited, this.#granted(same, object, seen)]);
        }

        // follow a source on the related object of each type, which an earlier step decided
        const arrows = this.#isOwn(permission, mapping) ? this.#sourceArrows(source, mapping) : [];
        const reached = arrows.map((arrow) =>
            this.#allowed.has(Lookup.#stepKey({ kind: "grant", arrow }))
                ? this.#isAllowed("grant", arrow, mapping, row)
                : this.#isGivenThrough(arrow, mapping, row, seen),
        );

        return Lookup.#intersection([limited, Lookup.#union(reached)]);
    }

    /** List the arrows of a grant's source to the related object of each type. */
    #sourceArrows({ permission, relation }: Source, mapping: TableMapping): readonly Arrow[] {
        return relation === undefined
            ? []
            : this.#authorizer.schema.arrows(mapping, {
                  kind: "through",
                  relation,
                  permission,
                  transitive: false,
              });
    }

    /** Reach the rows of which an arrow leads to an object that the grant gives a permission on. */
    #isGivenThrough(
        arrow: Arrow,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
    ): Reach {
        // match the reference itself while its row decides nothing
        const { target } = arrow;
        const derived = target.policy.permission(arrow.permission);
        const place = this.#place(arrow, mapping, row);
        const scope = arrow.scope === ANY_SCOPE ? ANY_SCOPE : place;
        const column = TableMapping.column(row, arrow.id);
        const isDerived = this.#authorizer.schema.sources(derived).length > 0;
        if (arrow.key === target.id && !isDerived) {
            const related = {
                mapping: target,
                row: undefined,
                scope,
                id: column,
                isRelated: true,
            };

            return Lookup.#intersection([
                Lookup.#follows(arrow, row),
                this.#granted(derived, related, seen),
            ]);
        }

        // match the related row
        this.#record(target.table);
        const other = this.#alias(target.table, "access_grant_related");
        const given = this.#granted(
            derived,
            {
                mapping: target,
                row: other,
                scope,
                id: TableMapping.column(other, target.id),
                isRelated: true,
            },
            seen,
        );

        return sql`(${Lookup.#follows(arrow, row)} AND EXISTS (
            SELECT 1 FROM ${this.#from(other)}
            WHERE ${TableMapping.column(other, arrow.key)} = ${column}
                AND ${TableMapping.scopeColumn(other, target)} = ${place}
                AND ${Lookup.#typed(target, other)}
                AND ${given === "all" ? sql`true` : given}
        ))`;
    }

    /** Reach the rows a permission allows: its expression, or a role binding covering the row. */
    async #permission(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
    ): Promise<Reach> {
        // refuse a permission met again, which one statement cannot follow
        const key = PermissionReference.key(permission);
        if (seen.has(key)) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `permission '${permission.type}.${permission.name}' is invalid: it leads back to itself through a rule that is no union`,
            );
        }

        // climb from the row where the permission leads back to itself, else reach it at once
        const cycle: PermissionCycle = this.#isOwn(permission, mapping)
            ? this.#authorizer.schema.cycle(permission)
            : new Map();
        const within = new Set([...seen, key, ...cycle.keys()]);

        return cycle.size === 0
            ? await this.#rooted(permission, mapping, row, within, cycle)
            : await this.#climb(permission, mapping, row, within, cycle);
    }

    /** Reach the rows in the scopes of the chain and above it, all of a published type. */
    #chained(mapping: TableMapping, row: Table): Reach {
        const scopes = new Set(this.#access.scopes.flatMap(({ id, scope }) => [id, scope]));

        return this.#placed([...scopes], mapping, row);
    }

    /** Reach the rows living in one of some scopes, every row of a type publishing to the chain. */
    #placed(scopes: readonly string[], mapping: TableMapping, row: Table): Reach {
        if (scopes.length === 0) {
            return sql`false`;
        } else if (mapping.scope === undefined || mapping.policy.publishesTo(this.#access)) {
            return "all";
        }

        return listed(TableMapping.scopeColumn(row, mapping), sql`${JSON.stringify(scopes)}`);
    }

    /** Reach the rows a permission allows apart from its arrows within a cycle. */
    async #rooted(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle: PermissionCycle,
    ): Promise<Reach> {
        // reach the rows of the scopes the caller owns, and the open ones a role on them covers
        const { permitted, owned } = this.#access.covered(permission);
        const chained = Lookup.#union([
            this.#placed(owned, mapping, row),
            Lookup.#intersection([
                this.#placed(permitted, mapping, row),
                permitted.length === 0 ? sql`false` : this.#open(mapping, row),
            ]),
        ]);

        // reach the rows of each branch, another type's by the sets of the chain, and those a grant reaches
        const { schema: declared } = this.#authorizer;
        const branches = this.#isOwn(permission, mapping)
            ? AccessSchema.branches(declared.expression(permission))
            : declared.chainSets(permission);
        const reached = await Promise.all(
            branches.map((branch) => this.#expression(branch, mapping, row, seen, false, cycle)),
        );
        const grants = await this.#grants(permission, mapping, row, seen);

        return Lookup.#union([...reached, grants, chained]);
    }

    /** Reach the rows from which a cycle's arrows lead up to an allowed object. */
    async #climb(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle: PermissionCycle,
    ): Promise<Reach> {
        // reach the row by the permissions of the cycle on the row itself
        const { schema: declared } = this.#authorizer;
        const { dialect } = this.#snapshot.database;
        const own = this.#united(permission).filter((each) =>
            cycle.has(PermissionReference.key(each)),
        );
        const reached = await Promise.all(
            own.map((each) => this.#rooted(each, mapping, row, seen, cycle)),
        );

        // step along each arrow of the cycle, first from the row
        const up = this.#walk();
        const within = (at: PermissionReference, source: TableMapping) =>
            AccessSchema.branches(declared.expression(at))
                .flatMap((branch) => declared.arrows(source, branch))
                .map((arrow) => {
                    const target = arrow.target.policy.permission(arrow.permission);

                    return { arrow, to: PermissionReference.key(target) };
                })
                .filter(({ to }) => cycle.has(to));
        const starts = own.flatMap((each) =>
            within(each, mapping).map(({ arrow, to }) => this.#start(arrow, mapping, row, to)),
        );
        const steps = [...cycle].flatMap(([key, { permission: at, mapping: source }]) => {
            // step to another permission of the same object too
            const tables = dialect === "sqlite" ? sql`FROM ${up}` : sql``;
            const same = AccessSchema.branches(declared.expression(at)).flatMap((branch) => {
                const to =
                    branch.kind === "permission"
                        ? PermissionReference.key({ ...at, name: branch.name })
                        : undefined;

                return to !== undefined && cycle.has(to)
                    ? [
                          sql`SELECT ${to} AS node, ${up}.scope AS scope, ${up}.id AS id
                            ${tables} WHERE ${up}.node = ${key}`,
                      ]
                    : [];
            });

            return [
                ...same,
                ...within(at, source).map(({ arrow, to }) =>
                    this.#step(up, key, source, arrow, to),
                ),
            ];
        });

        // match an object on the way that its permission allows apart from the cycle
        const roots = await Promise.all(
            [...cycle].map(async ([key, { permission: at, mapping: source }]) => {
                // match the object a walk is at
                this.#record(source.table);
                const root = this.#alias(source.table, "access_candidate_root");
                const allowed = await this.#rooted(at, source, root, seen, cycle);

                return sql`(${up}.node = ${key} AND EXISTS (
                    SELECT 1 FROM ${this.#from(root)}
                    WHERE ${TableMapping.scopeColumn(root, source)} = ${up}.scope
                        AND ${TableMapping.column(root, source.id)} = ${up}.id
                        AND ${Lookup.#typed(source, root)}
                        AND ${allowed === "all" ? sql`true` : allowed}
                ))`;
            }),
        );

        return Lookup.#union([...reached, this.#climbed(up, starts, steps, roots)]);
    }

    /** Reach the rows that are neither limited nor in a limited object, at any depth. */
    #open(mapping: TableMapping, row: Table): Reach {
        // require the row itself to be open
        const limit = this.#limit(mapping, row);
        const conditions: Reach[] = limit === undefined ? [] : [sql`NOT coalesce(${limit}, false)`];

        // require each object the row is in to be open, walking up where a type may be in itself
        const { schema: declared } = this.#authorizer;
        const containers = declared.containers(mapping);
        if (containers.some(({ target }) => declared.isInside(target, mapping))) {
            conditions.push(this.#openAbove(mapping, row));
        } else {
            conditions.push(...containers.map((arrow) => this.#openIn(arrow, mapping, row)));
        }

        return Lookup.#intersection(conditions);
    }

    /** Reach the rows whose object along an arrow exists and is open, or that have none. */
    #openIn(arrow: Arrow, mapping: TableMapping, row: Table): SQL {
        // match the object among those an earlier step found open
        const { target } = arrow;
        const isNone = sql`NOT coalesce(${Lookup.#follows(arrow, row)}, false)`;
        if (this.#isStep("open", arrow)) {
            return sql`(${isNone} OR ${this.#isAllowed("open", arrow, mapping, row)})`;
        }

        // match the object among the open ones
        this.#record(target.table);
        const container = this.#alias(target.table, "access_candidate_container");
        const open = this.#open(target, container);

        return sql`(${isNone} OR EXISTS (
            SELECT 1 FROM ${this.#from(container)}
            WHERE ${TableMapping.column(container, arrow.key)} = ${TableMapping.column(row, arrow.id)}
                AND ${TableMapping.scopeColumn(container, target)} = ${this.#place(arrow, mapping, row)}
                AND ${Lookup.#typed(target, container)}
                AND ${open === "all" ? sql`true` : open}
        ))`;
    }

    /** Reach the rows with no limited or missing object on the way up through what they are in. */
    #openAbove(mapping: TableMapping, row: Table): SQL {
        // step from the row, then from each object, to what it is in
        const { schema: declared } = this.#authorizer;
        const up = this.#walk();
        const types = declared.enclosing(mapping);
        const starts = declared
            .containers(mapping)
            .map((arrow) => this.#start(arrow, mapping, row, Lookup.#typeKey(arrow.target)));
        const steps = types.flatMap((source) =>
            declared
                .containers(source)
                .map((arrow) =>
                    this.#step(
                        up,
                        Lookup.#typeKey(source),
                        source,
                        arrow,
                        Lookup.#typeKey(arrow.target),
                    ),
                ),
        );

        // find an object on the way that is limited or gone
        const closed = types.map((source) => {
            // match an object of the type that is gone or limited
            this.#record(source.table);
            const object = this.#alias(source.table, "access_candidate_container");
            const limit = this.#limit(source, object);

            return sql`(${up}.node = ${Lookup.#typeKey(source)} AND NOT EXISTS (
                SELECT 1 FROM ${this.#from(object)}
                WHERE ${TableMapping.scopeColumn(object, source)} = ${up}.scope
                    AND ${TableMapping.column(object, source.id)} = ${up}.id
                    AND ${Lookup.#typed(source, object)}
                    AND ${limit === undefined ? sql`true` : sql`NOT coalesce(${limit}, false)`}
            ))`;
        });

        return sql`NOT ${this.#climbed(up, starts, steps, closed)}`;
    }

    /** Key a type as a node of a walk. */
    static #typeKey({ policy }: TableMapping): string {
        return ObjectTypeReference.key(policy.typeReference);
    }

    /** Name one walk up from a row. */
    #walk(): SQL {
        this.#aliases += 1;

        return sql`${sql.identifier(`access_candidate_up_${this.#aliases}`)}`;
    }

    /** Select the object an arrow leads to from a row, as the start of a walk. */
    #start(arrow: Arrow, mapping: TableMapping, row: Table, to: string, from = sql``): SQL {
        // place the arrow's object
        const place = this.#place(arrow, mapping, row);
        const id = this.#identified(arrow, place, TableMapping.column(row, arrow.id));

        return sql`SELECT CAST(${to} AS TEXT) AS node, CAST(${place} AS TEXT) AS scope, CAST(${id} AS TEXT) AS id
            ${from} WHERE ${Lookup.#follows(arrow, row)}`;
    }

    /** Select the object an arrow leads to from the object a walk is at. */
    #step(up: SQL, node: string, source: TableMapping, arrow: Arrow, to: string): SQL {
        // place the arrow's object
        this.#record(source.table);
        const step = this.#alias(source.table, "access_candidate_step");
        const place = this.#place(arrow, source, step);
        const id = this.#identified(arrow, place, TableMapping.column(step, arrow.id));
        const { dialect } = this.#snapshot.database;
        const tables = dialect === "sqlite" ? sql`${up}, ${this.#from(step)}` : this.#from(step);

        return sql`SELECT ${to} AS node, ${place} AS scope, ${id} AS id
            FROM ${tables}
            WHERE ${up}.node = ${node}
                AND ${TableMapping.scopeColumn(step, source)} = ${up}.scope
                AND ${TableMapping.column(step, source.id)} = ${up}.id
                AND ${Lookup.#typed(source, step)}
                AND ${Lookup.#follows(arrow, step)}`;
    }

    /** Match the rows from which a walk along some steps meets an object. */
    #climbed(up: SQL, starts: readonly SQL[], steps: readonly SQL[], met: readonly SQL[]): Reach {
        // meet nothing without a start
        if (starts.length === 0) {
            return sql`false`;
        }

        return sql`EXISTS (
            WITH RECURSIVE ${up}(node, scope, id) AS (
                ${sql.join(starts, sql` UNION `)} UNION ${this.#recursion(up, steps)}
            )
            SELECT 1 FROM ${up} WHERE ${sql.join(met, sql` OR `)}
        )`;
    }

    /** Take every step of a walk from the objects it is at. */
    #recursion(up: SQL, steps: readonly SQL[]): SQL {
        // follow each step on its own in SQLite, and all in one lateral join in PostgreSQL
        return this.#snapshot.database.dialect === "sqlite"
            ? sql.join(steps, sql` UNION `)
            : sql`SELECT step.node, step.scope, step.id FROM ${up}
                CROSS JOIN LATERAL (${sql.join(steps, sql` UNION ALL `)}) AS step`;
    }

    /** Match the rows that take only the roles on themselves, absent for a type without a limit. */
    #limit(mapping: TableMapping, row: Table): SQL | undefined {
        // match the type's limit, every row where the table lacks its attributes
        const condition = mapping.policy.definition.limit;
        if (condition === undefined) {
            return undefined;
        }
        const reach = this.#resource({ kind: "resource", condition }, mapping, row, true);

        return reach === "all" ? sql`true` : reach;
    }

    /** Reach the rows one expression allows, widening to all where it cannot follow back. */
    async #expression(
        expression: AccessExpression,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        isExcluded = false,
        cycle?: PermissionCycle,
    ): Promise<Reach> {
        switch (expression.kind) {
            case "none":
                return sql`false`;
            case "union":
                return Lookup.#union(
                    await Promise.all(
                        expression.expressions.map((child) =>
                            this.#expression(child, mapping, row, seen, isExcluded),
                        ),
                    ),
                );
            case "intersection":
                return Lookup.#intersection(
                    await Promise.all(
                        expression.expressions.map((child) =>
                            this.#expression(child, mapping, row, seen, isExcluded),
                        ),
                    ),
                );
            case "exclusion": {
                const [include, exclude] = await Promise.all([
                    this.#expression(expression.include, mapping, row, seen, isExcluded),
                    this.#expression(expression.exclude, mapping, row, seen, !isExcluded),
                ]);

                return exclude === "all"
                    ? sql`false`
                    : Lookup.#intersection([include, sql`NOT coalesce(${exclude}, false)`]);
            }
            case "permission":
                // leave a permission of the cycle to the climb
                if (
                    cycle?.has(
                        PermissionReference.key(mapping.policy.permission(expression.name)),
                    ) === true
                ) {
                    return sql`false`;
                }

                return this.#permission(
                    mapping.policy.permission(expression.name),
                    mapping,
                    row,
                    seen,
                );
            case "resource":
                return this.#resource(expression, mapping, row, isExcluded);
            case "context":
                return this.#context(expression, mapping);
            case "member":
                return this.#access.isMember() ? "all" : sql`false`;
            case "relation":
                return this.#relation(expression.name, mapping, row);
            case "through":
                return this.#through(expression, mapping, row, seen, cycle);
            case "contained":
                return this.#contained(expression, mapping, row);
            case "subjectSet":
                return this.#subjectSet(expression, mapping, row);
            case "self":
                return this.#self(mapping, row);
            case "granters":
            case "readers":
                return this.#along(expression, mapping, row, seen, cycle);
        }
    }

    /** Reach the scopes the caller is inside, or the rows living in them. */
    #contained(
        { principals }: Extract<AccessExpression, { kind: "contained" }>,
        mapping: TableMapping,
        row: Table,
    ): Reach {
        // require a principal of the named types
        const { authority } = this.#access;
        const isNamed =
            principals === undefined ||
            principals.some((type) => authority.matches({ ...type, scope: "*", id: "*" }));
        if (!isNamed) {
            return sql`false`;
        }

        // match the scopes themselves, a global one by its universe reference too
        const { definition } = mapping.policy;
        if (definition.scope === true) {
            const at = (scope: SQLWrapper) =>
                authority.match({
                    packageId: sql`${definition.packageId}`,
                    type: sql`${definition.name}`,
                    scope,
                    id: TableMapping.column(row, mapping.id),
                    relation: sql`${CONTAINED}`,
                });
            const own = at(TableMapping.scopeColumn(row, mapping));

            return definition.isGlobal === true
                ? sql`(${own} OR ${at(sql`${Scope.universe.id}`)})`
                : own;
        }

        // match the rows living in a scope the caller is inside
        const scopes = authority.subjects.filter((subject) => subject.relation === CONTAINED);

        return listed(
            TableMapping.scopeColumn(row, mapping),
            sql`${JSON.stringify(scopes.map(({ id }) => id))}`,
        );
    }

    /** Reach the rows of the scopes where the caller is in one object's subject set. */
    #subjectSet(
        expression: Extract<AccessExpression, { kind: "subjectSet" }>,
        mapping: TableMapping,
        row: Table,
    ): Reach {
        // list the scopes of the caller's memberships in the set
        const { object, id, relation } = expression;
        const scopes = this.#access.authority.subjects
            .filter(
                (subject) =>
                    subject.packageId === object.packageId &&
                    subject.type === object.type &&
                    subject.id === id &&
                    subject.relation === relation,
            )
            .map((subject) => subject.scope);
        if (scopes.length === 0) {
            return sql`false`;
        }

        // match the rows of those scopes, or of the scopes below them
        const scope = TableMapping.scopeColumn(row, mapping);

        return expression.scope === "row"
            ? listed(scope, sql`${JSON.stringify(scopes)}`)
            : this.#within(scope, scopes);
    }

    /** Reach every row when the request meets a condition over its attributes, else none. */
    #context(expression: ConditionExpression, mapping: TableMapping): Reach {
        const match = Predicate.compile(mapping.policy.resolve(expression));

        return Tree.permits({ kind: "context", match }, this.#access) ? "all" : sql`false`;
    }

    /** Reach the rows meeting a condition over their attributes. */
    #resource(
        expression: ConditionExpression,
        mapping: TableMapping,
        row: Table,
        isExcluded: boolean,
    ): Reach {
        // exclude every row of a table without the attributes, and include none
        const predicate = mapping.policy.resolve(expression);
        if (!TableMapping.decides(mapping, predicate)) {
            return isExcluded ? "all" : sql`false`;
        }

        // match the condition over the row's columns and the request's attributes
        const context = this.#access.context;
        const binding: Binding<SQLWrapper> = {
            field: (name) => TableMapping.column(row, TableMapping.attribute(mapping, name)),
            placeholder: (name) => AccessContext.attribute(context, name),
            exists: (via) => {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `policy conditions cannot follow relations: '${via}'`,
                );
            },
            search: () => {
                throw AccessError.of("DECLARATION_BROKEN", "policy conditions cannot search");
            },
        };

        return sql`coalesce(${Predicate.render(predicate, binding)}, false)`;
    }

    /** Reach the rows with the caller as a relation's subject, in a field or a relationship. */
    #relation(name: string, mapping: TableMapping, row: Table): Reach {
        // match the caller in a field or relationship
        const { authority } = this.#access;
        const definition = mapping.policy.definition;
        const field = mapping.relations[name];
        const sets = authority.subjects
            .filter(
                (subject) =>
                    subject.relation === name &&
                    subject.packageId === definition.packageId &&
                    subject.type === definition.name,
            )
            .map((subject) => subject.id);
        const held =
            sets.length === 0
                ? sql`false`
                : listed(TableMapping.column(row, mapping.id), sql`${JSON.stringify(sets)}`);
        if (field !== undefined) {
            return sql`(${this.#field(name, field, mapping, row)} OR ${held})`;
        }

        // match a relationship of the caller on the row through the relation
        this.#record(accessRelationship);
        const relationship = this.#alias(accessRelationship, "access_candidate_relationship");

        return sql`(EXISTS (
            SELECT 1 FROM ${this.#from(relationship)}
            WHERE ${relationship.objectScope} = ${TableMapping.scopeColumn(row, mapping)}
                AND ${relationship.objectPackageId} = ${definition.packageId}
                AND ${relationship.objectType} = ${definition.name}
                AND ${relationship.objectId} = ${TableMapping.column(row, mapping.id)}
                AND ${relationship.relation} = ${name}
                AND ${this.#accepted(name, mapping, relationship)}
                AND ${this.#matching(relationship)}
        ) OR ${held})`;
    }

    /** Match the relationships of the caller that apply to the request. */
    #matching(relationship: RelationshipColumnMap): SQL {
        const { authority, context } = this.#access;
        const applying = TupleCondition.where(relationship, TupleCondition.values(context));

        return sql`(${authority.matchRelationship(relationship)} AND ${applying})`;
    }

    /** Match the relationships with a subject the relation accepts, as `accepts` decides. */
    #accepted(name: string, mapping: TableMapping, relationship: RelationshipColumnMap): SQL {
        const { subjects } = this.#authorizer.schema.relation(mapping.policy, name);
        const accepted = subjects.map((type) => {
            const isSet =
                type.relation === undefined
                    ? sql`${relationship.subjectRelation} IS NULL`
                    : sql`${relationship.subjectRelation} = ${type.relation}`;
            const isAny =
                type.wildcard === true
                    ? sql`(${relationship.subjectId} = '*' OR ${relationship.subjectScope} = '*')`
                    : sql`(${relationship.subjectId} <> '*' AND ${relationship.subjectScope} <> '*')`;

            return sql`(${relationship.subjectPackageId} = ${type.packageId}
                AND ${relationship.subjectType} = ${type.type} AND ${isSet} AND ${isAny})`;
        });

        return accepted.length === 0 ? sql`false` : sql`(${sql.join(accepted, sql` OR `)})`;
    }

    /** Match a field's subject against the caller: typed columns, or an identifier of one type. */
    #field(
        name: string,
        field: TableMapping["relations"][string],
        mapping: TableMapping,
        row: Table,
    ): SQL {
        // match a subject by the type, scope and relation in the row's columns
        const { authority } = this.#access;
        const id = TableMapping.column(row, field.column);
        const typed = field.subject;
        if (typed !== undefined) {
            const subject = {
                packageId: TableMapping.column(row, typed.packageId),
                type: TableMapping.column(row, typed.type),
                scope: TableMapping.column(row, typed.scope),
                id,
            };
            const relation =
                typed.relation === undefined ? undefined : TableMapping.column(row, typed.relation);

            return relation === undefined
                ? sql`coalesce(${authority.match(subject)}, false)`
                : sql`coalesce((
                    (${relation} IS NULL AND ${authority.match(subject)})
                    OR (${relation} IS NOT NULL AND ${authority.match({ ...subject, relation })})
                ), false)`;
        }

        // match the one subject type of a field
        const type = this.#authorizer.schema.onlySubject(mapping.policy, name);
        const subject = {
            packageId: sql`${type.packageId}`,
            type: sql`${type.type}`,
            scope:
                field.scope === undefined
                    ? TableMapping.scopeColumn(row, mapping)
                    : sql`${field.scope}`,
            id,
            ...(type.relation === undefined ? {} : { relation: sql`${type.relation}` }),
        };

        return sql`coalesce(${authority.match(subject)}, false)`;
    }

    /** Reach the rows whose related object has a permission, each hop its own statement. */
    async #through(
        expression: ThroughExpression,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle?: PermissionCycle,
    ): Promise<Reach> {
        // reach the rows of the caller's scope when its enclosing object has the permission
        const { relation, permission } = expression;
        if (mapping.policy.definition.relations[relation]?.isScope === true) {
            return this.#enclosing(expression, mapping, row);
        }

        // reach through the row's columns
        const field = mapping.relations[relation];
        if (field !== undefined && !expression.transitive) {
            return this.#along(expression, mapping, row, seen, cycle);
        }

        // select the related objects of each type with the permission
        const { schema: declared } = this.#authorizer;
        const subjects = declared
            .relation(mapping.policy, relation)
            .subjects.filter((subject) => subject.relation === undefined);
        const targets = subjects.flatMap((subject) => declared.mapping(subject) ?? []);
        const reached = await Promise.all(
            targets.map(async (target): Promise<Reach> => {
                // select the objects of the type with the permission
                const related = (isPropagated = false) =>
                    this.#related(
                        target,
                        target.id,
                        (other) =>
                            this.#permission(
                                target.policy.permission(permission),
                                target,
                                other,
                                seen,
                            ),
                        isPropagated,
                    );

                // follow the row's relationships
                if (field === undefined) {
                    return await this.#relationships(relation, target, mapping, row, related);
                }

                // follow the row's ancestors
                const ids = await related();

                return this.#descending(
                    relation,
                    mapping,
                    row,
                    (scope, id) => sql`(${scope}, ${id}) IN (${ids})`,
                );
            }),
        );

        return Lookup.#union(reached);
    }

    /** Reach the rows of which an arrow of a branch leads to an object with its permission. */
    async #along(
        branch: AccessExpression,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle?: PermissionCycle,
    ): Promise<Reach> {
        const arrows = this.#authorizer.schema.arrows(mapping, branch);
        const reached = await Promise.all(
            arrows.map(async (arrow): Promise<Reach> => {
                // leave an arrow of the cycle to the climb
                const permission = arrow.target.policy.permission(arrow.permission);
                if (cycle?.has(PermissionReference.key(permission)) === true) {
                    return sql`false`;
                }

                // match the object among those an earlier step allowed
                if (this.#isStep("permission", arrow)) {
                    return this.#isAllowed("permission", arrow, mapping, row);
                }

                // match the object among those with the permission
                const objects = await this.#related(arrow.target, arrow.key, (other) =>
                    this.#permission(permission, arrow.target, other, seen),
                );
                const place = this.#place(arrow, mapping, row);

                return sql`(${Lookup.#follows(arrow, row)}
                    AND (${place}, ${TableMapping.column(row, arrow.id)}) IN (${objects}))`;
            }),
        );

        return Lookup.#union(reached);
    }

    /** Match the rows an arrow holds for: with an object of its type, and with its relation. */
    static #follows({ target, id, type, relation }: Arrow, row: Table): SQL {
        // require an object of the arrow's type
        const { packageId, name } = target.policy.definition;
        const conditions = [sql`${TableMapping.column(row, id)} IS NOT NULL`];
        if (type !== undefined) {
            conditions.push(
                sql`${TableMapping.column(row, type.packageId)} = ${packageId}`,
                sql`${TableMapping.column(row, type.type)} = ${name}`,
            );
        }

        // require the relation the arrow holds for
        if (relation !== undefined && (relation.isListed || relation.names.length > 0)) {
            const names = sql`${JSON.stringify(relation.names)}`;
            const isListed = sql`coalesce(${listed(TableMapping.column(row, relation.column), names)}, false)`;
            conditions.push(relation.isListed ? isListed : sql`NOT ${isListed}`);
        }

        return sql`(${sql.join(conditions, sql` AND `)})`;
    }

    /** Read the scope an arrow's object lives in, the universe for a global type. */
    #place(
        { target, scope, type, id, key }: Pick<Arrow, "target" | "scope" | "type" | "id" | "key">,
        mapping: TableMapping,
        row: Table,
    ): SQL {
        // read a typed reference's scope from its row
        if (target.scope === undefined) {
            return sql`${Scope.universe.id}`;
        } else if (type !== undefined) {
            return sql`${TableMapping.column(row, type.scope)}`;
        }
        // find the object of a reference into any scope
        else if (scope === ANY_SCOPE) {
            this.#record(target.table);
            const placed = this.#alias(target.table, "access_candidate_placed");

            return sql`(SELECT ${TableMapping.scopeColumn(placed, target)} FROM ${this.#from(placed)}
                WHERE ${TableMapping.column(placed, key)} = ${TableMapping.column(row, id)}
                    AND ${Lookup.#typed(target, placed)})`;
        }

        return sql`${scope ?? TableMapping.scopeColumn(row, mapping)}`;
    }

    /** Read the identifier of an arrow's object from the identifier or key in a row. */
    #identified({ target, key }: Arrow, place: SQL, column: SQLWrapper): SQL {
        if (key === target.id) {
            return sql`${column}`;
        }
        this.#record(target.table);
        const keyed = this.#alias(target.table, "access_candidate_key");

        return sql`(SELECT ${TableMapping.column(keyed, target.id)} FROM ${this.#from(keyed)}
            WHERE ${TableMapping.column(keyed, key)} = ${column}
                AND ${TableMapping.scopeColumn(keyed, target)} = ${place}
                AND ${Lookup.#typed(target, keyed)})`;
    }

    /** Select the scope and a column of a type's rows a condition reaches. */
    async #related(
        target: TableMapping,
        column: string,
        reach: (row: Table) => Promise<Reach>,
        isPropagated = false,
    ): Promise<SQL> {
        // reach the rows, those published below their scope alone where asked
        this.#record(target.table);
        const row = this.#alias(target.table, "access_candidate_hop");
        const reached = await reach(row);
        const propagated = isPropagated ? TableMapping.propagated(target, row) : sql`true`;

        return sql`SELECT ${TableMapping.scopeColumn(row, target)}, ${TableMapping.column(row, column)}
            FROM ${this.#from(row)}
            WHERE ${Lookup.#typed(target, row)} AND ${propagated}
                AND ${reached === "all" ? sql`true` : reached}`;
    }

    /** Reach the rows of the chain's scopes whose enclosing objects give a permission. */
    async #enclosing(
        expression: ThroughExpression,
        mapping: TableMapping,
        row: Table,
    ): Promise<Reach> {
        // decide each scope of the chain once
        const { packageId, name } = mapping.policy.definition;
        const key = JSON.stringify([packageId, name, expression.relation, expression.permission]);
        const known = this.#enclosed.get(key) ?? this.#enclosingScopes(expression, mapping);
        this.#enclosed.set(key, known);

        return listed(TableMapping.scopeColumn(row, mapping), sql`${JSON.stringify(await known)}`);
    }

    /** List the chain's scopes whose enclosing objects give the caller a permission. */
    async #enclosingScopes(
        expression: ThroughExpression,
        mapping: TableMapping,
    ): Promise<readonly string[]> {
        // find the objects deciding each scope
        const { authority, scopes } = this.#access;
        const decided = scopes.map((scope, depth) => ({
            scope: scope.id,
            steps: this.#authorizer.schema.chainSteps(
                mapping.policy,
                expression,
                scopes.slice(depth),
            ),
        }));

        // read the caller's relationships on them
        const objects = [
            ...new Set(decided.flatMap(({ steps }) => steps.map(({ object }) => object.id))),
        ];
        this.#record(accessRelationship);
        const relationship = this.#alias(accessRelationship, "access_candidate_enclosing");
        const rows =
            objects.length === 0
                ? []
                : await this.#snapshot.query(
                      async (read) => {
                          const over = this.#over(read);

                          return sql`SELECT ${relationship.objectPackageId} AS "packageId", ${relationship.objectType} AS "type",
                              ${relationship.objectScope} AS "scope", ${relationship.objectId} AS "id",
                              ${relationship.relation} AS "relation"
                          FROM ${over.#from(relationship)}
                          WHERE ${listed(relationship.objectId, sql`${JSON.stringify(objects)}`)}
                              AND ${relationship.relation} IS NOT NULL AND ${this.#matching(relationship)}`;
                      },
                      schema.object({
                          packageId: schema.string(),
                          type: schema.string(),
                          scope: schema.string(),
                          id: schema.string(),
                          relation: schema.string(),
                      }),
                  );

        // allow a scope by a relationship on a deciding object, or by being inside it
        const isAllowed = ({
            object,
            relations,
            contained,
        }: Omit<ChainStep, "type"> & { readonly object: ObjectReference }) =>
            rows.some(
                (each) =>
                    each.packageId === object.packageId &&
                    each.type === object.type &&
                    each.scope === object.scope &&
                    each.id === object.id &&
                    relations.includes(each.relation),
            ) ||
            (contained !== undefined &&
                authority.matches({ ...object, relation: CONTAINED }) &&
                (contained.principals === undefined ||
                    contained.principals.some((type) =>
                        authority.matches({ ...type, scope: "*", id: "*" }),
                    )));

        return decided.flatMap(({ scope, steps }) => (steps.some(isAllowed) ? [scope] : []));
    }

    /** Reach the rows related through relationships to an object they may reach. */
    async #relationships(
        relation: string,
        target: TableMapping,
        mapping: TableMapping,
        row: Table,
        reached: (isPropagated?: boolean) => Promise<SQL>,
    ): Promise<SQL> {
        // match the objects living in the row's scope, or in none
        const relationship = this.#alias(accessRelationship, "access_candidate_arrow");
        const scope = TableMapping.scopeColumn(row, mapping);
        const subject = sql`(${relationship.subjectScope}, ${relationship.subjectId})`;
        const isHere =
            target.scope === undefined
                ? sql`${subject} IN (${await reached()})`
                : sql`(${relationship.subjectScope} = ${scope} AND ${subject} IN (${await reached()}))`;

        // match the propagated objects of the scopes above
        const canPropagate =
            target.scope !== undefined &&
            (target.propagated !== undefined || target.policy.definition.scope === true);
        const here = this.#alias(Scope.table, "access_candidate_scope");
        const above = sql.identifier("access_candidate_ancestor");
        const isAbove = canPropagate
            ? sql`(${subject} IN (${await reached(true)}) AND EXISTS (
                SELECT 1 FROM ${this.#from(here)}
                WHERE ${here.scope} = ${scope} AND EXISTS (
                    SELECT 1 FROM ${textElements(here.ancestors, "access_candidate_ancestor")}
                    WHERE ${above}.value = ${relationship.subjectScope}
                )
            ))`
            : sql`false`;

        // match a relationship from the row to one of them
        this.#record(accessRelationship);
        const { definition } = mapping.policy;
        const type = target.policy.definition;

        return sql`EXISTS (
            SELECT 1 FROM ${this.#from(relationship)}
            WHERE ${relationship.objectScope} = ${scope}
                AND ${relationship.objectPackageId} = ${definition.packageId}
                AND ${relationship.objectType} = ${definition.name}
                AND ${relationship.objectId} = ${TableMapping.column(row, mapping.id)}
                AND ${relationship.relation} = ${relation}
                AND ${relationship.subjectPackageId} = ${type.packageId}
                AND ${relationship.subjectType} = ${type.name}
                AND ${relationship.subjectRelation} IS NULL
                AND ${TupleCondition.where(relationship, TupleCondition.values(this.#access.context))}
                AND (${isHere} OR ${isAbove})
        )`;
    }

    /** Reach the rows below the rows a start matches, walking the relation's column down. */
    #descending(
        relation: string,
        mapping: TableMapping,
        row: Table,
        start: (scope: SQLWrapper, id: SQLWrapper) => SQL,
    ): SQL {
        // walk down from the start's rows through the relation's column, a cycle ending the walk
        const { column } = TableMapping.field(mapping, relation);
        this.#record(mapping.table);
        const step = this.#alias(mapping.table, "access_candidate_step");
        const below = sql.identifier("access_candidate_below");
        const reached = sql`SELECT ${TableMapping.scopeColumn(step, mapping)} AS scope, ${TableMapping.column(step, mapping.id)} AS id FROM ${this.#from(step)}`;
        const parent = TableMapping.column(step, column);

        // stop the walk at limited rows
        const limit = this.#limit(mapping, step);
        const open = limit === undefined ? sql`true` : sql`NOT ${limit}`;

        // match a row in a start, or in a row the walk reached, one walk for all rows
        const scope = TableMapping.scopeColumn(row, mapping);
        const above = TableMapping.column(row, column);
        const isLimited = this.#limit(mapping, row);

        return sql`(${isLimited === undefined ? sql`true` : sql`NOT ${isLimited}`} AND (
            ${start(scope, above)} OR (${scope}, ${above}) IN (
                WITH RECURSIVE ${below}(scope, id) AS (
                    ${reached} WHERE ${start(TableMapping.scopeColumn(step, mapping), parent)} AND ${open}
                    UNION ${reached} INNER JOIN ${below} ON ${parent} = ${below}.id
                        AND ${TableMapping.scopeColumn(step, mapping)} = ${below}.scope
                        WHERE ${open}
                )
                SELECT ${below}.scope, ${below}.id FROM ${below}
            )
        ))`;
    }

    /** Reach the rows a grant of the permission sits on, or above them. */
    async #grants(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
    ): Promise<Reach> {
        // match a grant on the row, or on a tree ancestor of an unlimited row
        const grant = (scope: SQLWrapper, id: SQLWrapper) =>
            this.#grant(permission, mapping, scope, id);
        const own = grant(
            TableMapping.scopeColumn(row, mapping),
            TableMapping.column(row, mapping.id),
        );
        const { parent } = mapping;
        const isTree = parent !== undefined && TableMapping.selfRelations(mapping).includes(parent);
        const arrows: Reach[] = isTree ? [this.#descending(parent, mapping, row, grant)] : [];

        // reach the rows of a scope with a grant, or below one
        const scopes = this.#scopes(permission);
        if (mapping.scope !== undefined && scopes.length > 0) {
            const inside = this.#within(TableMapping.scopeColumn(row, mapping), scopes);
            arrows.push(Lookup.#intersection([inside, this.#open(mapping, row)]));
        }

        // reach the rows whose owner parent or owner a grant reaches
        for (const relation of [isTree ? undefined : parent, mapping.owner]) {
            if (relation !== undefined) {
                arrows.push(
                    await this.#ownerGrants(permission, mapping, row, relation, scopes, seen),
                );
            }
        }

        // keep the inherited grants off limited rows
        const limit = this.#limit(mapping, row);
        const inherited = Lookup.#union(arrows);
        const kept =
            limit === undefined
                ? inherited
                : inherited === "all"
                  ? sql`NOT ${limit}`
                  : sql`(NOT ${limit} AND ${inherited})`;

        return Lookup.#union([own, kept]);
    }

    /** Match the objects of a type that a role gives the permission on, but a role made inside. */
    #grant(
        permission: PermissionReference,
        mapping: TableMapping,
        scope: SQLWrapper,
        id: SQLWrapper,
    ): SQL {
        // list the objects of the type the resolved bindings give the permission on, leaving out a
        //  member's shares once they have no role on the scope
        const definition = mapping.policy.definition;
        const isMember = this.#access.isMember();
        const resolved = this.#access.bindings
            .filter(
                (binding) =>
                    binding.object.packageId === definition.packageId &&
                    binding.object.type === definition.name &&
                    (!binding.isMemberOnly || isMember) &&
                    !Relationship.isInside(binding) &&
                    this.#access.binds({ id: binding.roleId, binding: binding.id, permission }),
            )
            .map((binding) => binding.object.id);

        // select this database's grants of the roles giving the permission
        this.#record(accessRelationship);
        const relationship = this.#alias(accessRelationship, "access_candidate_grant");
        const roles = JSON.stringify(this.#access.roles(permission));
        const stored = sql`(${scope}, ${id}) IN (
            SELECT ${relationship.objectScope}, ${relationship.objectId} FROM ${this.#from(relationship)}
            WHERE ${relationship.objectPackageId} = ${definition.packageId}
                AND ${relationship.objectType} = ${definition.name}
                AND ${listed(relationship.roleId, sql`${roles}`)}
                AND NOT ${Relationship.insideCondition(relationship)}
                AND ${this.#matching(relationship)}
                ${isMember ? sql`` : sql`AND NOT ${relationship.isMemberOnly}`}
        )`;

        return resolved.length === 0
            ? stored
            : sql`(${stored} OR ${listed(id, sql`${JSON.stringify(resolved)}`)})`;
    }

    /** List the scopes the caller has a grant of the permission on. */
    #scopes(permission: PermissionReference): string[] {
        return this.#access.bindings
            .filter(
                (binding) =>
                    this.#authorizer.schema.find(binding.object)?.definition.scope === true &&
                    this.#access.binds({ id: binding.roleId, binding: binding.id, permission }),
            )
            .map((binding) => binding.object.id);
    }

    /** Reach the rows whose owner a grant reaches: a scope's chain, else the owner's hop. */
    async #ownerGrants(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        relation: string,
        scopes: readonly string[],
        seen: ReadonlySet<string>,
    ): Promise<Reach> {
        // reach an owner scope by the grants on it or the scopes enclosing it
        const subject = this.#authorizer.schema.onlySubject(mapping.policy, relation);
        const field = TableMapping.field(mapping, relation);
        const owner = TableMapping.column(row, field.column);
        if (this.#authorizer.schema.policy(subject).definition.scope === true) {
            return scopes.length === 0 ? sql`false` : this.#within(owner, scopes);
        }

        // reach another owner through its hop, nothing through a type this database stores none of
        const target = this.#authorizer.schema.mapping(subject);
        if (target === undefined) {
            return sql`false`;
        }
        const [arrow] = this.#ownerArrows(permission.name, mapping, [relation]);
        if (arrow !== undefined && this.#isStep("role", arrow)) {
            return this.#isAllowed("role", arrow, mapping, row);
        }
        const ids = await this.#related(target, field.key ?? target.id, (other) =>
            this.#grants(permission, target, other, seen),
        );

        // match the row's owner among them
        const place = this.#place(
            {
                target,
                id: field.column,
                key: field.key ?? target.id,
                ...(field.scope === undefined ? {} : { scope: field.scope }),
            },
            mapping,
            row,
        );

        return sql`(${place}, ${owner}) IN (${ids})`;
    }

    /** List the arrows from a type's rows to their owner parent and owner, but a scope. */
    #ownerArrows(
        permission: string,
        mapping: TableMapping,
        relations: readonly (string | undefined)[] = [mapping.parent, mapping.owner],
    ): readonly Arrow[] {
        const own = new Set(TableMapping.selfRelations(mapping));

        return relations.flatMap((relation) => {
            // leave out a tree of the type itself, a scope and a type stored elsewhere
            if (relation === undefined || own.has(relation)) {
                return [];
            }
            const subject = this.#authorizer.schema.onlySubject(mapping.policy, relation);
            const target = this.#authorizer.schema.mapping(subject);
            if (target === undefined || target.policy.definition.scope === true) {
                return [];
            }
            const { column, key, scope } = TableMapping.field(mapping, relation);

            return [
                {
                    target,
                    permission,
                    id: column,
                    key: key ?? target.id,
                    ...(scope === undefined ? {} : { scope }),
                },
            ];
        });
    }

    /** Reach the rows that are the caller's own principal. */
    #self(mapping: TableMapping, row: Table): SQL {
        const definition = mapping.policy.definition;

        return this.#access.authority.match({
            packageId: sql`${definition.packageId}`,
            type: sql`${definition.name}`,
            scope:
                definition.isGlobal === true
                    ? sql`${Scope.universe.id}`
                    : TableMapping.scopeColumn(row, mapping),
            id: TableMapping.column(row, mapping.id),
        });
    }

    /** Read a named table as the snapshot has it. */
    #from(table: Table): SQL {
        const base = present(table[TABLE].source, `the table that '${table[TABLE].name}' names`);

        return sql`${this.#stored(base)} AS ${table}`;
    }

    /** Look up with each table read through a source. */
    #over(source: (table: Table) => SQL): Lookup {
        return new Lookup(this.#authorizer, this.#snapshot, this.#access, {
            allowed: this.#allowed,
            isInHand: this.#isInHand,
            source,
        });
    }

    /** Name a table for one place of the statement. */
    #alias<Definition extends Table>(table: Definition, name: string) {
        this.#aliases += 1;

        return alias(table, `${name}_${this.#aliases}`);
    }

    /** Record a scan of a table the candidates read, so a commit conflicts with its changes. */
    #record(table: Table): void {
        if (!this.#isInHand) {
            this.#snapshot.reads?.rows(table, {});
        }
    }

    /** Record the objects that some rows in hand lead to, answering when a link next changes. */
    async #readRows(mapping: TableMapping, rows: readonly Row[]): Promise<number | undefined> {
        // list the types that columns or relationships lead to
        const { schema: declared } = this.#authorizer;
        const targets = (type: TableMapping) => [
            ...declared.references(type).map(({ target }) => target),
            ...declared.linked(type),
        ];
        const types = new Set(targets(mapping));
        for (const type of types) {
            for (const target of targets(type)) {
                types.add(target);
            }
        }

        // read nothing where nothing is recorded, and no relationship leads to an object
        const { reads } = this.#snapshot;
        const read = new Set([mapping, ...types]);
        const isLinked = [...read].some((type) => declared.linked(type).length > 0);
        if (reads === undefined && !isLinked) {
            return undefined;
        }

        // walk from the rows, by their columns in hand, to every object
        const start = this.#alias(mapping.table, "access_read");
        const up = this.#walk();
        const objects = await this.#snapshot.query(
            async (source) => {
                // take the rows and what their columns lead to
                const over = this.#over(source);
                const from = sql`FROM (${Lookup.#hand(mapping, rows)}) AS ${start}`;
                const place = TableMapping.scopeColumn(start, mapping);
                const id = TableMapping.column(start, mapping.id);
                const first = [
                    sql`SELECT CAST(${Lookup.#typeKey(mapping)} AS TEXT), CAST(${place} AS TEXT), CAST(${id} AS TEXT) ${from}`,
                    ...declared
                        .references(mapping)
                        .map((arrow) =>
                            over.#start(arrow, mapping, start, Lookup.#typeKey(arrow.target), from),
                        ),
                ];

                // step along each column of the types, and each relationship
                const steps = [
                    ...[...types].flatMap((type) =>
                        declared
                            .references(type)
                            .map((arrow) =>
                                over.#step(
                                    up,
                                    Lookup.#typeKey(type),
                                    type,
                                    arrow,
                                    Lookup.#typeKey(arrow.target),
                                ),
                            ),
                    ),
                    ...[...read].flatMap((type) =>
                        declared.linked(type).map((target) => over.#link(up, type, target)),
                    ),
                ];

                // read when a link on the way next starts or ends
                const link = over.#alias(accessRelationship, "access_read_next");
                const next = isLinked
                    ? sql`(SELECT ${TupleCondition.next(link, this.#access.context)} FROM ${over.#from(link)}
                        WHERE ${link.objectId} IN (SELECT id FROM ${up}) AND ${link.relation} IS NOT NULL
                            AND ${link.subjectRelation} IS NULL)`
                    : sql`CAST(NULL AS DOUBLE PRECISION)`;

                return sql`WITH RECURSIVE ${up}(node, scope, id) AS (
                    ${sql.join(first, sql` UNION `)}
                    ${steps.length === 0 ? sql`` : sql`UNION ${this.#recursion(up, steps)}`}
                ) SELECT node, scope, id, ${next} AS "next" FROM ${up}`;
            },
            schema.object({
                node: schema.string(),
                scope: schema.string().nullable(),
                id: schema.string().nullable(),
                next: schema.number().nullable(),
            }),
        );
        const until = objects[0]?.next ?? undefined;
        if (reads === undefined) {
            return until;
        }

        // record each type's objects, any object where a key leads to one that may not exist yet
        for (const type of read) {
            const isKeyed = [...read].some((each) =>
                declared
                    .references(each)
                    .some(({ target, key }) => target === type && key !== target.id),
            );
            const node = Lookup.#typeKey(type);
            const ids = objects.flatMap((each) => (each.node === node ? (each.id ?? []) : []));
            if (isKeyed) {
                reads.images(type.table, {});
            } else {
                reads.imagesOf(type.table, type.id, ids);
            }
        }

        // record their relationships and scopes
        const ids = objects.flatMap(({ id }) => id ?? []);
        const scopes = objects.flatMap(({ scope }) => scope ?? []);
        reads.imagesOf(accessRelationship, "objectId", [...new Set(ids)]);
        reads.imagesOf(Scope.table, "scope", [...new Set(scopes)]);

        return until;
    }

    /** Select the objects of a type that relationships lead to from the object a walk is at. */
    #link(up: SQL, source: TableMapping, target: TableMapping): SQL {
        // match the relationships of the object to one of the type
        const relationship = this.#alias(accessRelationship, "access_read_link");
        const from = this.#from(relationship);
        const { dialect } = this.#snapshot.database;
        const tables = dialect === "sqlite" ? sql`${up}, ${from}` : from;
        const { definition: object } = source.policy;
        const { definition: subject } = target.policy;

        return sql`SELECT ${Lookup.#typeKey(target)} AS node, ${relationship.subjectScope} AS scope, ${relationship.subjectId} AS id
            FROM ${tables}
            WHERE ${up}.node = ${Lookup.#typeKey(source)}
                AND ${relationship.objectPackageId} = ${object.packageId}
                AND ${relationship.objectType} = ${object.name}
                AND ${relationship.objectScope} = ${up}.scope
                AND ${relationship.objectId} = ${up}.id
                AND ${relationship.subjectPackageId} = ${subject.packageId}
                AND ${relationship.subjectType} = ${subject.name}
                AND ${relationship.subjectRelation} IS NULL`;
    }

    /** Match a scope that is one of some scopes, or lies below one by its scope row's ancestors. */
    #within(scope: SQLWrapper, scopes: readonly string[]): SQL {
        // match every scope below the universe
        if (scopes.includes(Scope.universe.id)) {
            return sql`true`;
        }

        // match the scope, or an ancestor its scope row lists
        const values = sql`${JSON.stringify(scopes)}`;
        this.#record(Scope.table);
        const here = this.#alias(Scope.table, "access_candidate_scope");
        const above = sql.identifier("access_candidate_above");

        return sql`(${listed(scope, values)} OR EXISTS (
            SELECT 1 FROM ${this.#from(here)}
            WHERE ${here.scope} = ${scope}
                AND EXISTS (
                    SELECT 1 FROM ${textElements(here.ancestors, "access_candidate_above")}
                    WHERE ${listed(sql`${above}.value`, values)}
                )
        ))`;
    }

    /** Join reaches: all once any reaches all, else their conditions. */
    static #union(reaches: readonly Reach[]): Reach {
        // reach all once any child does
        if (reaches.some((reach) => reach === "all")) {
            return "all";
        }

        // match any child's rows
        const conditions = reaches.filter((reach): reach is SQL => reach !== "all");

        return conditions.length === 0 ? sql`false` : sql`(${sql.join(conditions, sql` OR `)})`;
    }

    /** Intersect reaches: all while every child reaches all, else their conditions. */
    static #intersection(reaches: readonly Reach[]): Reach {
        const conditions = reaches.filter((reach): reach is SQL => reach !== "all");

        return conditions.length === 0 ? "all" : sql`(${sql.join(conditions, sql` AND `)})`;
    }

    /** Select a mapped type's rows of a table several types share, every row of its own table. */
    static #typed(mapping: TableMapping, row: Table): SQL {
        const definition = mapping.policy.definition;

        return mapping.isShared === true
            ? sql`(${TableMapping.column(row, "packageId")} = ${definition.packageId} AND ${TableMapping.column(row, "type")} = ${definition.name})`
            : sql`true`;
    }
}
