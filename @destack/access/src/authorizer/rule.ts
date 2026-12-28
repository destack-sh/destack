import { type ObjectReference, Scope } from "@destack/sync";
import {
    alias,
    combine,
    listed,
    Predicate,
    ROW_POSITION,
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
import { TableMapping } from "./mapping.ts";
import type { StepOutcome } from "./question.ts";
import type { AccessSchema, ChainStep } from "./schema.ts";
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

        return conditions.length === 0 ? sql`false` : combine(conditions, "OR");
    },

    /** Intersect reaches: all while every child reaches all, else their conditions. */
    intersection(reaches: readonly Reach[]): Reach {
        const conditions = reaches.filter((reach): reach is SQL => reach !== "all");

        return conditions.length === 0 ? "all" : combine(conditions, "AND");
    },
};

/** A permission asked of a role, null for everything. */
export type Asked = PermissionReference | null;

/** An expression following a relation to a related object's permission. */
export type ThroughExpression = Extract<AccessExpression, { kind: "through" }>;

/** An expression that leads to the permission of another object. */
export type ArrowExpression = Extract<
    AccessExpression,
    { kind: "through" | "granters" | "readers" }
>;

/** An expression that a row, its scope and the caller decide. */
export type LeafExpression = Exclude<
    AccessExpression,
    ArrowExpression | { kind: "union" | "intersection" | "exclusion" | "permission" }
>;

/** The conditions of a caller's rules on the rows of one statement. */
export class Rule {
    /** The policies and mappings the rules follow. */
    readonly schema: AccessSchema;
    /** The snapshot the statement reads. */
    readonly #snapshot: Snapshot;
    /** The resolved caller. */
    readonly access: Access;
    /** Read a table as the snapshot has it. */
    readonly #stored: (table: Table) => SQL;
    /** Whether a commit conflicts with any change of a table the statement reads. */
    readonly #isRecorded: boolean;
    /** What each step found about the rows, by its key. */
    readonly #outcomes: ReadonlyMap<string, StepOutcome>;
    /** The number of tables named so far. */
    #aliases = 0;
    /** The scopes of the chain with each permission of their enclosing objects, read once. */
    readonly #enclosed = new Map<string, Promise<readonly string[]>>();

    /** Write a caller's rules for one statement over a snapshot. */
    constructor(
        authorizer: Authorizer,
        snapshot: Snapshot,
        access: Access,
        options: {
            /** Read a table as the snapshot has it, the live table by default. */
            readonly source?: (table: Table) => SQL;
            /** Whether a commit conflicts with any change of a table the statement reads. */
            readonly isRecorded: boolean;
            /** What each step found about rows in hand, by its key. */
            readonly outcomes?: ReadonlyMap<string, StepOutcome>;
        },
    ) {
        // take the caller and the snapshot
        this.schema = authorizer.schema;
        this.#snapshot = snapshot;
        this.access = access;
        this.#stored = options.source ?? ((table) => sql`${table}`);
        this.#isRecorded = options.isRecorded;
        this.#outcomes = options.outcomes ?? new Map<string, StepOutcome>();
    }

