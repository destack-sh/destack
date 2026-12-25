import { AccessError } from "../error/index.ts";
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

/** A permission with those of the same object that its unions take. */
export interface PermissionUnion {
    /** The permissions, any of which allows it. */
    readonly permissions: readonly PermissionReference[];
    /** What allows any of them apart from a role, without what another branch contains. */
    readonly branches: readonly AccessExpression[];
}

/** The permissions that lead to each other, by key. */
export type PermissionCycle = ReadonlyMap<
    string,
    { readonly permission: PermissionReference; readonly mapping: TableMapping }
>;

/** How the permissions of a schema lead to each other, by arrows between their types. */
export class Graph {
    /** The schema whose rules the arrows follow. */
    readonly #schema: AccessSchema;
    /** Whether each permission is decided step by step, by key. */
    readonly #stepped = new Map<string, boolean>();
    /** The permissions known to lead back to themselves through unions alone, by key. */
    readonly #followable = new Set<string>();
    /** The unions flattened so far, by permission. */
    readonly #unions = new Map<string, PermissionUnion>();
    /** The cycles found so far, by permission. */
    readonly #cycles = new Map<string, PermissionCycle>();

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

    /** List a type and every type its objects may be in, at any depth. */
    enclosing(mapping: TableMapping): readonly TableMapping[] {
        const found = new Set([mapping]);
        for (const each of found) {
            for (const { target, type } of this.containers(each)) {
                if (type === undefined) {
                    found.add(target);
                }
            }
        }

        return [...found];
    }

    /**
     * Report whether a permission is decided step by step, on rows in hand alone.
     *
     * It is where it leads to an object of any type, whose type only a row says.
     */
    isStepped(permission: PermissionReference): boolean {
        // reuse the answer found before
        const start = PermissionReference.key(permission);
        const known = this.#stepped.get(start);
        if (known !== undefined) {
            return known;
        }

        // walk every permission it leads to, and what their objects are in
        const seen = new Set<string>();
        const pending = [permission];
        let isStepped = false;
        for (let next = pending.pop(); next !== undefined && !isStepped; next = pending.pop()) {
            const key = PermissionReference.key(next);
            const mapping = this.#schema.mapping(next);
            if (seen.has(key) || mapping === undefined) {
                continue;
            }
            seen.add(key);
            const leaves = Graph.leaves(this.#schema.expression(next));
            const arrows = leaves.flatMap((leaf) => this.arrows(mapping, leaf));
            isStepped =
                arrows.some(({ type }) => type !== undefined) || this.isSteppedOpen(mapping);
            pending.push(
                ...arrows.map(({ target, permission: name }) => target.policy.permission(name)),
                ...leaves.flatMap((leaf) =>
                    leaf.kind === "permission" ? [mapping.policy.permission(leaf.name)] : [],
                ),
            );
        }
        this.#stepped.set(start, isStepped);

        return isStepped;
    }

    /** Report whether an object of any type decides if a type's objects are in a private one. */
    isSteppedOpen(mapping: TableMapping): boolean {
        return this.enclosing(mapping).some((each) =>
            this.containers(each).some(({ type }) => type !== undefined),
        );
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

    /** Report whether a type is another, or its objects may be in that type's at any depth. */
    isInside(mapping: TableMapping, other: TableMapping): boolean {
        return this.enclosing(mapping).includes(other);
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

    /** List the permissions that lead to a permission and back, none when it is on no cycle. */
    cycle(permission: PermissionReference): PermissionCycle {
        // reuse the cycle found before
        const start = PermissionReference.key(permission);
        const known = this.#cycles.get(start);
        if (known !== undefined) {
            return known;
        }

        // walk every permission this one leads to, noting what leads to each
        const nodes = new Map<string, { permission: PermissionReference; mapping: TableMapping }>();
        const origins = new Map<string, Set<string>>();
        const pending = [permission];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const key = PermissionReference.key(next);
            const mapping = this.#schema.mapping(next);
            if (nodes.has(key) || mapping === undefined) {
                continue;
            }
            nodes.set(key, { permission: next, mapping });
            for (const target of this.#leads(next, mapping)) {
                const to = PermissionReference.key(target);
                origins.set(to, (origins.get(to) ?? new Set()).add(key));
                pending.push(target);
            }
        }

        // keep those that lead back
        const back = new Set<string>(origins.get(start));
        for (const key of back) {
            for (const origin of origins.get(key) ?? []) {
                back.add(origin);
            }
        }
        const cycle = new Map([...nodes].filter(([key]) => back.has(key)));
        this.#cycles.set(start, cycle);

        return cycle;
    }

    /** Refuse a permission that leads back to itself through a rule that is no union. */
    requireFollowable(permission: PermissionReference): void {
        // pass one checked before
        const start = PermissionReference.key(permission);
        if (this.#followable.has(start)) {
            return;
        }

        // walk every permission it leads to, noting the steps that no union takes
        const leads = new Map<string, ReadonlySet<string>>();
        const single: { readonly from: PermissionReference; readonly to: string }[] = [];
        const pending = [permission];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const key = PermissionReference.key(next);
            const mapping = this.#schema.mapping(next);
            if (leads.has(key) || mapping === undefined) {
                continue;
            }
            const from = next;
            const united = new Set(
                this.#leads(next, mapping).map((each) => PermissionReference.key(each)),
            );
            const all = Graph.leaves(this.#schema.expression(next)).flatMap((leaf) =>
                this.#leadsBy(leaf, from, mapping),
            );
            leads.set(key, new Set(all.map((each) => PermissionReference.key(each))));
            single.push(
                ...all
                    .map((target) => PermissionReference.key(target))
                    .filter((to) => !united.has(to))
                    .map((to) => ({ from, to })),
            );
            pending.push(...all);
        }

        // refuse a step that no union takes and that leads back
        for (const { from, to } of single) {
            const reached = new Set([to]);
            for (const each of reached) {
                for (const target of leads.get(each) ?? []) {
                    reached.add(target);
                }
            }
            if (reached.has(PermissionReference.key(from))) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `permission '${from.type}.${from.name}' is invalid: it leads back to itself through a rule that is no union`,
                );
            }
        }
        this.#followable.add(start);
    }

    /** List the permissions that a leaf of a permission's rule leads to in one statement. */
    #leadsBy(
        leaf: AccessExpression,
        permission: PermissionReference,
        mapping: TableMapping,
    ): readonly PermissionReference[] {
        if (leaf.kind === "permission") {
            return [{ ...permission, name: leaf.name }];
        }

        return this.leading(mapping, leaf)
            .filter(({ type }) => type === undefined)
            .map((arrow) => arrow.target.policy.permission(arrow.permission));
    }

    /** List the permissions that a permission's union branches lead to. */
    #leads(permission: PermissionReference, mapping: TableMapping): PermissionReference[] {
        return Graph.branches(this.#schema.expression(permission)).flatMap((branch) =>
            branch.kind === "permission"
                ? [{ ...permission, name: branch.name }]
                : this.arrows(mapping, branch)
                      .filter(({ type }) => type === undefined)
                      .map((arrow) => arrow.target.policy.permission(arrow.permission)),
        );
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
