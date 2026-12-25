import { Scope } from "@destack/sync";
import { sql, type SQL, type SQLWrapper, type Table, textElements } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { nth, present } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { PermissionReference } from "../declare/permission.ts";
import type { Arrow, PermissionCycle } from "./graph.ts";
import { accessRelationship } from "../relationship/table.ts";
import type { Access } from "./access.ts";
import type { Authorizer } from "./authorizer.ts";
import { ANY_SCOPE, TableMapping } from "./mapping.ts";
import { TupleCondition } from "./condition.ts";
import { type ArrowExpression, type Asked, Reach, type Related, Rule } from "./rule.ts";

/** The rows of a table a caller has a permission on, matched in one statement. */
export class Lookup implements Related {
    /** The authorizer whose policies and mappings the lookup follows. */
    readonly #authorizer: Authorizer;
    /** The snapshot the statement reads. */
    readonly #snapshot: Snapshot;
    /** The resolved caller. */
    readonly #access: Access;
    /** The rules of the statement. */
    readonly #rule: Rule;

    /** Look up rows for a caller resolved in a scope. */
    constructor(authorizer: Authorizer, snapshot: Snapshot, access: Access) {
        // take the caller, and write the rules of one statement
        this.#authorizer = authorizer;
        this.#snapshot = snapshot;
        this.#access = access;
        this.#rule = new Rule(authorizer, snapshot, access, this, { isRecorded: true });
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
            return Rule.typed(mapping, table);
        }

        // match every row of a past or layered snapshot, whose hops the live database does not have
        const { decidingTables } = this.#authorizer.schema;
        if (!(await this.#snapshot.isCurrentIn(decidingTables))) {
            return sql`true`;
        }

        // match every row of the chain where only rows in hand decide
        const exact = asked.filter((permission) =>
            this.#authorizer.isExact(permission, this.#access),
        );
        if (exact.length === 0) {
            const chained = this.#rule.chained(mapping, table);

            return sql`(${Rule.typed(mapping, table)} AND ${chained === "all" ? sql`true` : chained})`;
        }

        // write each set of objects that the condition goes through once, and refer to it by name
        const conditions = await Promise.all(
            exact.map(async (permission) => {
                this.#authorizer.schema.graph.requireFollowable(permission);

                return await this.#rule.condition(permission, mapping, table);
            }),
        );
        const condition = this.#rule.withOpen(table, sql.join(conditions, sql` AND `));

        return sql`EXISTS (${await this.#rule.with(sql`SELECT 1 WHERE ${condition}`)})`;
    }

