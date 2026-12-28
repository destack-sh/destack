import { listed, sql, type SQL, type Table } from "@destack/db";
import { ObjectTypeReference } from "@destack/sync";
import type { AccessExpression } from "../declare/expression.ts";
import { PermissionReference } from "../declare/permission.ts";
import { GrantPermission } from "../grant/permission.ts";
import type { Arrow } from "./graph.ts";
import { ANY_SCOPE, TableMapping } from "./mapping.ts";
import { type ArrowExpression, type Asked, Reach, Rule } from "./rule.ts";
import type { Source } from "./schema.ts";

/** What a check asks of some objects for one permission. */
export type QuestionKind =
    /** Whether the caller has a permission on a row in hand, its gates and grant included. */
    | "row"
    /** Whether a permission's rule or a role allows it. */
    | "permission"
    /** Whether the caller's grant gives a permission. */
    | "grant"
    /** Whether the object, and all it is in, is not private. */
    | "open"
    /** Whether a permission is allowed on the object or on one above it. */
    | "above";

/** A question about the objects of one type. */
export type Question = {
    /** The mapping of the objects' type. */
    readonly mapping: TableMapping;
    /** The arrow that led to the objects, absent for the rows in hand. */
    readonly arrow?: Arrow;
} & (
    | {
          /** What it asks. */
          readonly kind: QuestionKind;
          /** The permission it asks for, any one of the type for `open`. */
          readonly permission: PermissionReference;
      }
    | {
          /** Whether a role on the object, or above it, gives any of some permissions. */
          readonly kind: "role";
          /** The permissions. */
          readonly permissions: readonly Asked[];
      }
);

/** The conditions and keys of questions. */
export const Question = {
    /** Match the rows for which a question is answered with yes. */
    async where(question: Question, row: Table, rule: Rule): Promise<SQL> {
        const reach = await questionReach(question, row, rule);

        return reach === "all" ? sql`true` : reach;
    },

    /** Key a question by what its answer depends on beside the object. */
    key(question: Question): string {
        // tell trees and grants to any scope apart
        const { kind, mapping, arrow } = question;
        const type = ObjectTypeReference.key(mapping.policy.typeReference);
        const column = kind === "above" ? arrow?.id : undefined;
        const isAnywhere = kind === "grant" && arrow?.scope === ANY_SCOPE;
        const permissions = question.kind === "role" ? question.permissions : [question.permission];

        return JSON.stringify([
            kind,
            permissions.map((permission) => permissionKey(permission)),
            type,
            column,
            isAnywhere,
        ]);
    },
};

/** An arrow from some objects, and what it asks of the ones it leads to. */
export interface Step {
    /** The key of the step among those of its question. */
    readonly key: string;
    /** The arrow. */
    readonly arrow: Arrow;
    /** The question. */
    readonly question: Question;
}

/** Keys of steps. */
export const Step = {
    /** Key a step by its question and where its arrow starts. */
    key(kind: Question["kind"], arrow: Arrow, permissions: readonly Asked[] = []): string {
        // add the permissions of a role
        const { permission, id, key, relation, scope, link } = arrow;
        const { typeReference } = arrow.target.policy;

        return JSON.stringify([
            kind,
            ObjectTypeReference.key(typeReference),
            permission,
            permissions.map((each) => permissionKey(each)),
            id,
            key,
            relation,
            scope,
            link,
        ]);
    },
};

/** What a step found for some objects, by their positions. */
export interface StepOutcome {
    /** The objects it leads somewhere from. */
    readonly leading: ReadonlySet<number>;
    /** The objects it leads from to one that its question allows. */
    readonly allowed: ReadonlySet<number>;
}

/** Reach the rows for which a question is answered with yes. */
async function questionReach(question: Question, row: Table, rule: Rule): Promise<Reach> {
    // match the roles that give any of the permissions
    const { mapping, arrow } = question;
    if (question.kind === "role") {
        return roleReach(question.permissions, mapping, row, rule);
    }

    // match the permission by the kind of question
    const { kind, permission } = question;
    switch (kind) {
        case "row": {
            // refuse at a gate
            if (rule.access.blocked(permission) !== undefined) {
                return sql`false`;
            }

            // require the chain, the permission and the grant
            const chain = rule.access.scopes.flatMap(({ id, scope }) => [id, scope]);

            return Reach.intersection([
                Rule.typed(mapping, row),
                scopeReach([...new Set(chain)], mapping, row, rule),
                await permissionReach(permission, mapping, row, rule),
                grantReach(permission, question, row, rule),
            ]);
        }
        case "permission":
            return await permissionReach(permission, mapping, row, rule);
        case "open":
            return openReach(mapping, row, rule);
        case "grant":
            return grantReach(permission, question, row, rule);
        case "above": {
            // take the permission on the object or above it
            const own = await permissionReach(permission, mapping, row, rule);
            const above = stepReach("above", arrow === undefined ? [] : [arrow], row, rule);

            return Reach.union([own, withoutPrivate(above, mapping, row, rule)]);
        }
    }
}