    /** Read what a step found about the rows in hand. */
    outcome(key: string): StepOutcome {
        return present(this.#outcomes.get(key), `the outcome of step '${key}'`);
    }

    /** Report whether a permission is of a type itself, else it is about the objects in one. */
    isOwn(permission: PermissionReference, mapping: TableMapping): boolean {
        return mapping.policy.same(this.schema.policy(permission));
    }

    /** Match the rows that take only the roles on themselves, absent for a type without any. */
    isPrivate(mapping: TableMapping, row: Table): SQL | undefined {
        // match the type's private rows, every row where the table lacks its attributes
        const condition = mapping.policy.definition.private;
        if (condition === undefined) {
            return undefined;
        }
        const reach = this.resource({ kind: "resource", condition }, mapping, row, true);

        return reach === "all" ? sql`true` : sql`coalesce(${reach}, false)`;
    }

    /** Reach the rows that a leaf of a rule allows. */
    async leaf(
        expression: LeafExpression,
        mapping: TableMapping,
        row: Table,
        isExcluded: boolean,
    ): Promise<Reach> {
        switch (expression.kind) {
            case "none":
                return sql`false`;
            case "resource":
                return this.resource(expression, mapping, row, isExcluded);
            case "context":
                return this.context(expression, mapping);
            case "member":
                return this.access.isMember() ? "all" : sql`false`;
            case "assignee":
                return this.#assignee(mapping, row);
            case "relation":
                return this.#relation(expression.name, mapping, row);
            case "contained":
                return this.#contained(expression, mapping, row);
            case "subjectSet":
                return this.#subjectSet(expression, mapping, row);
            case "self":
                return this.#self(mapping, row);
        }
    }

    /** List the scopes that contain the caller as one of some principals. */
    containing({ principals }: Extract<AccessExpression, { kind: "contained" }>): string[] {
        const { authority } = this.access;
        const isNamed =
            principals === undefined ||
            principals.some((type) => authority.matches({ ...type, scope: "*", id: "*" }));

        return isNamed
            ? authority.subjects.flatMap(({ relation, id }) => (relation === CONTAINED ? [id] : []))
            : [];
    }

    /** Reach the scopes the caller is inside, or the rows living in them. */
    #contained(
        expression: Extract<AccessExpression, { kind: "contained" }>,
        mapping: TableMapping,
        row: Table,
    ): Reach {
        // require a scope with a principal of the named types
        const scopes = this.containing(expression);
        const { authority } = this.access;
        if (scopes.length === 0) {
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

        // match the rows living in one
        return listed(TableMapping.scopeColumn(row, mapping), sql`${JSON.stringify(scopes)}`);
    }

    /** List the scopes where the caller is in one object's subject set. */
    setScopes({ object, id, relation }: Extract<AccessExpression, { kind: "subjectSet" }>) {
        return this.access.authority.subjects
            .filter(
                (subject) =>
                    subject.packageId === object.packageId &&
                    subject.type === object.type &&
                    subject.id === id &&
                    subject.relation === relation,
            )
            .map((subject) => subject.scope);
    }

    /** Reach the rows in the scopes of a subject set. */
    #subjectSet(
        expression: Extract<AccessExpression, { kind: "subjectSet" }>,
        mapping: TableMapping,
        row: Table,
    ): Reach {
        // list the scopes of the caller's memberships in the set
        const scopes = this.setScopes(expression);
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
    context(expression: ConditionExpression, mapping: TableMapping): Reach {
        const request = (name: string) => AccessContext.attribute(this.access.context, name);
        const match = Predicate.compile(mapping.policy.resolve(expression));

        return match({ field: request, placeholder: request, ...UNRELATED }) === true
            ? "all"
            : sql`false`;
    }

    /** Reach the rows meeting a condition over their attributes. */
    resource(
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
        const context = this.access.context;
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
        const { authority } = this.access;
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
        const { authority, context } = this.access;
        const applying = TupleCondition.where(relationship, TupleCondition.values(context));

        return sql`(${authority.matchRelationship(relationship)} AND ${applying})`;
    }

    /** Match the relationships with a subject the relation accepts, as `accepts` decides. */
    #accepted(name: string, mapping: TableMapping, relationship: RelationshipColumnMap): SQL {
        const { subjects } = this.schema.relation(mapping.policy, name);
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

        return accepted.length === 0 ? sql`false` : combine(accepted, "OR");
    }

