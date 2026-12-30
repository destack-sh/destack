import { ObjectTypeReference } from "@destack/sync";
import type { AccessExpression } from "../declare/expression.ts";
import { PermissionReference } from "../declare/permission.ts";
import type { Policy } from "../declare/policy.ts";
import { TableMapping } from "./mapping.ts";
import type { AccessSchema, Source } from "./schema.ts";

/** An arrow from a row, along its columns, to a permission on an object of one type. */
export interface Arrow {
    /** The mapping of the object's type. */
    readonly target: TableMapping;
    /** The permission on the object. */
    readonly permission: string;
    /** The row's column with the object's identifier or key. */
    readonly id: string;
    /** The object's column the row's column matches. */
    readonly key: string;
    /** The scope of every such object, absent for the row's own or the one in its columns. */
    readonly scope?: string;
    /** The row's columns with the object's type and scope, absent for a relation to one type. */
    readonly type?: {
        readonly packageId: string;
        readonly type: string;
        readonly scope: string;
    };
    /** The relation whose relationships lead to the objects, absent for the row's columns. */
    readonly link?: string;
    /** The relations in a column of the row that the arrow holds for, or does not. */
    readonly relation?: {
        readonly column: string;
        readonly names: readonly string[];
        readonly isListed: boolean;
    };
}

/** A type that the rule of a permission reads. */
export interface RuleType {
    /** The mapping of the type. */
    readonly mapping: TableMapping;
    /** The arrows from its objects, by key. */
    readonly arrows: ReadonlyMap<string, Arrow>;
    /** The permissions on its objects. */
    readonly permissions: readonly PermissionReference[];
    /** The relations and conditions of its objects. */
    readonly leaves: readonly AccessExpression[];
}

/** A permission with those of the same object that its unions take. */
export interface PermissionUnion {
    /** The permissions, any of which allows it. */
    readonly permissions: readonly PermissionReference[];
    /** What allows any of them apart from a role, without what another branch contains. */
    readonly branches: readonly AccessExpression[];
}

/** How the permissions of a schema lead to each other, by arrows between their types. */
export class Graph {
    /** The schema whose rules the arrows follow. */
    readonly #schema: AccessSchema;
    /** The unions flattened so far, by permission. */
    readonly #unions = new Map<string, PermissionUnion>();
    /** The types listed so far, by permission. */
    readonly #types = new Map<string, readonly RuleType[]>();
    /** The bounding types listed so far, by permission. */
    readonly #bounds = new Map<string, readonly RuleType[]>();

    /** Follow the rules of a schema. */
    constructor(schema: AccessSchema) {
        this.#schema = schema;
    }