/** Reach the rows in some scopes, or all of a published type. */
function scopeReach(
    scopes: readonly string[],
    mapping: TableMapping,
    row: Table,
    rule: Rule,
): Reach {
    if (scopes.length === 0) {
        return sql`false`;
    } else if (mapping.scope === undefined || mapping.policy.publishesTo(rule.access)) {
        return "all";
    }

    return listed(TableMapping.scopeColumn(row, mapping), sql`${JSON.stringify(scopes)}`);
}

/** Reach the rows that a permission allows. */
async function permissionReach(
    permission: PermissionReference,
    mapping: TableMapping,
    row: Table,
    rule: Rule,
    seen: ReadonlySet<string> = new Set(),
): Promise<Reach> {
    // take the permissions and branches of its union
    const key = PermissionReference.key(permission);
    if (seen.has(key)) {
        return sql`false`;
    }
    const within = new Set([...seen, key]);
    const { permissions, branches } = rule.isOwn(permission, mapping)
        ? rule.schema.graph.union(permission)
        : { permissions: [permission], branches: rule.schema.chainSets(permission) };

    // reach the rows that a role on their scope covers
    const covered = permissions.map((each) => rule.access.covered(each));
    const owned = new Set(covered.flatMap((each) => each.owned));
    const permitted = new Set(covered.flatMap((each) => each.permitted));
    const chained = Reach.union([
        scopeReach([...owned], mapping, row, rule),
        Reach.intersection([
            scopeReach([...permitted], mapping, row, rule),
            openReach(mapping, row, rule),
        ]),
    ]);

    // reach the rows of each branch
    const reaches = await Promise.all(
        branches.map((branch) => expressionReach(branch, mapping, row, rule, within)),
    );

    return Reach.union([...reaches, roleReach(permissions, mapping, row, rule), chained]);
}

/** Reach the rows that an expression allows. */
async function expressionReach(
    expression: AccessExpression,
    mapping: TableMapping,
    row: Table,
    rule: Rule,
    seen: ReadonlySet<string>,
    isExcluded = false,
): Promise<Reach> {
    switch (expression.kind) {
        case "union":
        case "intersection": {
            const reaches = await Promise.all(
                expression.expressions.map((each) =>
                    expressionReach(each, mapping, row, rule, seen, isExcluded),
                ),
            );

            return Reach[expression.kind](reaches);
        }
        case "exclusion": {
            const { include, exclude } = expression;
            const reach = await expressionReach(include, mapping, row, rule, seen, isExcluded);
            const other = await expressionReach(exclude, mapping, row, rule, seen, !isExcluded);

            return other === "all"
                ? sql`false`
                : Reach.intersection([reach, sql`NOT coalesce(${other}, false)`]);
        }
        case "permission": {
            const permission = mapping.policy.permission(expression.name);

            return await permissionReach(permission, mapping, row, rule, seen);
        }
        case "through":
        case "granters":
        case "readers":
            return await arrowReach(expression, mapping, row, rule);
        case "none":
        case "resource":
        case "context":
        case "assignee":
        case "member":
        case "relation":
        case "contained":
        case "subjectSet":
        case "self":
            return await rule.leaf(expression, mapping, row, isExcluded);
    }
}

/** Reach the rows by the objects that an expression leads to. */
async function arrowReach(
    expression: ArrowExpression,
    mapping: TableMapping,
    row: Table,
    rule: Rule,
): Promise<Reach> {
    // reach the rows by their enclosing scopes
    const { relations } = mapping.policy.definition;
    if (expression.kind === "through" && relations[expression.relation]?.isScope === true) {
        return await rule.enclosing(expression, mapping, row);
    }

    // exclude private rows
    const isTree = expression.kind === "through" && expression.transitive;
    const arrows = rule.schema.graph.leading(mapping, expression);
    const reach = stepReach(isTree ? "above" : "permission", arrows, row, rule);

    return expression.kind === "through" ? withoutPrivate(reach, mapping, row, rule) : reach;
}

/** Reach the open rows, whose containers are all there and open. */
function openReach(mapping: TableMapping, row: Table, rule: Rule): Reach {
    const closed = rule.schema.graph.containers(mapping).flatMap((arrow) => {
        const { leading, allowed } = rule.outcome(Step.key("open", arrow));

        return [...leading.difference(allowed)];
    });

    return withoutPrivate(sql`NOT ${isAt(row, closed)}`, mapping, row, rule);
}

/** Reach the rows with a role on them or above them. */
function roleReach(
    permissions: readonly Asked[],
    mapping: TableMapping,
    row: Table,
    rule: Rule,
): Reach {
    // match a role on the row and above it
    const scope = TableMapping.scopeColumn(row, mapping);
    const own = rule.role(permissions, mapping, row);
    const owners = rule.schema.graph.owners(mapping);
    const above: Reach[] = [stepReach("role", owners, row, rule, permissions)];

    // reach the open rows of a scope with a role
    const scopes = rule.scopes(permissions);
    if (mapping.scope !== undefined && scopes.length > 0) {
        const inside = rule.within(scope, scopes);
        above.push(Reach.intersection([inside, openReach(mapping, row, rule)]));
    }

    // reach the rows whose parent or owner is such a scope
    for (const column of scopes.length === 0 ? [] : rule.schema.scopeColumns(mapping)) {
        above.push(rule.within(TableMapping.column(row, column), scopes));
    }

    return Reach.union([own, withoutPrivate(Reach.union(above), mapping, row, rule)]);
}