    /** Reach the rows a permission allows, refusing one that leads back to itself but by unions. */
    async permission(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
    ): Promise<Reach> {
        // refuse a permission met again, which one statement cannot decide
        const key = PermissionReference.key(permission);
        if (seen.has(key)) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `permission '${permission.type}.${permission.name}' is invalid: it leads back to itself through a rule that is no union`,
            );
        }

        // walk up from the row where the permission leads back to itself, else reach it at once
        const cycle: PermissionCycle = this.#rule.isOwn(permission, mapping)
            ? this.#authorizer.schema.graph.cycle(permission)
            : new Map();
        const within = new Set([...seen, key, ...cycle.keys()]);

        return cycle.size === 0
            ? await this.#rule.rooted(permission, mapping, row, within, cycle)
            : await this.#cycled(permission, mapping, row, within, cycle);
    }

    /** Reach the rows that an expression leads from to an object it allows. */
    async through(
        expression: ArrowExpression,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle?: PermissionCycle,
    ): Promise<Reach> {
        // reach through the row's columns
        const field =
            expression.kind === "through" ? mapping.relations[expression.relation] : undefined;
        if (expression.kind !== "through" || (field !== undefined && !expression.transitive)) {
            return this.#along(expression, mapping, row, cycle);
        }

        // select the related objects of each type with the permission
        const { relation, permission } = expression;
        const { schema: declared } = this.#authorizer;
        const subjects = declared
            .relation(mapping.policy, relation)
            .subjects.filter((subject) => subject.relation === undefined);
        const targets = subjects.flatMap((subject) => declared.mapping(subject) ?? []);

        return Reach.union(
            targets.map((target) => {
                // follow the row's relationships
                const asked = target.policy.permission(permission);
                const related = (isPropagated = false) =>
                    this.#related({ permission: asked }, target, target.id, isPropagated);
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
    }

    /** Reach the rows that arrows lead from to an object the caller's grant gives. */
    granted(
        arrows: readonly Arrow[],
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
    ): Reach {
        return Reach.union(arrows.map((arrow) => this.#isGiven(arrow, mapping, row, seen)));
    }

    /** Reach the rows of which every object they are in is open. */
    open(mapping: TableMapping, row: Table): Reach {
        // walk up where a type may be in itself, else match each object
        const { graph } = this.#authorizer.schema;
        const containers = graph.containers(mapping);

        return containers.some(({ target }) => graph.isInside(target, mapping))
            ? this.#openAbove(mapping, row)
            : Reach.intersection(containers.map((arrow) => this.#openIn(arrow, mapping, row)));
    }

    /** Reach the rows whose parent or owner a role gives any of some permissions on. */
    async roles(permissions: readonly Asked[], mapping: TableMapping, row: Table): Promise<Reach> {
        // walk down a tree from the objects with a role
        const { parent } = mapping;
        const isTree = parent !== undefined && TableMapping.selfRelations(mapping).includes(parent);
        const tree = isTree
            ? [
                  this.#descending(
                      parent,
                      mapping,
                      row,
                      `role ${this.#rule.roleKey(permissions)}`,
                      (scope, id) => this.#rule.role(permissions, mapping, scope, id),
                  ),
              ]
            : [];

        // match any other parent or owner among those a role reaches
        const reached = this.#authorizer.schema.graph
            .owners(mapping)
            .filter(({ target }) => !isTree || target !== mapping)
            .map((arrow) =>
                this.#isAmong(
                    arrow,
                    mapping,
                    row,
                    this.#related({ roles: permissions }, arrow.target, arrow.key),
                ),
            );

        return Reach.union([...tree, ...reached]);
    }

    /** Reach the rows from which a cycle's arrows lead up to an allowed object. */
    async #cycled(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle: PermissionCycle,
    ): Promise<Reach> {
        // reach the row by its own rule
        const { schema: declared } = this.#authorizer;
        const reached = await this.#rule.rooted(permission, mapping, row, seen, cycle);

        // list the arrows of the cycle from the row, and from each object they lead to
        const within = (at: PermissionReference, source: TableMapping) =>
            declared.graph
                .union(at)
                .branches.flatMap((branch) => declared.graph.arrows(source, branch))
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
        const up = this.#rule.walk();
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
                this.#rule.record(source.table);
                const root = this.#rule.alias(source.table, "access_candidate_root");
                const allowed = await this.#rule.rooted(at, source, root, seen, cycle);

                return sql`(${up}.node = ${key} AND EXISTS (
                    SELECT 1 FROM ${this.#rule.from(root)}
                    WHERE ${TableMapping.scopeColumn(root, source)} = ${up}.scope
                        AND ${TableMapping.column(root, source.id)} = ${up}.id
                        AND ${Rule.typed(source, root)}
                        AND ${allowed === "all" ? sql`true` : this.#rule.withOpen(root, allowed)}
                ))`;
            }),
        );

        return Reach.union([reached, this.#walked(up, starts, steps, roots)]);
    }

    /** Reach the rows whose object along an arrow exists and is open, or that have none. */
    #openIn(arrow: Arrow, mapping: TableMapping, row: Table): SQL {
        // match the object among the open ones
        const { target } = arrow;
        const isNone = sql`NOT coalesce(${Rule.follows(arrow, row)}, false)`;
        this.#rule.record(target.table);
        const container = this.#rule.alias(target.table, "access_candidate_container");
        const open = this.#rule.openAt(target, container);

        return sql`(${isNone} OR EXISTS (
            SELECT 1 FROM ${this.#rule.from(container)}
            WHERE ${TableMapping.column(container, arrow.key)} = ${TableMapping.column(row, arrow.id)}
                AND ${TableMapping.scopeColumn(container, target)} = ${this.#rule.place(arrow, mapping, row)}
                AND ${Rule.typed(target, container)}
                AND ${open === "all" ? sql`true` : open}
        ))`;
    }

    /** Reach the rows with no private or missing object on the way up through what they are in. */
    #openAbove(mapping: TableMapping, row: Table): SQL {
        // step from the row, then from each object, to what it is in
        const { schema: declared } = this.#authorizer;
        const up = this.#rule.walk();
        const types = declared.graph.enclosing(mapping);
        const starts = declared.graph
            .containers(mapping)
            .map((arrow) => this.#start(arrow, mapping, row, Rule.typeKey(arrow.target)));
        const steps = types.flatMap((source) =>
            declared.graph
                .containers(source)
                .map((arrow) =>
                    this.#step(up, Rule.typeKey(source), source, arrow, Rule.typeKey(arrow.target)),
                ),
        );

        // find an object on the way that is private or gone
        const closed = types.map((source) => {
            // match an object of the type that is gone or private
            this.#rule.record(source.table);
            const object = this.#rule.alias(source.table, "access_candidate_container");
            const isPrivate = this.#rule.isPrivate(source, object);

            return sql`(${up}.node = ${Rule.typeKey(source)} AND NOT EXISTS (
                SELECT 1 FROM ${this.#rule.from(object)}
                WHERE ${TableMapping.scopeColumn(object, source)} = ${up}.scope
                    AND ${TableMapping.column(object, source.id)} = ${up}.id
                    AND ${Rule.typed(source, object)}
                    AND ${isPrivate === undefined ? sql`true` : sql`NOT coalesce(${isPrivate}, false)`}
            ))`;
        });

        return sql`NOT ${this.#walked(up, starts, steps, closed)}`;
    }

    /** Reach the rows of which an arrow leads to an object that the grant gives a permission on. */
    #isGiven(arrow: Arrow, mapping: TableMapping, row: Table, seen: ReadonlySet<string>): Reach {
        // match the reference itself while its row decides nothing
        const { target } = arrow;
        const derived = target.policy.permission(arrow.permission);
        const place = this.#rule.place(arrow, mapping, row);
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

            return Reach.intersection([
                Rule.follows(arrow, row),
                this.#rule.granted(derived, related, seen),
            ]);
        }

        // match the related row
        this.#rule.record(target.table);
        const other = this.#rule.alias(target.table, "access_grant_related");
        const given = this.#rule.granted(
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

        return sql`(${Rule.follows(arrow, row)} AND EXISTS (
            SELECT 1 FROM ${this.#rule.from(other)}
            WHERE ${TableMapping.column(other, arrow.key)} = ${column}
                AND ${TableMapping.scopeColumn(other, target)} = ${place}
                AND ${Rule.typed(target, other)}
                AND ${given === "all" ? sql`true` : given}
        ))`;
    }

    /** Reach the rows of which an arrow of a branch leads to an object with its permission. */
    #along(
        branch: ArrowExpression,
        mapping: TableMapping,
        row: Table,
        cycle?: PermissionCycle,
    ): Reach {
        return Reach.union(
            this.#authorizer.schema.graph.arrows(mapping, branch).map((arrow): Reach => {
                // leave an arrow of the cycle to its walk
                const permission = arrow.target.policy.permission(arrow.permission);
                if (cycle?.has(PermissionReference.key(permission)) === true) {
                    return sql`false`;
                }

                // match the object among those with the permission
                const objects = this.#related({ permission }, arrow.target, arrow.key);

                return this.#isAmong(arrow, mapping, row, objects);
            }),
        );
    }

    /** Reach the rows of which an arrow leads to one of some selected objects. */
    #isAmong(arrow: Arrow, mapping: TableMapping, row: Table, objects: SQL): SQL {
        const place = this.#rule.place(arrow, mapping, row);

        return sql`(${Rule.follows(arrow, row)}
            AND (${place}, ${TableMapping.column(row, arrow.id)}) IN (${objects}))`;
    }

    /** Select the scope and a column of a type's rows that a question reaches, by name. */
    #related(
        asked: { readonly permission: PermissionReference } | { readonly roles: readonly Asked[] },
        target: TableMapping,
        column: string,
        isPropagated = false,
    ): SQL {
        // key the roles that give some permissions, which others share, or the permission
        const [kind, by] =
            "roles" in asked
                ? ["role", this.#rule.roleKey(asked.roles)]
                : ["permission", PermissionReference.key(asked.permission)];
        const of = [by, Rule.typeKey(target), column, isPropagated];
        const name = this.#rule.set(kind, of, () =>
            this.#select(
                target,
                column,
                async (row) =>
                    "roles" in asked
                        ? await this.#rule.grants(asked.roles, target, row)
                        : await this.permission(asked.permission, target, row, new Set()),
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
        this.#rule.record(target.table);
        const row = this.#rule.alias(target.table, "access_candidate_hop");
        const reached = await reach(row);
        const propagated = isPropagated ? TableMapping.propagated(target, row) : sql`true`;

        return sql`SELECT ${TableMapping.scopeColumn(row, target)}, ${TableMapping.column(row, column)}
            FROM ${this.#rule.from(row)}
            WHERE ${Rule.typed(target, row)} AND ${propagated}
                AND ${reached === "all" ? sql`true` : this.#rule.withOpen(row, reached)}`;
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
        const relationship = this.#rule.alias(accessRelationship, "access_candidate_arrow");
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
        const here = this.#rule.alias(Scope.table, "access_candidate_scope");
        const above = sql.identifier("access_candidate_ancestor");
        const isAbove = canPropagate
            ? sql`(${subject} IN (${reached(true)}) AND EXISTS (
                SELECT 1 FROM ${this.#rule.from(here)}
                WHERE ${here.scope} = ${scope} AND EXISTS (
                    SELECT 1 FROM ${textElements(here.ancestors, "access_candidate_ancestor")}
                    WHERE ${above}.value = ${relationship.subjectScope}
                )
            ))`
            : sql`false`;

        // match a relationship from the row to one of them
        this.#rule.record(accessRelationship);
        const { definition } = mapping.policy;
        const type = target.policy.definition;

        return sql`EXISTS (
            SELECT 1 FROM ${this.#rule.from(relationship)}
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
        this.#rule.record(mapping.table);
        const step = this.#rule.alias(mapping.table, "access_candidate_step");
        const below = sql.identifier("access_candidate_below");
        const reached = sql`SELECT ${TableMapping.scopeColumn(step, mapping)} AS scope, ${TableMapping.column(step, mapping.id)} AS id FROM ${this.#rule.from(step)}`;
        const parent = TableMapping.column(step, column);

        // stop the walk at private rows
        const isPrivate = this.#rule.isPrivate(mapping, step);
        const open = isPrivate === undefined ? sql`true` : sql`NOT ${isPrivate}`;

        // match a row in a start, or in a row the walk reached, one walk for all rows
        const scope = TableMapping.scopeColumn(row, mapping);
        const above = TableMapping.column(row, column);
        const walked = this.#rule.set(
            "below",
            [started, Rule.typeKey(mapping), relation],
            async () => sql`WITH RECURSIVE ${below}(scope, id) AS (
                    ${reached} WHERE ${start(TableMapping.scopeColumn(step, mapping), parent)} AND ${open}
                    UNION ${reached} INNER JOIN ${below} ON ${parent} = ${below}.id
                        AND ${TableMapping.scopeColumn(step, mapping)} = ${below}.scope
                        WHERE ${open}
                )
                SELECT ${below}.scope, ${below}.id FROM ${below}`,
        );

        return sql`(${start(scope, above)} OR (${scope}, ${above}) IN (SELECT scope, id FROM ${walked}))`;
    }

    /** Select the object an arrow leads to from a row, as the start of a walk. */
    #start(arrow: Arrow, mapping: TableMapping, row: Table, to: string): SQL {
        // place the arrow's object
        const place = this.#rule.place(arrow, mapping, row);
        const id = this.#identified(arrow, place, TableMapping.column(row, arrow.id));

        return sql`SELECT CAST(${to} AS TEXT) AS node, CAST(${place} AS TEXT) AS scope, CAST(${id} AS TEXT) AS id
            WHERE ${Rule.follows(arrow, row)}`;
    }

    /** Select the object an arrow leads to from the object a walk is at. */
    #step(up: SQL, node: string, source: TableMapping, arrow: Arrow, to: string): SQL {
        // place the arrow's object
        this.#rule.record(source.table);
        const step = this.#rule.alias(source.table, "access_candidate_step");
        const place = this.#rule.place(arrow, source, step);
        const id = this.#identified(arrow, place, TableMapping.column(step, arrow.id));
        const { dialect } = this.#snapshot.database;
        const tables =
            dialect === "sqlite" ? sql`${up}, ${this.#rule.from(step)}` : this.#rule.from(step);

        return sql`SELECT ${to} AS node, ${place} AS scope, ${id} AS id
            FROM ${tables}
            WHERE ${up}.node = ${node}
                AND ${TableMapping.scopeColumn(step, source)} = ${up}.scope
                AND ${TableMapping.column(step, source.id)} = ${up}.id
                AND ${Rule.typed(source, step)}
                AND ${Rule.follows(arrow, step)}`;
    }

    /** Match the rows from which a walk along some steps meets an object. */
    #walked(up: SQL, starts: readonly SQL[], steps: readonly SQL[], met: readonly SQL[]): Reach {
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

    /** Read the identifier of an arrow's object from the identifier or key in a row. */
    #identified({ target, key }: Arrow, place: SQL, column: SQLWrapper): SQL {
        if (key === target.id) {
            return sql`${column}`;
        }
        this.#rule.record(target.table);
        const keyed = this.#rule.alias(target.table, "access_candidate_key");

        return sql`(SELECT ${TableMapping.column(keyed, target.id)} FROM ${this.#rule.from(keyed)}
            WHERE ${TableMapping.column(keyed, key)} = ${column}
                AND ${TableMapping.scopeColumn(keyed, target)} = ${place}
                AND ${Rule.typed(target, keyed)})`;
    }
}
