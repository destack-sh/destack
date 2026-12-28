import { Scope } from "@destack/sync";
import type { AccessExpression } from "../declare/expression.ts";
import { PermissionReference } from "../declare/permission.ts";
import type { TableMapping } from "./mapping.ts";
import type { ArrowExpression, Rule } from "./rule.ts";

/** The extents in rising order. */
const EXTENTS = ["none", "some", "all"] as const;

/** How many objects of an area a permission allows. */
export type Extent = (typeof EXTENTS)[number];

/** The open or closed objects of a type in a scope. */
export interface Area {
    /** The mapping of the type. */
    readonly mapping: TableMapping;
    /** The scope, absent for any. */
    readonly scope: string | undefined;
    /** Whether the objects and their containers are not private. */
    readonly isOpen: boolean;
}

/** The extents of permissions without shares on objects. */
export const Extent = {
    /** Find how many objects of an area a permission allows by a caller's rules. */
    async of(permission: PermissionReference, area: Area, rule: Rule): Promise<Extent> {
        // repeat until no extent grows
        for (let known: ReadonlyMap<string, Extent> = new Map(); ;) {
            const found = new Map<string, Extent>();
            const extent = await permissionExtent(permission, area, rule, known, found);
            if ([...found].every(([key, each]) => each === (known.get(key) ?? "none"))) {
                return extent;
            }
            known = new Map([...known, ...found]);
        }
    },
};

/** Find the extent of a permission once in each round. */
async function permissionExtent(
    permission: PermissionReference,
    area: Area,
    rule: Rule,
    known: ReadonlyMap<string, Extent>,
    found: Map<string, Extent>,
): Promise<Extent> {
    // reuse the extent of this round, or the last one's in a cycle
    const key = JSON.stringify([PermissionReference.key(permission), area.scope, area.isOpen]);
    const last = found.get(key);
    if (last !== undefined) {
        return last;
    }
    found.set(key, known.get(key) ?? "none");

    // take a role on the scope, else the rule
    const role = roleExtent(permission, area, rule);
    const expression = rule.schema.expression(permission);
    const extent =
        role === "all"
            ? role
            : largest([role, await expressionExtent(expression, area, rule, known, found)]);
    found.set(key, extent);

    return extent;
}

/** Find how many objects a role on their scope covers. */
function roleExtent(
    permission: PermissionReference,
    { mapping, scope, isOpen }: Area,
    rule: Rule,
): Extent {
    // list the scopes that a role covers
    const { access } = rule;
    const { owned, permitted } = access.covered(permission);
    const scopes = isOpen ? [...owned, ...permitted] : owned;
    const isEverywhere = mapping.scope === undefined || mapping.policy.publishesTo(access);
    if (scopes.length > 0 && (isEverywhere || (scope !== undefined && scopes.includes(scope)))) {
        return "all";
    }

    // leave a scope outside the chain to the check
    const isChained = access.scopes.some(({ id }) => id === scope);
    const isBound = isOpen && rule.scopes([permission]).length > 0;

    return (scopes.length > 0 || isBound) && (isEverywhere || !isChained) ? "some" : "none";
}

/** Find how many objects an expression allows. */
async function expressionExtent(
    expression: AccessExpression,
    area: Area,
    rule: Rule,
    known: ReadonlyMap<string, Extent>,
    found: Map<string, Extent>,
): Promise<Extent> {
    const { mapping } = area;
    switch (expression.kind) {
        case "union":
        case "intersection": {
            // find each in turn, as they share the round
            const extents: Extent[] = [];
            for (const each of expression.expressions) {
                extents.push(await expressionExtent(each, area, rule, known, found));
            }

            return expression.kind === "union" ? largest(extents) : smallest(extents);
        }
        case "exclusion": {
            const extent = await expressionExtent(expression.include, area, rule, known, found);

            return extent === "none" ? "none" : "some";
        }
        case "permission": {
            const permission = mapping.policy.permission(expression.name);

            return await permissionExtent(permission, area, rule, known, found);
        }
        case "member":
            return rule.access.isMember() ? "all" : "none";
        case "context":
            return rule.context(expression, mapping) === "all" ? "all" : "none";
        case "contained":
            return mapping.policy.definition.scope === true
                ? "none"
                : scopeExtent(rule.containing(expression), area);
        case "subjectSet":
            return scopeExtent(setScopes(expression, rule), area);
        case "through":
        case "granters":
        case "readers":
            return await arrowExtent(expression, area, rule, known, found);
        case "none":
        case "assignee":
        case "relation":
        case "resource":
        case "self":
            return "none";
    }
}

/** Find how many objects a rule through other objects allows. */
async function arrowExtent(
    expression: ArrowExpression,
    area: Area,
    rule: Rule,
    known: ReadonlyMap<string, Extent>,
    found: Map<string, Extent>,
): Promise<Extent> {
    // take the enclosing scopes
    const { mapping, scope, isOpen } = area;
    const { relations } = mapping.policy.definition;
    if (expression.kind === "through" && relations[expression.relation]?.isScope === true) {
        return scopeExtent(await rule.enclosingScopes(expression, mapping), area);
    }

    // take the related objects, closed for a container
    const containers = rule.schema.containerRelations(mapping);
    const isContainer =
        expression.kind === "through" &&
        containers.length === 1 &&
        containers[0] === expression.relation;

    // stop at the first type with an allowed object
    for (const arrow of rule.schema.graph.leading(mapping, expression)) {
        const { target, permission, type, link } = arrow;
        const isBeside = arrow.scope === undefined && type === undefined && link === undefined;
        const other = {
            mapping: target,
            scope: isBeside ? scope : undefined,
            isOpen: isOpen || !isContainer,
        };
        const named = target.policy.permission(permission);
        if ((await permissionExtent(named, other, rule, known, found)) !== "none") {
            return "some";
        }
    }

    return "none";
}

/** Find how many objects of an area live in some scopes. */
function scopeExtent(scopes: readonly string[], { scope }: Area): Extent {
    if (scope === undefined) {
        return scopes.length > 0 ? "some" : "none";
    }

    return scopes.includes(scope) ? "all" : "none";
}

/** List the scopes whose objects a set of subjects allows. */
function setScopes(
    expression: Extract<AccessExpression, { kind: "subjectSet" }>,
    rule: Rule,
): readonly string[] {
    // take the scopes of the sets themselves
    const sets = rule.setScopes(expression);
    if (expression.scope === "row" || sets.length === 0) {
        return sets;
    }

    // add each scope below one of them
    const { scopes } = rule.access;
    const isUniversal = sets.includes(Scope.universe.id);
    const below = scopes.filter(
        (_, depth) => isUniversal || scopes.slice(depth).some(({ id }) => sets.includes(id)),
    );

    return [...below.map(({ id }) => id), ...sets];
}

/** Take the largest of some extents. */
function largest(extents: readonly Extent[]): Extent {
    return EXTENTS.findLast((extent) => extents.includes(extent)) ?? "none";
}

/** Take the smallest of some extents. */
function smallest(extents: readonly Extent[]): Extent {
    return EXTENTS.find((extent) => extents.includes(extent)) ?? "all";
}
