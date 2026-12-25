import { Scope, ObjectTypeReference, type ObjectReference } from "@destack/sync";
import {
    alias,
    listed,
    Predicate,
    textElements,
    type Binding,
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
import type { ChainStep, Source } from "./schema.ts";
import type { Arrow, PermissionCycle } from "./graph.ts";
import {
    CONTAINED,
    type AccessExpression,
    type ConditionExpression,
} from "../declare/expression.ts";
import { AccessContext } from "../context/context.ts";
import { Relationship } from "../relationship/relationship.ts";
import { accessRelationship, type RelationshipColumnMap } from "../relationship/table.ts";
import type { Access } from "./access.ts";
import type { Authorizer } from "./authorizer.ts";
import { ANY_SCOPE, TableMapping } from "./mapping.ts";
import { TupleCondition } from "./condition.ts";

/** Refuse the relations and searches that a policy's condition cannot read. */
const UNRELATED = {
    /** Refuse a relation. */
    exists: (via: string): never => {
        throw AccessError.of(
            "DECLARATION_BROKEN",
            `policy conditions cannot follow relations: '${via}'`,
        );
    },
    /** Refuse a search. */
    search: (): never => {
        throw AccessError.of("DECLARATION_BROKEN", "policy conditions cannot search");
    },
};

/** The rows of a table a rule reaches: every row, or the rows a condition matches. */
export type Reach = "all" | SQL;

/** Combine reaches. */
export const Reach = {
    /** Join reaches: all once any reaches all, else their conditions. */
    union(reaches: readonly Reach[]): Reach {
        // reach all once any child does
        if (reaches.some((reach) => reach === "all")) {
            return "all";
        }

        // match any child's rows
        const conditions = reaches.filter((reach): reach is SQL => reach !== "all");

        return conditions.length === 0 ? sql`false` : sql`(${sql.join(conditions, sql` OR `)})`;
    },

    /** Intersect reaches: all while every child reaches all, else their conditions. */
    intersection(reaches: readonly Reach[]): Reach {
        const conditions = reaches.filter((reach): reach is SQL => reach !== "all");

        return conditions.length === 0 ? "all" : sql`(${sql.join(conditions, sql` AND `)})`;
    },
};

/** A permission asked of a role, null for everything. */
export type Asked = PermissionReference | null;

/** An object a grant is matched against: its columns, and its row where a condition may read it. */
export interface GrantedObject {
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
export type ThroughExpression = Extract<AccessExpression, { kind: "through" }>;

/** An expression that leads to the permission of another object. */
export type ArrowExpression = Extract<
    AccessExpression,
    { kind: "through" | "granters" | "readers" }
>;

/** What the objects that a row leads to decide on it, selected by a lookup, read by a check. */
export interface Related {
    /** Reach the rows a permission allows, one met again on the way included. */
    readonly permission: (
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
    ) => Promise<Reach>;
    /** Reach the rows that an expression leads from to an object it allows. */
    readonly through: (
        expression: ArrowExpression,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle?: PermissionCycle,
    ) => Promise<Reach>;
    /** Reach the rows that arrows lead from to an object the caller's grant gives. */
    readonly granted: (
        arrows: readonly Arrow[],
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
    ) => Reach;
    /** Reach the rows of which every object they are in is open. */
    readonly open: (mapping: TableMapping, row: Table) => Reach;
    /** Reach the rows whose parent or owner a role gives any of some permissions on. */
    readonly roles: (
        permissions: readonly Asked[],
        mapping: TableMapping,
        row: Table,
    ) => Promise<Reach>;
}

/** A set of objects that a statement refers to by name, selected once. */
interface ObjectSet {
    /** The name that the statement refers to it by. */
    readonly name: SQL;
    /** Select the scope and identifier or key of each. */
    readonly select: Promise<SQL>;
}

/** The rules of a caller's permissions on the rows of one statement. */
export class Rule {
    /** What the objects that a row leads to decide. */
    readonly related: Related;
    /** The authorizer whose policies and mappings the rules follow. */
    readonly #authorizer: Authorizer;
    /** The snapshot the statement reads. */
    readonly #snapshot: Snapshot;
    /** The resolved caller. */
    readonly #access: Access;
    /** Read a table as the snapshot has it. */
    readonly #stored: (table: Table) => SQL;
    /** Whether a commit conflicts with any change of a table the statement reads. */
    readonly #isRecorded: boolean;
    /** The number of tables named so far. */
    #aliases = 0;
    /** Whether each row is open, which its condition refers to by name, by the row's table. */
    readonly #opened = new Map<Table, { readonly name: SQL; readonly reach: SQL }>();
    /** The sets of objects that the statement goes through, by what they are. */
    readonly #sets = new Map<string, ObjectSet>();
    /** The scopes of the chain with each permission of their enclosing objects, read once. */
    readonly #enclosed = new Map<string, Promise<readonly string[]>>();

    /** Write a caller's rules for one statement over a snapshot. */
    constructor(
        authorizer: Authorizer,
        snapshot: Snapshot,
        access: Access,
        related: Related,
        options: {
            /** Read a table as the snapshot has it, the live table by default. */
            readonly source?: (table: Table) => SQL;
            /** Whether a commit conflicts with any change of a table the statement reads. */
            readonly isRecorded: boolean;
        },
    ) {
        // take the caller, the snapshot and what decides beside the rows
        this.#authorizer = authorizer;
        this.#snapshot = snapshot;
        this.#access = access;
        this.related = related;
        this.#stored = options.source ?? ((table) => sql`${table}`);
        this.#isRecorded = options.isRecorded;
    }

    /** Write a statement with the sets its condition refers to, each selected once. */
    async with(statement: SQL): Promise<SQL> {
        // take the sets in the order they were met, each computed once however often it is read
        const sets: SQL[] = [];
        for (const { name, select } of this.#sets.values()) {
            sets.push(sql`${name}(scope, id) AS MATERIALIZED (${await select})`);
        }

        return sets.length === 0
            ? statement
            : sql`WITH RECURSIVE ${sql.join(sets, sql`, `)} ${statement}`;
    }

    /** Report whether a permission is of a type itself, else it is about the objects in one. */
    isOwn(permission: PermissionReference, mapping: TableMapping): boolean {
        return mapping.policy.same(this.#authorizer.schema.policy(permission));
    }

    /** Name one walk up from a row. */
    walk(): SQL {
        this.#aliases += 1;

        return sql`${sql.identifier(`access_up_${this.#aliases}`)}`;
    }

    /** Match the rows of the chain with a permission, by the person's rights and the grant. */
    async condition(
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
        const allowed = Reach.intersection([
            this.chained(mapping, row),
            await this.related.permission(permission, mapping, row, new Set()),
            this.granted(permission, {
                mapping,
                row,
                scope: this.#access.scope,
                id,
                isRelated: !this.isOwn(permission, mapping),
            }),
        ]);

        return sql`(${Rule.typed(mapping, row)} AND ${allowed === "all" ? sql`true` : allowed})`;
    }

    /** Reach the objects the caller's grant gives a permission on, directly or by a source. */
    granted(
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

        return Reach.union([...entries, ...sources]);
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

        return Reach.intersection(conditions);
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

            return Reach.intersection([limited, this.granted(same, object, seen)]);
        }

        // follow a source on the related object of each type, which the grant gives
        const arrows = this.isOwn(permission, mapping)
            ? this.#authorizer.schema.graph.sources(source, mapping)
            : [];

        return Reach.intersection([limited, this.related.granted(arrows, mapping, row, seen)]);
    }

    /** Reach the rows in the scopes of the chain and above it, all of a published type. */
    chained(mapping: TableMapping, row: Table): Reach {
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
    async rooted(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle?: PermissionCycle,
    ): Promise<Reach> {
        // take what its unions take, and another type's by the sets of the chain
        const { schema: declared } = this.#authorizer;
        const { permissions, branches } = this.isOwn(permission, mapping)
            ? declared.graph.union(permission)
            : { permissions: [permission], branches: declared.chainSets(permission) };

        // reach the rows of the scopes the caller owns, and the open ones a role on them covers
        const covered = permissions.map((each) => this.#access.covered(each));
        const owned = new Set(covered.flatMap((each) => each.owned));
        const permitted = new Set(covered.flatMap((each) => each.permitted));
        const chained = Reach.union([
            this.#placed([...owned], mapping, row),
            Reach.intersection([
                this.#placed([...permitted], mapping, row),
                permitted.size === 0 ? sql`false` : this.open(mapping, row),
            ]),
        ]);

        // reach the rows of each branch, and those a grant reaches
        const reached = await Promise.all(
            branches.map((branch) => this.#expression(branch, mapping, row, seen, false, cycle)),
        );
        const grants = await this.grants(permissions, mapping, row);

        return Reach.union([...reached, grants, chained]);
    }

    /** Reach the rows that are neither private nor in a private object, decided once for a row. */
    open(mapping: TableMapping, row: Table): Reach {
        // decide the row on the first question
        const reach = this.#opened.has(row) ? "all" : this.openAt(mapping, row);
        if (reach !== "all") {
            const name = sql`${sql.identifier(`access_open_${this.#opened.size}`)}`;
            this.#opened.set(row, { name, reach });
        }

        // refer to the answer, which `withOpen` selects around the row's condition
        const open = this.#opened.get(row);

        return open === undefined ? "all" : sql`${open.name}.is_open`;
    }

    /** Select whether a row is open once around a condition on it, where the condition asks. */
    withOpen(row: Table, condition: SQL): SQL {
        const open = this.#opened.get(row);

        return open === undefined
            ? condition
            : sql`EXISTS (SELECT 1 FROM (SELECT ${open.reach} AS is_open) AS ${open.name} WHERE ${condition})`;
    }

    /** Match a row that is neither private nor in a private object, at any depth. */
    openAt(mapping: TableMapping, row: Table): Reach {
        // require the row itself to be open
        const isPrivate = this.isPrivate(mapping, row);
        const conditions: Reach[] =
            isPrivate === undefined ? [] : [sql`NOT coalesce(${isPrivate}, false)`];

        // require each object the row is in to be open
        return Reach.intersection([...conditions, this.related.open(mapping, row)]);
    }

    /** Match the rows that take only the roles on themselves, absent for a type without any. */
    isPrivate(mapping: TableMapping, row: Table): SQL | undefined {
        // match the type's private rows, every row where the table lacks its attributes
        const condition = mapping.policy.definition.private;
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
                return Reach.union(
                    await Promise.all(
                        expression.expressions.map((child) =>
                            this.#expression(child, mapping, row, seen, isExcluded),
                        ),
                    ),
                );
            case "intersection":
                return Reach.intersection(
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
                    : Reach.intersection([include, sql`NOT coalesce(${exclude}, false)`]);
            }
            case "permission":
                return this.related.permission(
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
                return this.related.through(expression, mapping, row, seen, cycle);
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
            : this.within(scope, scopes);
    }

    /** Reach every row when the request meets a condition over its attributes, else none. */
    #context(expression: ConditionExpression, mapping: TableMapping): Reach {
        const request = (name: string) => AccessContext.attribute(this.#access.context, name);
        const match = Predicate.compile(mapping.policy.resolve(expression));

        return match({ field: request, placeholder: request, ...UNRELATED }) === true
            ? "all"
            : sql`false`;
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
            ...UNRELATED,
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
        this.record(accessRelationship);
        const relationship = this.alias(accessRelationship, "access_candidate_relationship");

        return sql`(EXISTS (
            SELECT 1 FROM ${this.from(relationship)}
            WHERE ${relationship.objectScope} = ${TableMapping.scopeColumn(row, mapping)}
                AND ${relationship.objectPackageId} = ${definition.packageId}
                AND ${relationship.objectType} = ${definition.name}
                AND ${relationship.objectId} = ${TableMapping.column(row, mapping.id)}
                AND ${relationship.relation} = ${name}
                AND ${this.#accepted(name, mapping, relationship)}
                AND ${this.matching(relationship)}
        ) OR ${held})`;
    }

    /** Match the relationships of the caller that apply to the request. */
    matching(relationship: RelationshipColumnMap): SQL {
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

    /** Reach the rows whose related object has a permission. */
    async #through(
        expression: ThroughExpression,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
        cycle?: PermissionCycle,
    ): Promise<Reach> {
        // reach the rows of the caller's scope when its enclosing object has the permission
        if (mapping.policy.definition.relations[expression.relation]?.isScope === true) {
            return this.#enclosing(expression, mapping, row);
        }

        // reach no private row through a tree
        const reached = await this.related.through(expression, mapping, row, seen, cycle);
        const isPrivate = expression.transitive ? this.isPrivate(mapping, row) : undefined;

        return isPrivate === undefined
            ? reached
            : Reach.intersection([sql`NOT ${isPrivate}`, reached]);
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
        this.record(accessRelationship);
        const relationship = this.alias(accessRelationship, "access_candidate_enclosing");
        const rows =
            objects.length === 0
                ? []
                : await this.#snapshot.query(
                      async (source) =>
                          sql`SELECT ${relationship.objectPackageId} AS "packageId", ${relationship.objectType} AS "type",
                              ${relationship.objectScope} AS "scope", ${relationship.objectId} AS "id",
                              ${relationship.relation} AS "relation"
                          FROM ${source(accessRelationship)} AS ${relationship}
                          WHERE ${listed(relationship.objectId, sql`${JSON.stringify(objects)}`)}
                              AND ${relationship.relation} IS NOT NULL AND ${this.matching(relationship)}`,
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

    /** Reach the rows a role gives any of some permissions on, or on what is above them. */
    async grants(permissions: readonly Asked[], mapping: TableMapping, row: Table): Promise<Reach> {
        // match a role on the row, and on the objects above it
        const own = this.role(
            permissions,
            mapping,
            TableMapping.scopeColumn(row, mapping),
            TableMapping.column(row, mapping.id),
        );
        const inherited: Reach[] = [await this.related.roles(permissions, mapping, row)];

        // reach the rows of a scope with a role, or below one
        const scopes = this.#scopes(permissions);
        if (mapping.scope !== undefined && scopes.length > 0) {
            const inside = this.within(TableMapping.scopeColumn(row, mapping), scopes);
            inherited.push(Reach.intersection([inside, this.open(mapping, row)]));
        }

        // reach the rows whose parent or owner is such a scope
        const { schema: declared } = this.#authorizer;
        for (const relation of new Set([mapping.parent, mapping.owner])) {
            if (relation !== undefined && scopes.length > 0) {
                const subject = declared.onlySubject(mapping.policy, relation);
                const { column } = TableMapping.field(mapping, relation);
                if (declared.policy(subject).definition.scope === true) {
                    inherited.push(this.within(TableMapping.column(row, column), scopes));
                }
            }
        }

        // keep the inherited roles off private rows
        const isPrivate = this.isPrivate(mapping, row);
        const above = Reach.union(inherited);

        return Reach.union([
            own,
            isPrivate === undefined ? above : Reach.intersection([sql`NOT ${isPrivate}`, above]),
        ]);
    }

    /** Match the objects that a role gives any of some permissions on, but a role made inside. */
    role(
        permissions: readonly Asked[],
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
        this.record(accessRelationship);
        const relationship = this.alias(accessRelationship, "access_candidate_grant");
        const roles = JSON.stringify(this.#roles(permissions));
        const select = sql`SELECT ${relationship.objectScope}, ${relationship.objectId} FROM ${this.from(relationship)}
            WHERE ${relationship.objectPackageId} = ${definition.packageId}
                AND ${relationship.objectType} = ${definition.name}
                AND ${listed(relationship.roleId, sql`${roles}`)}
                AND NOT ${Relationship.insideCondition(relationship)}
                AND ${this.matching(relationship)}
                ${isMember ? sql`` : sql`AND NOT ${relationship.isMemberOnly}`}`;
        const of = [this.roleKey(permissions), Rule.typeKey(mapping)];
        const objects = sql`SELECT scope, id FROM ${this.set("role", of, async () => select)}`;
        const stored = sql`(${scope}, ${id}) IN (${objects})`;

        return resolved.length === 0
            ? stored
            : sql`(${stored} OR ${listed(id, sql`${JSON.stringify(resolved)}`)})`;
    }

    /** List the roles that give any of some permissions. */
    #roles(permissions: readonly Asked[]): readonly string[] {
        const roles = new Set(permissions.flatMap((permission) => this.#access.roles(permission)));

        return [...roles].toSorted();
    }

    /** Report whether a binding of the caller gives any of some permissions. */
    #binds({ id, roleId }: Access["bindings"][number], permissions: readonly Asked[]): boolean {
        return permissions.some((permission) =>
            this.#access.binds({ id: roleId, binding: id, permission }),
        );
    }

    /** Key some permissions by the roles that give them to the caller, which others share. */
    roleKey(permissions: readonly Asked[]): string {
        const bound = this.#access.bindings.filter((binding) => this.#binds(binding, permissions));

        return JSON.stringify([this.#roles(permissions), bound.map(({ id }) => id)]);
    }

    /** List the scopes the caller has a grant of any of some permissions on. */
    #scopes(permissions: readonly Asked[]): string[] {
        return this.#access.bindings
            .filter(
                (binding) =>
                    this.#authorizer.schema.find(binding.object)?.definition.scope === true &&
                    this.#binds(binding, permissions),
            )
            .map((binding) => binding.object.id);
    }

    /** Match a scope that is one of some scopes, or lies below one by its scope row's ancestors. */
    within(scope: SQLWrapper, scopes: readonly string[]): SQL {
        // match every scope below the universe
        if (scopes.includes(Scope.universe.id)) {
            return sql`true`;
        }

        // match the scope, or an ancestor its scope row lists
        const values = sql`${JSON.stringify(scopes)}`;
        this.record(Scope.table);
        const here = this.alias(Scope.table, "access_candidate_scope");
        const above = sql.identifier("access_candidate_above");

        return sql`(${listed(scope, values)} OR EXISTS (
            SELECT 1 FROM ${this.from(here)}
            WHERE ${here.scope} = ${scope}
                AND EXISTS (
                    SELECT 1 FROM ${textElements(here.ancestors, "access_candidate_above")}
                    WHERE ${listed(sql`${above}.value`, values)}
                )
        ))`;
    }

    /** Match the rows an arrow holds for: with an object of its type, and with its relation. */
    static follows({ target, id, type, relation }: Arrow, row: Table): SQL {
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
    place(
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
            this.record(target.table);
            const placed = this.alias(target.table, "access_candidate_placed");

            return sql`(SELECT ${TableMapping.scopeColumn(placed, target)} FROM ${this.from(placed)}
                WHERE ${TableMapping.column(placed, key)} = ${TableMapping.column(row, id)}
                    AND ${Rule.typed(target, placed)})`;
        }

        return sql`${scope ?? TableMapping.scopeColumn(row, mapping)}`;
    }

    /** Refer to a set of objects by name, selecting it once however often a condition uses it. */
    set(kind: string, of: readonly unknown[], select: () => Promise<SQL>): SQL {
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

    /** Read a named table as the snapshot has it. */
    from(table: Table): SQL {
        const base = present(table[TABLE].source, `the table that '${table[TABLE].name}' names`);

        return sql`${this.#stored(base)} AS ${table}`;
    }

    /** Name a table for one place of the statement. */
    alias<Definition extends Table>(table: Definition, name: string) {
        this.#aliases += 1;

        return alias(table, `${name}_${this.#aliases}`);
    }

    /** Record a scan of a table the statement reads, so a commit conflicts with its changes. */
    record(table: Table): void {
        if (this.#isRecorded) {
            this.#snapshot.reads?.rows(table, {});
        }
    }

    /** Select a mapped type's rows of a table several types share, every row of its own table. */
    static typed(mapping: TableMapping, row: Table): SQL {
        const definition = mapping.policy.definition;

        return mapping.isShared === true
            ? sql`(${TableMapping.column(row, "packageId")} = ${definition.packageId} AND ${TableMapping.column(row, "type")} = ${definition.name})`
            : sql`true`;
    }

    /** Key a type as a node of a walk. */
    static typeKey({ policy }: TableMapping): string {
        return ObjectTypeReference.key(policy.typeReference);
    }
}
