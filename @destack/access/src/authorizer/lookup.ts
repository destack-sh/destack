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
import { nth, present, schema } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { PermissionReference } from "../declare/permission.ts";
import { GrantPermission } from "../grant/permission.ts";
import {
    AccessSchema,
    type Arrow,
    type ChainStep,
    type PermissionCycle,
    type PermissionUnion,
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
import { Climb, type Question, type QuestionKind, type Step, type StepOutcome } from "./climb.ts";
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

/** The objects of a type that a condition goes through, selected once in a statement. */
interface ObjectSet {
    /** The name that the statement refers to it by. */
    readonly name: SQL;
    /** Select the scope and identifier or key of each. */
    readonly select: Promise<SQL>;
}

/** The rows a caller has a permission on, walked back from the caller. */
export class Lookup {
    /** The authorizer whose policies and mappings the walk follows. */
    readonly #authorizer: Authorizer;
    /** The snapshot the hops read. */
    readonly #snapshot: Snapshot;
    /** The resolved caller. */
    readonly #access: Access;
    /** What each step found for the rows in hand, by its key. */
    readonly #outcomes: ReadonlyMap<string, StepOutcome>;
    /** Whether the rows decided are in hand, whose reads are recorded by object. */
    readonly #isInHand: boolean;
    /** Read a table as the snapshot has it. */
    readonly #stored: (table: Table) => SQL;
    /** The number of tables named so far. */
    #aliases = 0;
    /** Whether each row is open, which its condition refers to by name, by the row's table. */
    readonly #opened = new Map<Table, { readonly name: SQL; readonly reach: SQL }>();
    /** The sets of objects that the statement goes through, by what they are. */
    readonly #sets = new Map<string, ObjectSet>();
    /** The scopes of the chain with each permission of their enclosing objects, read once. */
    readonly #enclosed = new Map<string, Promise<readonly string[]>>();

    /** Look up rows for a caller resolved in a scope, reading hops from a snapshot. */
    constructor(
        authorizer: Authorizer,
        snapshot: Snapshot,
        access: Access,
        options: {
            /** What each step found for the rows in hand. */
            readonly outcomes?: ReadonlyMap<string, StepOutcome>;
            /** Whether the rows decided are in hand. */
            readonly isInHand?: boolean;
            /** Read a table as the snapshot has it, the live table by default. */
            readonly source?: (table: Table) => SQL;
        } = {},
    ) {
        // take the caller, and what the steps before found
        const { outcomes = new Map(), isInHand = false } = options;
        const { source = (table) => sql`${table}` } = options;
        this.#outcomes = outcomes;
        this.#isInHand = isInHand;
        this.#stored = source;
        this.#authorizer = authorizer;
        this.#snapshot = snapshot;
        this.#access = access;
    }

    /** Match a table's rows the caller may have some permissions on, by default the mapped one. */
    async where(
        permissions: readonly PermissionReference[],
        {
            source,
            isHome = false,
        }: {
            /** The table, under an alias where a query reads it twice. */
            readonly source?: Table;
            /** Whether the condition is for the rows of the caller's scope alone. */
            readonly isHome?: boolean;
        } = {},
    ): Promise<SQL> {
        // match every row of the scope for what the caller has on all of them
        const mapping = this.#authorizer.schema.requireMapping(nth(permissions, 0));
        const table = source ?? mapping.table;
        const asked = isHome
            ? permissions.filter((permission) => !this.#access.hasEverywhere(permission))
            : permissions;
        if (asked.length === 0) {
            return Lookup.#typed(mapping, table);
        }

        // match every row of a past or layered snapshot, whose hops the live database does not have
        const { decidingTables } = this.#authorizer.schema;
        if (!(await this.#snapshot.isCurrentIn(decidingTables))) {
            return sql`true`;
        }

        // match every row of the chain where only rows in hand decide
        const exact = asked.filter((permission) => this.isExact(permission));
        if (exact.length === 0) {
            const chained = this.#chained(mapping, table);

            return sql`(${Lookup.#typed(mapping, table)} AND ${chained === "all" ? sql`true` : chained})`;
        }

        // write each set of objects that the condition goes through once, and refer to it by name
        const conditions = await Promise.all(
            exact.map(async (permission) => {
                this.#authorizer.schema.requireFollowable(permission);

                return await this.#condition(permission, mapping, table);
            }),
        );
        const condition = this.#withOpen(table, sql.join(conditions, sql` AND `));

        // take the sets in the order they were met, each computed once however often it is read
        const sets: SQL[] = [];
        for (const { name, select } of this.#sets.values()) {
            sets.push(sql`${name}(scope, id) AS MATERIALIZED (${await select})`);
        }

        return sets.length === 0
            ? sql`(${condition})`
            : sql`EXISTS (WITH RECURSIVE ${sql.join(sets, sql`, `)} SELECT 1 WHERE ${condition})`;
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
        // allow the rows of the scope at once where the caller has the permission on all of them
        const isEverywhere = this.#access.hasEverywhere(permission);
        const open = [...rows.keys()].filter(
            (position) =>
                !isEverywhere ||
                TableMapping.scope(mapping, nth(rows, position)) !== this.#access.scope,
        );

        // answer every object that the others lead to once
        const climb = new Climb(this, this.#snapshot, this.#access.context);
        const { permitted: allowed, until } = await climb.decide(
            { kind: "row", permission, mapping },
            open.map((position) => nth(rows, position)),
        );
        const refused = new Set(open.filter((_position, index) => !allowed.has(index)));
        const permitted = new Set([...rows.keys()].filter((position) => !refused.has(position)));

        // hold until the caller's access, or a relationship on the way, changes
        const next = earliest([this.#access.until, until]);

        return { permitted, ...(next === undefined ? {} : { until: next }) };
    }

    /** List the steps that answering a question about rows in hand takes first. */
    steps(question: Question): readonly Step[] {
        // follow the roles above the objects alone for a role
        const { kind, mapping, arrow } = question;
        const { schema: declared } = this.#authorizer;
        const containing = declared.containers(mapping).map((along) => Lookup.#openStep(along));
        if (question.kind === "role") {
            return [...containing, ...this.#roleSteps(question.permissions, mapping)];
        } else if (kind === "open") {
            return containing;
        }

        // follow the sources of a grant
        const { permission } = question;
        const isOwn = this.#isOwn(permission, mapping);
        const isGranting = kind === "grant" || kind === "row";
        const isLimited = this.#access.permissions !== undefined && isGranting && isOwn;
        const granting = (isLimited ? this.#same(permission) : []).flatMap((name) =>
            declared
                .sources({ ...permission, name })
                .flatMap((source) => this.#sourceArrows(source, mapping))
                .map((along) => Lookup.#asking("grant", along)),
        );
        if (kind === "grant") {
            return granting;
        }

        // follow the roles above the objects and the rule of each permission it asks for apart
        const unions = isOwn ? this.#unions(permission) : [];
        const bound = (
            isOwn ? unions.map(({ permissions }) => permissions) : [[permission]]
        ).flatMap((permissions) => this.#roleSteps(permissions, mapping));
        const ruled = unions
            .flatMap(({ branches }) => branches)
            .flatMap((branch) => AccessSchema.leaves(branch))
            .flatMap((leaf) =>
                this.#arrows(leaf, mapping).map((along) =>
                    Lookup.#asking(
                        leaf.kind === "through" && leaf.transitive ? "above" : "permission",
                        along,
                    ),
                ),
            );

        // follow the tree that a transitive rule climbs
        const above =
            kind === "above" && arrow !== undefined ? [Lookup.#asking("above", arrow)] : [];

        return [...granting, ...containing, ...bound, ...ruled, ...above];
    }

    /** Ask a question of what an arrow leads to, for the arrow's permission. */
    static #asking(kind: QuestionKind, arrow: Arrow): Step {
        const { target: mapping } = arrow;
        const permission = mapping.policy.permission(arrow.permission);

        return {
            key: Lookup.#stepKey(kind, arrow),
            arrow,
            question: { kind, permission, mapping, arrow },
        };
    }

    /** Ask whether what an arrow leads to is open. */
    static #openStep(arrow: Arrow): Step {
        const { target: mapping } = arrow;
        const permission = { ...mapping.policy.typeReference, name: "" };

        return {
            key: Lookup.#stepKey("open", arrow),
            arrow,
            question: { kind: "open", permission, mapping, arrow },
        };
    }

    /** Ask for the roles above a type's objects that give any of some permissions. */
    #roleSteps(permissions: readonly PermissionReference[], mapping: TableMapping): Step[] {
        return this.#ownerArrows(mapping).map((arrow) => ({
            key: Lookup.#stepKey("role", arrow, permissions),
            arrow,
            question: { kind: "role", permissions, mapping: arrow.target, arrow },
        }));
    }

    /** List the unions that a permission's rule asks for on the same row, its own first. */
    #unions(permission: PermissionReference): readonly PermissionUnion[] {
        // flatten each, adding the permissions that an intersection or exclusion names
        const unions = new Map<string, PermissionUnion>();
        const names = new Set([permission.name]);
        for (const name of names) {
            const union = this.#authorizer.schema.union({ ...permission, name });
            unions.set(name, union);
            for (const leaf of union.branches.flatMap((branch) => AccessSchema.leaves(branch))) {
                if (leaf.kind === "permission") {
                    names.add(leaf.name);
                }
            }
        }

        return [...unions.values()];
    }

    /** Report whether allowing more of what the steps lead to can only allow more rows. */
    isGrowing(question: Question): boolean {
        // look for an exclusion in the rule of each permission of the same rows
        if (question.kind === "role" || !this.#isOwn(question.permission, question.mapping)) {
            return true;
        }

        return this.#unions(question.permission).every(({ branches }) =>
            branches.every((branch) => !AccessSchema.isExcluding(branch)),
        );
    }

    /** Answer a question for some rows in hand by what its steps found. */
    async answer(
        question: Question,
        rows: readonly Row[],
        outcomes: ReadonlyMap<string, StepOutcome>,
    ): Promise<ReadonlySet<number>> {
        // record the relationships on the rows and the scopes they live in
        const { mapping } = question;
        const { reads } = this.#snapshot;
        const ids = rows.map((row) => TableMapping.text(row, mapping.id));
        const scopes = rows.map((row) => TableMapping.scope(mapping, row));
        reads?.imagesOf(accessRelationship, "objectId", [...new Set(ids)]);
        reads?.imagesOf(Scope.table, "scope", [...new Set(scopes)]);

        // match them over the tables as the snapshot has them
        const lookup = new Lookup(this.#authorizer, this.#snapshot, this.#access, {
            outcomes,
            isInHand: true,
        });
        const row = lookup.#alias(mapping.table, "access_decided");
        const hand = Lookup.#hand(mapping, rows);
        const position = sql`${Lookup.#named(row)}.${sql.identifier(ROW_POSITION)}`;
        const matched = await this.#snapshot.query(
            async (source) => {
                const over = lookup.#over(source);
                const reach = await over.#answer(question, row);

                return sql`SELECT ${position} AS position FROM (${hand}) AS ${Lookup.#named(row)}
                    WHERE ${reach === "all" ? sql`true` : over.#withOpen(row, reach)}`;
            },
            schema.object({ position: schema.number() }),
        );

        return new Set(matched.map((each) => each.position));
    }

    /** Reach the rows in hand for which a question is answered with yes. */
    async #answer(question: Question, row: Table): Promise<Reach> {
        // match the roles that give any of the permissions
        const { mapping, arrow } = question;
        if (question.kind === "role") {
            return await this.#grants(question.permissions, mapping, row);
        }

        // match the permission by the kind of question
        const { kind, permission } = question;
        switch (kind) {
            case "row":
                return await this.#condition(permission, mapping, row);
            case "permission":
                return await this.#permission(permission, mapping, row, new Set());
            case "open":
                return this.#open(mapping, row);
            case "grant":
                return this.#granted(permission, {
                    mapping,
                    row,
                    scope:
                        arrow?.scope === ANY_SCOPE
                            ? ANY_SCOPE
                            : TableMapping.scopeColumn(row, mapping),
                    id: TableMapping.column(row, mapping.id),
                    isRelated: true,
                });
            case "above": {
                // take the permission on the object, or on one above an unlimited object
                const own = await this.#permission(permission, mapping, row, new Set());
                const above = arrow === undefined ? sql`false` : this.#above(arrow, mapping, row);

                return Lookup.#union([own, above]);
            }
        }
    }

    /** List the arrows of a rule's leaf from rows in hand. */
    #arrows(leaf: AccessExpression, mapping: TableMapping): readonly Arrow[] {
        // follow a relation by its column or its relationships, and not that of a scope
        const { schema: declared } = this.#authorizer;
        if (leaf.kind !== "through") {
            return declared.arrows(mapping, leaf);
        }
        const isScope = mapping.policy.definition.relations[leaf.relation]?.isScope === true;
        const isColumn = mapping.relations[leaf.relation] !== undefined;

        return isScope
            ? []
            : isColumn
              ? declared.arrows(mapping, { ...leaf, transitive: false })
              : declared.links(mapping, leaf.relation, leaf.permission);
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

    /** Match the rows in hand that some steps lead from to an allowed object. */
    #isAllowed(keys: readonly string[], row: Table): SQL {
        return Lookup.#isAt(
            row,
            keys.flatMap((key) => [...this.#outcome(key).allowed]),
        );
    }

    /** Match the rows in hand that no step leads from to an object that is refused or gone. */
    #isUnrefused(keys: readonly string[], row: Table): SQL {
        const refused = keys.flatMap((key) => {
            const { leading, allowed } = this.#outcome(key);

            return [...leading.difference(allowed)];
        });

        return sql`NOT ${Lookup.#isAt(row, refused)}`;
    }

    /** Match the unlimited rows in hand that a transitive arrow leads from to an allowed object. */
    #above(arrow: Arrow, mapping: TableMapping, row: Table): Reach {
        const limit = this.#limit(mapping, row);

        return Lookup.#intersection([
            limit === undefined ? "all" : sql`NOT ${limit}`,
            this.#isAllowed([Lookup.#stepKey("above", arrow)], row),
        ]);
    }

    /** Read what a step found. */
    #outcome(key: string): StepOutcome {
        return present(this.#outcomes.get(key), `the outcome of step '${key}'`);
    }

    /** Name a table of rows in hand, whose own table may live outside the database. */
    static #named(row: Table): SQL {
        return sql`${sql.identifier(row[TABLE].name)}`;
    }

    /** Match the rows in hand at some positions. */
    static #isAt(row: Table, positions: readonly number[]): SQL {
        const names = JSON.stringify([...new Set(positions)].map(String));
        const position = sql`${Lookup.#named(row)}.${sql.identifier(ROW_POSITION)}`;

        return sql`(${listed(sql`CAST(${position} AS TEXT)`, sql`${names}`)})`;
    }

    /** Key a step by its question and where its arrow starts. */
    static #stepKey(
        kind: Question["kind"],
        arrow: Arrow,
        asked: readonly PermissionReference[] = [],
    ): string {
        // tell a role's permissions, which the arrow does not have, apart too
        const { permission, id, key, relation, scope, link } = arrow;
        const { typeReference } = arrow.target.policy;
        const roles = asked.map((each) => PermissionReference.key(each));

        return JSON.stringify([
            kind,
            ObjectTypeReference.key(typeReference),
            permission,
            roles,
            id,
            key,
            relation,
            scope,
            link,
        ]);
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
        const reached = this.#isInHand
            ? [
                  this.#isAllowed(
                      arrows.map((arrow) => Lookup.#stepKey("grant", arrow)),
                      row,
                  ),
              ]
            : arrows.map((arrow) => this.#isGivenThrough(arrow, mapping, row, seen));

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
        // add nothing for a permission met again on rows in hand, and refuse it in one statement
        const key = PermissionReference.key(permission);
        if (seen.has(key) && this.#isInHand) {
            return sql`false`;
        } else if (seen.has(key)) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `permission '${permission.type}.${permission.name}' is invalid: it leads back to itself through a rule that is no union`,
            );
        }

        // climb from the row where the permission leads back to itself, else reach it at once
        const cycle: PermissionCycle =
            this.#isOwn(permission, mapping) && !this.#isInHand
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
        // take what its unions take, and another type's by the sets of the chain
        const { schema: declared } = this.#authorizer;
        const { permissions, branches } = this.#isOwn(permission, mapping)
            ? declared.union(permission)
            : { permissions: [permission], branches: declared.chainSets(permission) };

        // reach the rows of the scopes the caller owns, and the open ones a role on them covers
        const covered = permissions.map((each) => this.#access.covered(each));
        const owned = new Set(covered.flatMap((each) => each.owned));
        const permitted = new Set(covered.flatMap((each) => each.permitted));
        const chained = Lookup.#union([
            this.#placed([...owned], mapping, row),
            Lookup.#intersection([
                this.#placed([...permitted], mapping, row),
                permitted.size === 0 ? sql`false` : this.#open(mapping, row),
            ]),
        ]);

        // reach the rows of each branch, and those a grant reaches
        const reached = await Promise.all(
            branches.map((branch) => this.#expression(branch, mapping, row, seen, false, cycle)),
        );
        const grants = await this.#grants(permissions, mapping, row);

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
        // reach the row by its own rule
        const { schema: declared } = this.#authorizer;
        const reached = await this.#rooted(permission, mapping, row, seen, cycle);

        // list the arrows of the cycle from the row, and from each object they lead to
        const within = (at: PermissionReference, source: TableMapping) =>
            declared
                .union(at)
                .branches.flatMap((branch) => declared.arrows(source, branch))
                .map((arrow) => {
                    const target = arrow.target.policy.permission(arrow.permission);

                    return { arrow, to: PermissionReference.key(target) };
                })
                .filter(({ to }) => cycle.has(to));
        const first = within(permission, mapping);
        const nodes = new Set(first.map(({ to }) => to));
        const onward: { readonly from: string; readonly arrow: Arrow; readonly to: string }[] = [];
        for (const from of nodes) {
            const at = present(cycle.get(from), "a node of the cycle");
            for (const { arrow, to } of within(at.permission, at.mapping)) {
                onward.push({ from, arrow, to });
                nodes.add(to);
            }
        }

        // reach the row alone where the cycle stays on it
        if (nodes.size === 0) {
            return reached;
        }

        // step along each arrow, first from the row
        const up = this.#walk();
        const starts = first.map(({ arrow, to }) => this.#start(arrow, mapping, row, to));
        const steps = onward.map(({ from, arrow, to }) =>
            this.#step(
                up,
                from,
                present(cycle.get(from), "a node of the cycle").mapping,
                arrow,
                to,
            ),
        );

        // match an object on the way that its permission allows apart from the cycle
        const roots = await Promise.all(
            [...nodes].map(async (key) => {
                // match the object a walk is at
                const node = present(cycle.get(key), "a node of the cycle");
                const { permission: at, mapping: source } = node;
                this.#record(source.table);
                const root = this.#alias(source.table, "access_candidate_root");
                const allowed = await this.#rooted(at, source, root, seen, cycle);

                return sql`(${up}.node = ${key} AND EXISTS (
                    SELECT 1 FROM ${this.#from(root)}
                    WHERE ${TableMapping.scopeColumn(root, source)} = ${up}.scope
                        AND ${TableMapping.column(root, source.id)} = ${up}.id
                        AND ${Lookup.#typed(source, root)}
                        AND ${allowed === "all" ? sql`true` : this.#withOpen(root, allowed)}
                ))`;
            }),
        );

        return Lookup.#union([reached, this.#climbed(up, starts, steps, roots)]);
    }

    /** Reach the rows that are neither limited nor in a limited object, decided once for a row. */
    #open(mapping: TableMapping, row: Table): Reach {
        // decide the row on the first question
        const reach = this.#opened.has(row) ? "all" : this.#openAt(mapping, row);
        if (reach !== "all") {
            const name = sql`${sql.identifier(`access_open_${this.#opened.size}`)}`;
            this.#opened.set(row, { name, reach });
        }

        // refer to the answer, which `#withOpen` selects around the row's condition
        const open = this.#opened.get(row);

        return open === undefined ? "all" : sql`${open.name}.is_open`;
    }

    /** Select whether a row is open once around a condition on it, where the condition asks. */
    #withOpen(row: Table, condition: SQL): SQL {
        const open = this.#opened.get(row);

        return open === undefined
            ? condition
            : sql`EXISTS (SELECT 1 FROM (SELECT ${open.reach} AS is_open) AS ${open.name} WHERE ${condition})`;
    }

    /** Match a row that is neither limited nor in a limited object, at any depth. */
    #openAt(mapping: TableMapping, row: Table): Reach {
        // require the row itself to be open
        const limit = this.#limit(mapping, row);
        const conditions: Reach[] = limit === undefined ? [] : [sql`NOT coalesce(${limit}, false)`];

        // require each object the row is in to be open, walking up where a type may be in itself
        const { schema: declared } = this.#authorizer;
        const containers = declared.containers(mapping);
        if (this.#isInHand) {
            const keys = containers.map((arrow) => Lookup.#stepKey("open", arrow));
            conditions.push(this.#isUnrefused(keys, row));
        } else if (containers.some(({ target }) => declared.isInside(target, mapping))) {
            conditions.push(this.#openAbove(mapping, row));
        } else {
            conditions.push(...containers.map((arrow) => this.#openIn(arrow, mapping, row)));
        }

        return Lookup.#intersection(conditions);
    }

    /** Reach the rows whose object along an arrow exists and is open, or that have none. */
    #openIn(arrow: Arrow, mapping: TableMapping, row: Table): SQL {
        // match the object among the open ones
        const { target } = arrow;
        const isNone = sql`NOT coalesce(${Lookup.#follows(arrow, row)}, false)`;
        this.#record(target.table);
        const container = this.#alias(target.table, "access_candidate_container");
        const open = this.#openAt(target, container);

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
    #start(arrow: Arrow, mapping: TableMapping, row: Table, to: string): SQL {
        // place the arrow's object
        const place = this.#place(arrow, mapping, row);
        const id = this.#identified(arrow, place, TableMapping.column(row, arrow.id));

        return sql`SELECT CAST(${to} AS TEXT) AS node, CAST(${place} AS TEXT) AS scope, CAST(${id} AS TEXT) AS id
            WHERE ${Lookup.#follows(arrow, row)}`;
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

        // reach the rows in hand by what their steps found
        if (this.#isInHand) {
            const kind = expression.transitive ? "above" : "permission";
            const arrows = this.#arrows(expression, mapping);

            return expression.transitive
                ? Lookup.#union(arrows.map((arrow) => this.#above(arrow, mapping, row)))
                : this.#isAllowed(
                      arrows.map((arrow) => Lookup.#stepKey(kind, arrow)),
                      row,
                  );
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
                const asked = target.policy.permission(permission);
                const related = (isPropagated = false) =>
                    this.#related({ permission: asked }, target, target.id, isPropagated);

                // follow the row's relationships
                if (field === undefined) {
                    return this.#relationships(relation, target, mapping, row, related);
                }

                // follow the row's ancestors
                const ids = related();

                return this.#descending(
                    relation,
                    mapping,
                    row,
                    PermissionReference.key(asked),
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
        // reach the rows in hand by what their steps found
        const arrows = this.#authorizer.schema.arrows(mapping, branch);
        if (this.#isInHand) {
            return this.#isAllowed(
                arrows.map((arrow) => Lookup.#stepKey("permission", arrow)),
                row,
            );
        }

        // match the object of each arrow
        const reached = await Promise.all(
            arrows.map(async (arrow): Promise<Reach> => {
                // leave an arrow of the cycle to the climb
                const permission = arrow.target.policy.permission(arrow.permission);
                if (cycle?.has(PermissionReference.key(permission)) === true) {
                    return sql`false`;
                }

                // match the object among those with the permission
                const objects = this.#related({ permission }, arrow.target, arrow.key);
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

    /** Refer to a set of objects by name, selecting it once however often a condition uses it. */
    #set(kind: string, of: readonly unknown[], select: () => Promise<SQL>): SQL {
        // name it before it is selected, as another place may refer to it meanwhile
        const key = JSON.stringify([kind, ...of]);
        const known = this.#sets.get(key);
        if (known !== undefined) {
            return known.name;
        }
        const name = sql`${sql.identifier(`access_set_${this.#sets.size}`)}`;
        const { promise, resolve, reject } = Promise.withResolvers<SQL>();
        this.#sets.set(key, { name, select: promise });
        select().then(resolve, reject);

        return name;
    }

    /** Select the scope and a column of a type's rows that a question reaches, by name. */
    #related(
        asked:
            | { readonly permission: PermissionReference }
            | { readonly roles: readonly PermissionReference[] },
        target: TableMapping,
        column: string,
        isPropagated = false,
    ): SQL {
        // key the roles that give some permissions, which others share, or the permission
        const [kind, by] =
            "roles" in asked
                ? ["role", this.#roleKey(asked.roles)]
                : ["permission", PermissionReference.key(asked.permission)];
        const of = [by, Lookup.#typeKey(target), column, isPropagated];
        const name = this.#set(kind, of, () =>
            this.#select(
                target,
                column,
                async (row) =>
                    "roles" in asked
                        ? await this.#grants(asked.roles, target, row)
                        : await this.#permission(asked.permission, target, row, new Set()),
                isPropagated,
            ),
        );

        return sql`SELECT scope, id FROM ${name}`;
    }

    /** Select the scope and a column of a type's rows a condition reaches. */
    async #select(
        target: TableMapping,
        column: string,
        reach: (row: Table) => Promise<Reach>,
        isPropagated: boolean,
    ): Promise<SQL> {
        // reach the rows, those published below their scope alone where asked
        this.#record(target.table);
        const row = this.#alias(target.table, "access_candidate_hop");
        const reached = await reach(row);
        const propagated = isPropagated ? TableMapping.propagated(target, row) : sql`true`;

        return sql`SELECT ${TableMapping.scopeColumn(row, target)}, ${TableMapping.column(row, column)}
            FROM ${this.#from(row)}
            WHERE ${Lookup.#typed(target, row)} AND ${propagated}
                AND ${reached === "all" ? sql`true` : this.#withOpen(row, reached)}`;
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
    #relationships(
        relation: string,
        target: TableMapping,
        mapping: TableMapping,
        row: Table,
        reached: (isPropagated?: boolean) => SQL,
    ): SQL {
        // match the objects living in the row's scope, or in none
        const relationship = this.#alias(accessRelationship, "access_candidate_arrow");
        const scope = TableMapping.scopeColumn(row, mapping);
        const subject = sql`(${relationship.subjectScope}, ${relationship.subjectId})`;
        const isHere =
            target.scope === undefined
                ? sql`${subject} IN (${reached()})`
                : sql`(${relationship.subjectScope} = ${scope} AND ${subject} IN (${reached()}))`;

        // match the propagated objects of the scopes above
        const canPropagate =
            target.scope !== undefined &&
            (target.propagated !== undefined || target.policy.definition.scope === true);
        const here = this.#alias(Scope.table, "access_candidate_scope");
        const above = sql.identifier("access_candidate_ancestor");
        const isAbove = canPropagate
            ? sql`(${subject} IN (${reached(true)}) AND EXISTS (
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
        started: string,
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
        const walked = this.#set(
            "below",
            [started, Lookup.#typeKey(mapping), relation],
            async () => sql`WITH RECURSIVE ${below}(scope, id) AS (
                    ${reached} WHERE ${start(TableMapping.scopeColumn(step, mapping), parent)} AND ${open}
                    UNION ${reached} INNER JOIN ${below} ON ${parent} = ${below}.id
                        AND ${TableMapping.scopeColumn(step, mapping)} = ${below}.scope
                        WHERE ${open}
                )
                SELECT ${below}.scope, ${below}.id FROM ${below}`,
        );

        return sql`(${isLimited === undefined ? sql`true` : sql`NOT ${isLimited}`} AND (
            ${start(scope, above)} OR (${scope}, ${above}) IN (SELECT scope, id FROM ${walked})
        ))`;
    }

    /** Reach the rows a grant of any of some permissions sits on, or above them. */
    async #grants(
        permissions: readonly PermissionReference[],
        mapping: TableMapping,
        row: Table,
    ): Promise<Reach> {
        // match a grant on the row, or on a tree ancestor of an unlimited row
        const grant = (scope: SQLWrapper, id: SQLWrapper) =>
            this.#grant(permissions, mapping, scope, id);
        const own = grant(
            TableMapping.scopeColumn(row, mapping),
            TableMapping.column(row, mapping.id),
        );
        const { parent } = mapping;
        const isTree = parent !== undefined && TableMapping.selfRelations(mapping).includes(parent);
        const arrows: Reach[] =
            isTree && !this.#isInHand
                ? [
                      this.#descending(
                          parent,
                          mapping,
                          row,
                          `role ${this.#roleKey(permissions)}`,
                          grant,
                      ),
                  ]
                : [];
        if (this.#isInHand) {
            const keys = this.#ownerArrows(mapping).map((arrow) =>
                Lookup.#stepKey("role", arrow, permissions),
            );
            arrows.push(this.#isAllowed(keys, row));
        }

        // reach the rows of a scope with a grant, or below one
        const scopes = this.#scopes(permissions);
        if (mapping.scope !== undefined && scopes.length > 0) {
            const inside = this.#within(TableMapping.scopeColumn(row, mapping), scopes);
            arrows.push(Lookup.#intersection([inside, this.#open(mapping, row)]));
        }

        // reach the rows whose owner parent or owner a grant reaches
        for (const relation of [isTree ? undefined : parent, mapping.owner]) {
            if (relation !== undefined) {
                arrows.push(this.#ownerGrants(permissions, mapping, row, relation, scopes));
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

    /** Match the objects that a role gives any of some permissions on, but a role made inside. */
    #grant(
        permissions: readonly PermissionReference[],
        mapping: TableMapping,
        scope: SQLWrapper,
        id: SQLWrapper,
    ): SQL {
        // list the objects of the type the resolved bindings give a permission on, leaving out a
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
                    this.#binds(binding, permissions),
            )
            .map((binding) => binding.object.id);

        // select this database's grants of the roles giving one
        this.#record(accessRelationship);
        const relationship = this.#alias(accessRelationship, "access_candidate_grant");
        const roles = JSON.stringify(this.#roles(permissions));
        const select = sql`SELECT ${relationship.objectScope}, ${relationship.objectId} FROM ${this.#from(relationship)}
            WHERE ${relationship.objectPackageId} = ${definition.packageId}
                AND ${relationship.objectType} = ${definition.name}
                AND ${listed(relationship.roleId, sql`${roles}`)}
                AND NOT ${Relationship.insideCondition(relationship)}
                AND ${this.#matching(relationship)}
                ${isMember ? sql`` : sql`AND NOT ${relationship.isMemberOnly}`}`;
        const of = [this.#roleKey(permissions), Lookup.#typeKey(mapping)];
        const objects = this.#isInHand
            ? select
            : sql`SELECT scope, id FROM ${this.#set("grant", of, async () => select)}`;
        const stored = sql`(${scope}, ${id}) IN (${objects})`;

        return resolved.length === 0
            ? stored
            : sql`(${stored} OR ${listed(id, sql`${JSON.stringify(resolved)}`)})`;
    }

    /** List the roles that give any of some permissions. */
    #roles(permissions: readonly PermissionReference[]): readonly string[] {
        const roles = new Set(permissions.flatMap((permission) => this.#access.roles(permission)));

        return [...roles].toSorted();
    }

    /** Report whether a binding of the caller gives any of some permissions. */
    #binds(
        { id, roleId }: Access["bindings"][number],
        permissions: readonly PermissionReference[],
    ): boolean {
        return permissions.some((permission) =>
            this.#access.binds({ id: roleId, binding: id, permission }),
        );
    }

    /** Key some permissions by the roles that give them to the caller, which others share. */
    #roleKey(permissions: readonly PermissionReference[]): string {
        const bound = this.#access.bindings.filter((binding) => this.#binds(binding, permissions));

        return JSON.stringify([this.#roles(permissions), bound.map(({ id }) => id)]);
    }

    /** List the scopes the caller has a grant of any of some permissions on. */
    #scopes(permissions: readonly PermissionReference[]): string[] {
        return this.#access.bindings
            .filter(
                (binding) =>
                    this.#authorizer.schema.find(binding.object)?.definition.scope === true &&
                    this.#binds(binding, permissions),
            )
            .map((binding) => binding.object.id);
    }

    /** Reach the rows whose owner a grant reaches: a scope's chain, else the owner's hop. */
    #ownerGrants(
        permissions: readonly PermissionReference[],
        mapping: TableMapping,
        row: Table,
        relation: string,
        scopes: readonly string[],
    ): Reach {
        // reach an owner scope by the grants on it or the scopes enclosing it
        const subject = this.#authorizer.schema.onlySubject(mapping.policy, relation);
        const field = TableMapping.field(mapping, relation);
        const owner = TableMapping.column(row, field.column);
        if (this.#authorizer.schema.policy(subject).definition.scope === true) {
            return scopes.length === 0 ? sql`false` : this.#within(owner, scopes);
        }

        // reach another owner through its hop, nothing through a type this database stores none of
        const target = this.#authorizer.schema.mapping(subject);
        if (target === undefined || this.#isInHand) {
            return sql`false`;
        }
        const ids = this.#related({ roles: permissions }, target, field.key ?? target.id);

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

    /** List the arrows from a type's rows to their parent and owner, but a scope. */
    #ownerArrows(mapping: TableMapping): readonly Arrow[] {
        return [...new Set([mapping.parent, mapping.owner])].flatMap((relation) => {
            // leave out a scope and a type stored elsewhere
            if (relation === undefined) {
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
                    permission: "",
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
            outcomes: this.#outcomes,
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