    /** Match a field's subject against the caller: typed columns, or an identifier of one type. */
    #field(
        name: string,
        field: TableMapping["relations"][string],
        mapping: TableMapping,
        row: Table,
    ): SQL {
        // match a subject by the type, scope and relation in the row's columns
        const { authority } = this.access;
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
        const type = this.schema.onlySubject(mapping.policy, name);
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

    /** Reach the rows that are the caller's own principal. */
    #self(mapping: TableMapping, row: Table): SQL {
        const definition = mapping.policy.definition;

        return this.access.authority.match({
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
    async enclosing(
        expression: ThroughExpression,
        mapping: TableMapping,
        row: Table,
    ): Promise<Reach> {
        const scopes = await this.enclosingScopes(expression, mapping);

        return listed(TableMapping.scopeColumn(row, mapping), sql`${JSON.stringify(scopes)}`);
    }

    /** List the chain's scopes whose enclosing objects give a permission, read once. */
    enclosingScopes(
        expression: ThroughExpression,
        mapping: TableMapping,
    ): Promise<readonly string[]> {
        // reuse the scopes read before
        const { packageId, name } = mapping.policy.definition;
        const key = JSON.stringify([packageId, name, expression.relation, expression.permission]);
        const scopes = this.#enclosed.get(key) ?? this.#enclosingScopes(expression, mapping);
        this.#enclosed.set(key, scopes);

        return scopes;
    }

    /** Read the chain's scopes whose enclosing objects give the caller a permission. */
    async #enclosingScopes(
        expression: ThroughExpression,
        mapping: TableMapping,
    ): Promise<readonly string[]> {
        // find the objects deciding each scope
        const { authority, scopes } = this.access;
        const decided = scopes.map((scope, depth) => ({
            scope: scope.id,
            steps: this.schema.chainSteps(mapping.policy, expression, scopes.slice(depth)),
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

    /** Match the rows that a role gives any of some permissions on, but a role made inside. */
    role(permissions: readonly Asked[], mapping: TableMapping, row: Table): SQL {
        const roles = JSON.stringify(this.#roles(permissions));

        return this.#bound(
            mapping,
            row,
            (binding) => this.#binds(binding, permissions),
            (relationship) => listed(relationship.roleId, sql`${roles}`),
        );
    }

    /** Match the rows on which the caller has a role of their own. */
    #assignee(mapping: TableMapping, row: Table): SQL {
        return this.#bound(
            mapping,
            row,
            ({ subject }) => subject.id !== "*" && subject.scope !== "*",
            (relationship) => sql`${relationship.roleId} IS NOT NULL
                AND ${relationship.subjectId} <> '*' AND ${relationship.subjectScope} <> '*'`,
        );
    }

    /** Match the rows on which some of the caller's roles are. */
    #bound(
        mapping: TableMapping,
        row: Table,
        counts: (binding: Access["bindings"][number]) => boolean,
        where: (relationship: RelationshipColumnMap) => SQL,
    ): SQL {
        // list the objects that the resolved bindings are on
        const definition = mapping.policy.definition;
        const isMember = this.access.isMember();
        const resolved = this.access.bindings
            .filter(
                (binding) =>
                    binding.object.packageId === definition.packageId &&
                    binding.object.type === definition.name &&
                    (!binding.isMemberOnly || isMember) &&
                    !Relationship.isInside(binding) &&
                    counts(binding),
            )
            .map((binding) => binding.object.id);

        // match this database's grants of the roles
        this.record(accessRelationship);
        const relationship = this.alias(accessRelationship, "access_candidate_grant");
        const id = TableMapping.column(row, mapping.id);
        const stored = sql`EXISTS (SELECT 1 FROM ${this.from(relationship)}
            WHERE ${relationship.objectPackageId} = ${definition.packageId}
                AND ${relationship.objectType} = ${definition.name}
                AND ${relationship.objectScope} = ${TableMapping.scopeColumn(row, mapping)}
                AND ${relationship.objectId} = ${id}
                AND ${where(relationship)}
                AND NOT ${Relationship.insideCondition(relationship)}
                AND ${this.matching(relationship)}
                ${isMember ? sql`` : sql`AND NOT ${relationship.isMemberOnly}`})`;

        return resolved.length === 0
            ? stored
            : sql`(${stored} OR ${listed(id, sql`${JSON.stringify(resolved)}`)})`;
    }

    /** List the roles that give any of some permissions. */
    #roles(permissions: readonly Asked[]): readonly string[] {
        const roles = new Set(permissions.flatMap((permission) => this.access.roles(permission)));

        return [...roles].toSorted();
    }

    /** Report whether a binding of the caller gives any of some permissions. */
    #binds({ id, roleId }: Access["bindings"][number], permissions: readonly Asked[]): boolean {
        return permissions.some((permission) =>
            this.access.binds({ id: roleId, binding: id, permission }),
        );
    }

    /** List the scopes the caller has a grant of any of some permissions on. */
    scopes(permissions: readonly Asked[]): string[] {
        return this.access.bindings
            .filter(
                (binding) =>
                    this.schema.find(binding.object)?.definition.scope === true &&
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

    /** Read the position of a row in hand. */
    static position(row: Table): SQL {
        return sql`${sql.identifier(row[TABLE].name)}.${sql.identifier(ROW_POSITION)}`;
    }

    /** Select a mapped type's rows of a table several types share, every row of its own table. */
    static typed(mapping: TableMapping, row: Table): SQL {
        const definition = mapping.policy.definition;

        return mapping.isShared === true
            ? sql`(${TableMapping.column(row, "packageId")} = ${definition.packageId} AND ${TableMapping.column(row, "type")} = ${definition.name})`
            : sql`true`;
    }
}