/** Reach the rows that the caller's grant covers. */
function grantReach(
    permission: PermissionReference,
    question: Question,
    row: Table,
    rule: Rule,
    seen: ReadonlySet<string> = new Set(),
): Reach {
    // reach every row without a grant
    const { permissions } = rule.access;
    if (permissions === undefined) {
        return "all";
    }

    // add nothing for a source met again
    const key = PermissionReference.key(permission);
    if (seen.has(key)) {
        return sql`false`;
    }
    const within = new Set([...seen, key]);

    // match the rows of its entries and of its sources
    const entries = permissions
        .filter(
            (entry) =>
                !GrantPermission.isOnApproval(entry) &&
                GrantPermission.implies(entry.permission, permission),
        )
        .map((entry) => entryReach(entry, permission, question, row, rule));
    const sources = rule.schema
        .sources(permission)
        .map((source) => sourceReach(source, permission, question, row, rule, within));

    return Reach.union([...entries, ...sources]);
}

/** Report whether a grant's conditions are about other rows than a question's. */
function isRelated(permission: PermissionReference, { kind, mapping }: Question, rule: Rule) {
    return kind !== "row" || !rule.isOwn(permission, mapping);
}

/** Reach the rows one grant entry covers. */
function entryReach(
    entry: GrantPermission,
    permission: PermissionReference,
    question: Question,
    row: Table,
    rule: Rule,
): Reach {
    // require the entry's scope, or a scope the type reads through
    const { kind, mapping, arrow } = question;
    const { access } = rule;
    const conditions: Reach[] = [];
    if (entry.scope !== undefined) {
        const isAlong = rule.schema
            .path(permission)
            .some((_, depth) => access.scopes[depth]?.id === entry.scope);
        const along = isAlong ? [access.scope, entry.scope] : [entry.scope];
        const isAnywhere = kind === "grant" && arrow?.scope === ANY_SCOPE;
        const scope = kind === "row" ? access.scope : isAnywhere ? ANY_SCOPE : undefined;
        conditions.push(
            scope === undefined
                ? listed(TableMapping.scopeColumn(row, mapping), sql`${JSON.stringify(along)}`)
                : along.includes(scope)
                  ? "all"
                  : sql`false`,
        );
    }

    // require the entry's object and condition
    if (entry.objectId !== undefined) {
        conditions.push(sql`${TableMapping.column(row, mapping.id)} = ${entry.objectId}`);
    }
    if (entry.where !== undefined) {
        const { where: condition } = entry;
        conditions.push(
            isRelated(permission, question, rule)
                ? sql`false`
                : rule.resource({ kind: "resource", condition }, mapping, row, false),
        );
    }

    return Reach.intersection(conditions);
}

/** Reach the rows that the grant covers by a source. */
function sourceReach(
    { relation, permission: name, where: condition }: Source,
    permission: PermissionReference,
    question: Question,
    row: Table,
    rule: Rule,
    seen: ReadonlySet<string>,
): Reach {
    // refuse a related object under a condition
    const { mapping } = question;
    if (isRelated(permission, question, rule) && condition !== undefined) {
        return sql`false`;
    }
    const own =
        condition === undefined
            ? "all"
            : rule.resource({ kind: "resource", condition }, mapping, row, false);

    // follow a source on the row or a related object
    const source = { permission: name, ...(relation === undefined ? {} : { relation }) };
    const arrows = rule.isOwn(permission, mapping)
        ? rule.schema.graph.sources(source, mapping)
        : [];
    const reach =
        relation === undefined
            ? grantReach({ ...permission, name }, question, row, rule, seen)
            : stepReach("grant", arrows, row, rule);

    return Reach.intersection([own, reach]);
}

/** Reach the rows by the outcomes of some arrows. */
function stepReach(
    kind: Question["kind"],
    arrows: readonly Arrow[],
    row: Table,
    rule: Rule,
    permissions: readonly Asked[] = [],
): SQL {
    const positions = arrows.flatMap((arrow) => [
        ...rule.outcome(Step.key(kind, arrow, permissions)).allowed,
    ]);

    return isAt(row, positions);
}

/** Exclude the private rows from some rows. */
function withoutPrivate(reach: Reach, mapping: TableMapping, row: Table, rule: Rule): Reach {
    const isPrivate = rule.isPrivate(mapping, row);

    return isPrivate === undefined ? reach : Reach.intersection([sql`NOT ${isPrivate}`, reach]);
}

/** Match the rows at some positions. */
function isAt(row: Table, positions: readonly number[]): SQL {
    const names = JSON.stringify([...new Set(positions)].map(String));

    return sql`(${listed(sql`CAST(${Rule.position(row)} AS TEXT)`, sql`${names}`)})`;
}

/** Key a permission of a role, or everything. */
function permissionKey(permission: Asked): string {
    return permission === null ? "*" : PermissionReference.key(permission);
}