    /** List the arrows of a branch along a row's columns, one per type and permission. */
    arrows(mapping: TableMapping, branch: AccessExpression): readonly Arrow[] {
        // follow a field to each type its relation leads to
        if (branch.kind === "through" && !branch.transitive) {
            const isDeclared = Object.hasOwn(mapping.policy.definition.relations, branch.relation);
            const field = isDeclared ? mapping.relations[branch.relation] : undefined;
            const types =
                field === undefined
                    ? []
                    : this.#schema.targets(mapping.policy, branch.relation, branch.permission);

            return types.flatMap((type): Arrow[] => {
                const target = this.#schema.mapping(type);
                if (target === undefined || field === undefined) {
                    return [];
                }

                return [
                    {
                        target,
                        permission: branch.permission,
                        id: field.column,
                        key: field.key ?? target.id,
                        ...(field.scope === undefined ? {} : { scope: field.scope }),
                        ...(field.subject === undefined ? {} : { type: field.subject }),
                    },
                ];
            });
        }
        // follow a reference to every type, by its permission to grant
        else if (branch.kind === "granters") {
            return this.#referenced(mapping, branch.reference, ({ definition }) => [
                { name: definition.grantedBy },
            ]);
        }
        // follow a reference to every other type, by its permission to see the row's relation
        else if (branch.kind === "readers") {
            const { relation: column } = branch;

            return this.#referenced(mapping, branch.reference, (policy) => {
                if (mapping.policy.same(policy)) {
                    return [];
                }
                const { definition, visibility } = policy;
                const readers = [...new Set([visibility, definition.grantedBy])];

                // return the readers of all relations
                if (column === undefined) {
                    return readers.map((name) => ({ name }));
                }
                const relations = Object.entries(definition.relations);
                const concealed = relations.flatMap(([name, declared]) =>
                    declared.concealed === true ? [name] : [],
                );
                const open = { column, names: concealed, isListed: false };

                // show each relation to whoever grants it, and all but the concealed ones to the
                //  readers that the type names
                return [
                    ...readers.map((name) => ({
                        name,
                        relation: open,
                    })),
                    ...relations.map(([name, declared]) => ({
                        name: declared.grantedBy ?? undefined,
                        relation: { column, names: [name], isListed: true },
                    })),
                ];
            });
        }

        return [];
    }

    /** List the arrows from a type to what its objects are in, where that can be private. */
    containers(mapping: TableMapping): readonly Arrow[] {
        return this.#schema.containerRelations(mapping).flatMap((name) => {
            // take each type of the relation stored here but the scopes, any type of an open one
            const field = TableMapping.field(mapping, name);
            const relation = this.#schema.relation(mapping.policy, name);
            const targets =
                relation.open === true
                    ? [...this.#schema.tableMappings.values()]
                    : relation.subjects.flatMap((subject) => this.#schema.mapping(subject) ?? []);

            return targets
                .filter((target) => target.policy.definition.scope !== true)
                .map((target) => ({
                    target,
                    permission: name,
                    id: field.column,
                    key: target.id,
                    ...(field.scope === undefined ? {} : { scope: field.scope }),
                    ...(field.subject === undefined ? {} : { type: field.subject }),
                }));
        });
    }

    /** List the arrows of a relation without a column, along its relationships, one per type. */
    links(mapping: TableMapping, relation: string, permission: string): readonly Arrow[] {
        return this.#schema
            .relation(mapping.policy, relation)
            .subjects.flatMap((subject): Arrow[] => {
                const target =
                    subject.relation === undefined ? this.#schema.mapping(subject) : undefined;

                return target === undefined
                    ? []
                    : [{ target, permission, id: mapping.id, key: target.id, link: relation }];
            });
    }

    /** List the types that the rule of a permission reads, its own first. */
    types(permission: PermissionReference): readonly RuleType[] {
        return this.#listed(permission, this.#types, (rule) => Graph.leaves(rule));
    }

    /** List the types that the rule of a permission needs to find every row it may allow. */
    bounds(permission: PermissionReference): readonly RuleType[] {
        return this.#listed(permission, this.#bounds, (rule) => Graph.bounds(rule));
    }

    /** List the types that some leaves of a permission's rule read, its own first. */
    #listed(
        permission: PermissionReference,
        cache: Map<string, readonly RuleType[]>,
        leavesOf: (rule: AccessExpression) => readonly AccessExpression[],
    ): readonly RuleType[] {
        // reuse the types listed before
        const start = PermissionReference.key(permission);
        const known = cache.get(start);
        if (known !== undefined) {
            return known;
        }

        // take each permission once
        const types = new Map<
            TableMapping,
            {
                arrows: Map<string, Arrow>;
                permissions: PermissionReference[];
                leaves: AccessExpression[];
            }
        >();
        const seen = new Set<string>();
        const pending = [permission];
        const isStored = ({ target }: Arrow) => this.#schema.hasTable(target);
        const add = (mapping: TableMapping) => {
            const type = types.get(mapping) ?? {
                arrows: new Map<string, Arrow>(),
                permissions: [],
                leaves: [],
            };
            if (!types.has(mapping)) {
                types.set(mapping, type);
                for (const arrow of this.owners(mapping).filter(isStored)) {
                    type.arrows.set(Graph.arrowKey(arrow), arrow);
                    add(arrow.target);
                }
            }

            return type;
        };
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const mapping = this.#schema.mapping(next);
            const key = PermissionReference.key(next);
            if (mapping === undefined || seen.has(key)) {
                continue;
            }
            seen.add(key);

            // take its leaves and arrows
            const type = add(mapping);
            type.permissions.push(next);
            for (const leaf of leavesOf(this.#schema.expression(next))) {
                if (leaf.kind === "permission") {
                    pending.push({ ...next, name: leaf.name });
                } else if (leaf.kind === "relation" || leaf.kind === "resource") {
                    type.leaves.push(leaf);
                }
                for (const arrow of this.leading(mapping, leaf).filter(isStored)) {
                    type.arrows.set(Graph.arrowKey(arrow), arrow);
                    pending.push(arrow.target.policy.permission(arrow.permission));
                }
            }
        }
        const listed = [...types].map(([mapping, type]) => ({ mapping, ...type }));
        cache.set(start, listed);

        return listed;
    }

    /** Key the columns that an arrow follows. */
    static arrowKey({ target, id, key, scope, type, link }: Arrow): string {
        const only = type === undefined ? ObjectTypeReference.key(target.policy.typeReference) : "";

        return JSON.stringify([only, id, key === target.id ? "" : key, scope, link]);
    }

    /** Report whether an expression excludes something at any depth. */
    static isExcluding(expression: AccessExpression): boolean {
        return (
            expression.kind === "exclusion" ||
            ((expression.kind === "union" || expression.kind === "intersection") &&
                expression.expressions.some((each) => Graph.isExcluding(each)))
        );
    }

    /** List the operands of an expression at any depth. */
    static leaves(expression: AccessExpression): readonly AccessExpression[] {
        // take the operands of a set
        if (expression.kind === "union" || expression.kind === "intersection") {
            return expression.expressions.flatMap((each) => Graph.leaves(each));
        }
        // take both sides of an exclusion
        else if (expression.kind === "exclusion") {
            const { include, exclude } = expression;

            return [include, exclude].flatMap((each) => Graph.leaves(each));
        } else {
            return [expression];
        }
    }

    /** List the leaves that allow whatever an expression allows, or more. */
    static bounds(expression: AccessExpression): readonly AccessExpression[] {
        // take every branch of a union
        if (expression.kind === "union") {
            return expression.expressions.flatMap((each) => Graph.bounds(each));
        }
        // take the branch of an intersection with relations of the object alone, else all
        else if (expression.kind === "intersection") {
            const branches = expression.expressions.map((each) => Graph.bounds(each));
            const own = branches.find((leaves) => leaves.every(({ kind }) => kind === "relation"));

            return own ?? branches.flat();
        }
        // take what an exclusion includes
        else if (expression.kind === "exclusion") {
            return Graph.bounds(expression.include);
        } else {
            return [expression];
        }
    }

    /** List the arrows of a reference to each type stored here by some of its permissions. */
    #referenced(
        mapping: TableMapping,
        reference: string,
        permitted: (policy: Policy) => readonly {
            readonly name: string | undefined;
            readonly relation?: Arrow["relation"];
        }[],
    ): Arrow[] {
        const { id, ...type } = TableMapping.reference(mapping, reference);

        return [...this.#schema.tableMappings.values()].flatMap((target) =>
            permitted(target.policy).flatMap(({ name, relation }) =>
                name === undefined
                    ? []
                    : [
                          {
                              target,
                              permission: name,
                              id,
                              key: target.id,
                              type,
                              ...(relation === undefined ? {} : { relation }),
                          },
                      ],
            ),
        );
    }

    /** Flatten a permission's unions, through the named permissions of its type. */
    union(permission: PermissionReference): PermissionUnion {
        // reuse the union flattened before
        const key = PermissionReference.key(permission);
        const known = this.#unions.get(key);
        if (known !== undefined) {
            return known;
        }

        // take each branch of each permission once
        const permissions = this.#united(permission);
        const branches = new Map(
            permissions
                .flatMap((each) => Graph.branches(this.#schema.expression(each)))
                .filter(({ kind }) => kind !== "permission")
                .map((branch) => [JSON.stringify(branch), branch] as const),
        );

        // leave out a branch that another one contains, the later of two that contain each other
        const policy = this.#schema.policy(permission);
        const all = [...branches.values()];
        const kept = all.filter(
            (branch, index) =>
                !all.some(
                    (other, at) =>
                        at !== index &&
                        this.#isContaining(policy, other, branch) &&
                        (at < index || !this.#isContaining(policy, branch, other)),
                ),
        );
        const flat = { permissions, branches: kept };
        this.#unions.set(key, flat);

        return flat;
    }

    /** Leave out the permissions that allow whatever another one of the list allows. */
    narrowest(permissions: readonly PermissionReference[]): readonly PermissionReference[] {
        // read whether a permission's unions take another one
        const isTaking = (wide: PermissionReference, narrow: PermissionReference) =>
            this.union(wide).permissions.some(
                (each) => PermissionReference.key(each) === PermissionReference.key(narrow),
            );

        // keep the first of two that take each other
        return permissions.filter(
            (wide, index) =>
                !permissions.some(
                    (narrow, at) =>
                        at !== index &&
                        isTaking(wide, narrow) &&
                        (at < index || !isTaking(narrow, wide)),
                ),
        );
    }

    /** List a permission and those of the same object that its unions take. */
    #united(permission: PermissionReference): readonly PermissionReference[] {
        const names = new Set([permission.name]);
        for (const name of names) {
            for (const branch of Graph.branches(this.#schema.expression({ ...permission, name }))) {
                if (branch.kind === "permission") {
                    names.add(branch.name);
                }
            }
        }

        return [...names].map((name) => ({ ...permission, name }));
    }

    /** Report whether a branch follows the relation of another, for a permission that takes its. */
    #isContaining(policy: Policy, branch: AccessExpression, other: AccessExpression): boolean {
        // compare branches along the same relation alone
        if (
            branch.kind !== "through" ||
            other.kind !== "through" ||
            branch.relation !== other.relation ||
            branch.transitive !== other.transitive
        ) {
            return false;
        }

        // require the permission on every type that the relation leads to
        return this.#schema.targets(policy, branch.relation, other.permission).every((target) => {
            const wider = { ...target, name: branch.permission };

            return (
                this.#schema.declares(wider) &&
                this.#united(wider).some(({ name }) => name === other.permission)
            );
        });
    }

    /** Flatten an expression's nested unions into their branches. */
    static branches(expression: AccessExpression): readonly AccessExpression[] {
        return expression.kind === "union"
            ? expression.expressions.flatMap((branch) => Graph.branches(branch))
            : [expression];
    }

    /** List the arrows of a rule's leaf, by its column or its relationships, none to a scope. */
    leading(mapping: TableMapping, leaf: AccessExpression): readonly Arrow[] {
        // take the arrows along the row's columns
        if (leaf.kind !== "through" || mapping.relations[leaf.relation] !== undefined) {
            return this.arrows(
                mapping,
                leaf.kind === "through" ? { ...leaf, transitive: false } : leaf,
            );
        }

        // take those along relationships
        const { relations } = mapping.policy.definition;
        const isLinked =
            relations[leaf.relation]?.isScope !== true && Object.hasOwn(relations, leaf.relation);

        return isLinked ? this.links(mapping, leaf.relation, leaf.permission) : [];
    }

    /** List the unions that a permission's rule asks for on the same object, its own first. */
    unions(permission: PermissionReference): readonly PermissionUnion[] {
        // flatten each, adding the permissions that an intersection or exclusion names
        const unions = new Map<string, PermissionUnion>();
        const names = new Set([permission.name]);
        for (const name of names) {
            const union = this.union({ ...permission, name });
            unions.set(name, union);
            for (const leaf of union.branches.flatMap((branch) => Graph.leaves(branch))) {
                if (leaf.kind === "permission") {
                    names.add(leaf.name);
                }
            }
        }

        return [...unions.values()];
    }

    /** List a permission and those its rule takes from the same object, at any depth. */
    same(permission: PermissionReference): readonly PermissionReference[] {
        const names = new Set([permission.name]);
        for (const name of names) {
            for (const leaf of Graph.leaves(this.#schema.expression({ ...permission, name }))) {
                if (leaf.kind === "permission") {
                    names.add(leaf.name);
                }
            }
        }

        return [...names].map((name) => ({ ...permission, name }));
    }

    /** List the arrows of a grant's source to the related object of each type. */
    sources({ permission, relation }: Source, mapping: TableMapping): readonly Arrow[] {
        return relation === undefined
            ? []
            : this.arrows(mapping, { kind: "through", relation, permission, transitive: false });
    }

    /**
     * List the permissions of the same name on the types inside a type.
     *
     * Leaves out those that follow from it, and refuses a parent or owner of several types.
     */
    nested(permission: PermissionReference): readonly PermissionReference[] {
        // walk down from the type, each type once
        const { name } = permission;
        const mappings = [...this.#schema.tableMappings.values()];
        const seen = new Set([this.#schema.policy(permission)]);
        const found: PermissionReference[] = [];
        for (const container of seen) {
            for (const mapping of mappings.filter(({ policy }) => !seen.has(policy))) {
                // find the relations that place its objects in the container
                const relations = [mapping.parent, mapping.owner].filter(
                    (relation) =>
                        relation !== undefined &&
                        container.same(
                            this.#schema.find(this.#schema.onlySubject(mapping.policy, relation)),
                        ),
                );
                if (relations.length > 0) {
                    seen.add(mapping.policy);

                    // leave out a permission that follows from the container's
                    const own = { ...mapping.policy.typeReference, name };
                    const isFollowing =
                        this.#schema.declares(own) &&
                        this.union(own).branches.some((branch) =>
                            this.#isFollowing(mapping, branch, relations, name),
                        );
                    if (!isFollowing) {
                        found.push(own);
                    }
                }
            }
        }

        return found;
    }

    /** Report whether a rule gives a container's permission on every row that is not private. */
    #isFollowing(
        mapping: TableMapping,
        expression: AccessExpression,
        relations: readonly (string | undefined)[],
        name: string,
    ): boolean {
        // follow a relation to the container's permission
        if (expression.kind === "through") {
            return expression.permission === name && relations.includes(expression.relation);
        }
        // follow it in one expression of a union
        else if (expression.kind === "union") {
            return expression.expressions.some((each) =>
                this.#isFollowing(mapping, each, relations, name),
            );
        }
        // follow it behind conditions that match every row that is not private
        else if (expression.kind === "intersection") {
            const others = expression.expressions.filter(
                (each) => !this.#isFollowing(mapping, each, relations, name),
            );

            return (
                others.length < expression.expressions.length &&
                others.every(
                    (each) =>
                        each.kind === "resource" &&
                        this.#schema.matchesOpen(mapping, each.condition),
                )
            );
        }

        return false;
    }

    /** List the arrows from a type's objects to their parent and owner, but a scope. */
    owners(mapping: TableMapping): readonly Arrow[] {
        return [...new Set([mapping.parent, mapping.owner])].flatMap((relation) => {
            // leave out a scope and a type stored elsewhere
            if (relation === undefined) {
                return [];
            }
            const target = this.#schema.mapping(this.#schema.onlySubject(mapping.policy, relation));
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
}
