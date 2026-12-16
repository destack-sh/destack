import { AccessContext } from "../context/context.ts";
import { type ObjectReference, type ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { type Match, Predicate, type Row, TABLE, type SelectRecord } from "@destack/db";
import { ReadSet, type Snapshot } from "@destack/db/database";
import { found, schema } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { CONTAINED, type AccessExpression } from "../declare/expression.ts";
import { PermissionReference } from "../declare/permission.ts";
import { accepts, type RelationDescription } from "../declare/subject.ts";
import { Relationship } from "../relationship/relationship.ts";
import type { RoleBinding, accessRelationship } from "../relationship/table.ts";
import type { Access } from "./access.ts";
import type { Authorizer } from "./authorizer.ts";
import { TupleCondition } from "./condition.ts";
import { TableMapping } from "./mapping.ts";

/** The most identifiers per bulk read: well within the parameter budget, and a page of rows. */
const PREFETCH_CHUNK = 500;

/** A relation tuple of a row: the subject it allows, its conditions, and the relation or role. */
export interface Tuple {
    /** The subject: a principal, a wildcard of a type, or a subject set by its relation. */
    readonly subject: Subject;
    /** The relationship's conditions, absent for a subject in a row field. */
    readonly condition?: TupleCondition;
    /** The bound role, its binding, and its required permission, null if it must grant all. */
    readonly role?: {
        readonly id: string;
        readonly binding: string;
        readonly permission: PermissionReference | null;
    };
    /** The conditions of the arrows to the tuple, which must pass. */
    readonly arrows: readonly TupleCondition[];
    /** The object the relationship, field or role binding sits on. */
    readonly object: ObjectReference;
    /** How the permission leads to the tuple: permissions, arrows, then the relation or role. */
    readonly path: readonly string[];
}

/** The tuples of an expression on a row, combined like the expression's branches. */
export type Tree =
    | {
          /** Allow a caller any of the tuples allows: a relation, a field or a role binding. */
          readonly kind: "any";
          /** The tuples. */
          readonly tuples: readonly Tuple[];
      }
    | {
          /** Allow a caller some branch allows: a union, or the objects a relation leads to. */
          readonly kind: "some";
          /** The branches. */
          readonly trees: readonly Tree[];
      }
    | {
          /** Allow a caller every branch allows: an intersection. */
          readonly kind: "all";
          /** The branches. */
          readonly trees: readonly Tree[];
      }
    | {
          /** Allow a caller one branch allows and the other does not: an exclusion. */
          readonly kind: "except";
          /** The allowing branch. */
          readonly include: Tree;
          /** The refusing branch. */
          readonly exclude: Tree;
      }
    | {
          /** Allow every caller whose request meets a condition over the row's attributes. */
          readonly kind: "resource";
          /** The condition over the row's columns. */
          readonly match: Match;
          /** The row the condition reads. */
          readonly row: Row;
      }
    | {
          /** Allow every caller whose request attributes meet a condition. */
          readonly kind: "context";
          /** The condition over the request's attributes. */
          readonly match: Match;
      };

/** The arrows followed and the path taken while collecting tuples. */
interface Trail {
    /** The conditions of the arrows followed. */
    readonly arrows: readonly TupleCondition[];
    /** The steps taken. */
    readonly path: readonly string[];
}

/** Collect the tuple trees of a permission on rows of one mapped type, once for all callers. */
export class Reader {
    /** The authorizer whose policies define the tuples. */
    readonly #authorizer: Authorizer;
    /** The database as the tuples are read from it: live, or at a position. */
    readonly #snapshot: Snapshot;
    /** The scope chain the tuples are read for, nearest first. */
    readonly #scopes: readonly ObjectReference[];
    /** The stored chain of each scope read so far. */
    readonly #chains: Map<string, Promise<readonly ObjectReference[] | undefined>>;
    /** The read holding each object's relationships, by object key. */
    readonly #read: Map<
        string,
        Promise<ReadonlyMap<string, SelectRecord<typeof accessRelationship>[]>>
    >;
    /** The walk holding each node's proper ancestors, by tree, scope and node. */
    readonly #ancestry: Map<string, Promise<ReadonlyMap<string, string[]>>>;
    /** The rows read so far, absent where none exists, by type, scope and identifier. */
    readonly #loaded: Map<string, Promise<Row | undefined>>;
    /** The target trees resolved through single direct references within this reader. */
    readonly #throughTrees: Map<string, Promise<Tree>>;

    /** Read tuples from a snapshot of a database for rows within a scope chain. */
    constructor(authorizer: Authorizer, snapshot: Snapshot, scopes: readonly ObjectReference[]) {
        // start with empty state
        this.#chains = new Map<string, Promise<readonly ObjectReference[] | undefined>>();
        this.#read = new Map<
            string,
            Promise<ReadonlyMap<string, SelectRecord<typeof accessRelationship>[]>>
        >();
        this.#ancestry = new Map<string, Promise<ReadonlyMap<string, string[]>>>();
        this.#loaded = new Map<string, Promise<Row | undefined>>();
        this.#throughTrees = new Map<string, Promise<Tree>>();

        // take the authorizer, the snapshot and the scope chain
        this.#authorizer = authorizer;
        this.#snapshot = snapshot;
        this.#scopes = scopes;
        this.record(scopes);
    }

    /** Record a known scope chain and the chains of the scopes enclosing it, nearest first. */
    record(scopes: readonly ObjectReference[]): void {
        for (const [index, object] of scopes.entries()) {
            this.#chains.set(object.id, Promise.resolve(scopes.slice(index)));
        }
    }

    /** Note an object a call creates, its row and the relationships its creation writes. */
    creating(
        object: ObjectReference,
        row: Row,
        relationships: readonly SelectRecord<typeof accessRelationship>[],
    ): void {
        // know the new row and its first relationships, reading neither
        const mapping = this.#authorizer.schema.requireMapping(object);
        this.#loaded.set(
            Reader.#rowKey(mapping, object.scope, mapping.id, object.id),
            Promise.resolve(row),
        );
        const key = Reader.#objectKey(object);
        this.#read.set(key, Promise.resolve(new Map([[key, [...relationships]]])));
    }

    /** Read one object as a row of its type, absent where none exists. */
    async row(mapping: TableMapping, target: ObjectReference): Promise<Row | undefined> {
        const [row] = await this.#rows(mapping, target.scope, [target.id]);

        return row;
    }

    /** Collect the tree of a row's owners: owner role bindings on or above it, and scope owners. */
    async ownership(row: Row, mapping: TableMapping): Promise<Tree> {
        await this.#prefetch(mapping, [row]);

        return Tree.any(await this.#bound(null, mapping, row, { arrows: [], path: ["ownership"] }));
    }

    /** Collect the tuple tree of a permission on one row, of the permission's type by default. */
    async tree(
        permission: PermissionReference,
        row: Row,
        mapping = this.#authorizer.schema.requireMapping(permission),
    ): Promise<Tree> {
        const [tree] = await this.trees(permission, [row], mapping);
        if (tree === undefined) {
            throw new TypeError(`permission '${permission.name}' has no tuple tree for the row`);
        }

        return tree;
    }

    /** Collect the tuple tree of a permission on each row. */
    async trees(
        permission: PermissionReference,
        rows: readonly Row[],
        mapping = this.#authorizer.schema.requireMapping(permission),
    ): Promise<Tree[]> {
        // read the rows' relationships and ancestry in bulk
        await this.#prefetch(mapping, rows, permission);

        // collect each row's tree, through the permission's expression on rows of the row's type
        const isSameType = mapping.policy === this.#authorizer.schema.policy(permission);
        const trail = { arrows: [], path: [] };

        return Promise.all(
            rows.map(async (row) =>
                isSameType
                    ? this.#permission(permission, mapping, row, trail)
                    : this.#held(permission, mapping, row, trail),
            ),
        );
    }

    /** Collect the owners of the scopes a row lives in, each holding the permission inside. */
    async #owners(
        permission: PermissionReference | null,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tuple[]> {
        // read the scopes of the row's chain, passing each one's owner as itself
        const chain = await this.#rowChain(mapping, TableMapping.scope(mapping, row));

        return chain.flatMap((object) => {
            const subject = this.#authorizer.schema.owner(object, permission);

            return subject === undefined
                ? []
                : [
                      {
                          subject,
                          object,
                          arrows: trail.arrows,
                          path: [...trail.path, `scope ${object.type} ${object.id}`],
                      },
                  ];
        });
    }

    /** Collect the tree of another type's permission on a row: its bindings and chain sets. */
    async #held(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tree> {
        const bound = Tree.any(await this.#bound(permission, mapping, row, trail));
        const sets = await Promise.all(
            this.#authorizer.schema
                .chainSets(permission)
                .map((set) => this.#subjectSet(set, mapping, row, trail)),
        );

        return Tree.some([bound, ...sets]);
    }

    /** Read the relationships of rows, ancestors, scope chains and referenced objects in bulk. */
    async #prefetch(
        mapping: TableMapping,
        rows: readonly Row[],
        permission?: PermissionReference,
    ): Promise<void> {
        // read the ancestry of each scope's rows in every tree of their type
        const definition = mapping.policy.definition;
        const typed = (id: string, within: string): ObjectReference => ({
            packageId: definition.packageId,
            type: definition.name,
            scope: within,
            id,
        });
        const related: ObjectReference[] = [];
        for (const [scope, within] of Map.groupBy(rows, (row) =>
            TableMapping.scope(mapping, row),
        )) {
            const ids = within.map((row) => TableMapping.text(row, mapping.id));
            const ancestors = new Set<string>();
            for (const relation of TableMapping.selfRelations(mapping)) {
                // walk up the rows of unread ancestry, noting the walk before it ends for callers at once
                const key = (id: string) => Reader.#ancestryKey(relation, scope, id);
                const unread = ids.filter((id) => !this.#ancestry.has(key(id)));
                const walked = (async () => {
                    const byDescendant = new Map<string, string[]>(unread.map((id) => [id, []]));
                    for (const chunk of Reader.#chunks(unread)) {
                        for (const entry of await this.#walkUp(mapping, relation, scope, chunk)) {
                            found(byDescendant, entry.descendant).push(entry.ancestor);
                        }
                    }

                    return byDescendant;
                })();
                for (const id of unread) {
                    this.#ancestry.set(key(id), walked);
                }

                // take each row's ancestors, read now or before
                const known = await Promise.all(
                    ids.map(async (id) => found(await found(this.#ancestry, key(id)), id)),
                );
                for (const id of known.flat()) {
                    ancestors.add(id);
                }
            }
            related.push(
                ...[...new Set([...ids, ...ancestors])].map((id) => typed(id, scope)),
                ...(await this.#rowChain(mapping, scope)),
            );
        }

        // read in one query the relationships of the rows, their ancestors, and their scope chains
        const objects = [
            ...new Map(related.map((object) => [Reader.#objectKey(object), object])).values(),
        ].filter((object) => !this.#read.has(Reader.#objectKey(object)));
        const read = (async () => {
            const byObject = new Map<string, SelectRecord<typeof accessRelationship>[]>(
                objects.map((object) => [Reader.#objectKey(object), []]),
            );
            for (const chunk of Reader.#chunks(objects)) {
                for (const entry of await Relationship.readByObject(this.#snapshot, chunk)) {
                    found(byObject, Reader.#objectKey(entry.object)).push(entry);
                }
            }

            return byObject;
        })();

        // note the read before it ends, so callers at once share it
        for (const object of objects) {
            this.#read.set(Reader.#objectKey(object), read);
        }
        await read;

        // collect the through arrows reachable from the evaluated permission on this policy
        const traversed =
            permission !== undefined &&
            mapping.policy === this.#authorizer.schema.policy(permission)
                ? Reader.#traversed(mapping.policy.definition.permissions, permission.name)
                : new Map<string, Set<string>>();

        // read the unread objects the rows reference, and their grants, in bulk for each type and scope
        const referenced = new Map<TableMapping, Map<string, Set<string>>>();
        const referencedPermissions = new Map<TableMapping, Set<string>>();
        const addReferenced = (
            target: TableMapping | undefined,
            scope: string,
            id: string,
            targetPermissions?: ReadonlySet<string>,
        ) => {
            if (
                target !== undefined &&
                target.policy !== mapping.policy &&
                !this.#loaded.has(Reader.#rowKey(target, scope, target.id, id))
            ) {
                const scopes = referenced.get(target) ?? new Map<string, Set<string>>();
                scopes.set(scope, (scopes.get(scope) ?? new Set<string>()).add(id));
                referenced.set(target, scopes);
                if (targetPermissions !== undefined) {
                    const names = referencedPermissions.get(target) ?? new Set<string>();
                    for (const name of targetPermissions) {
                        names.add(name);
                    }
                    referencedPermissions.set(target, names);
                }
            }
        };
        for (const columns of Object.values(mapping.references ?? {})) {
            for (const row of rows) {
                // take another mapped type's object, unread so far
                const type = {
                    packageId: TableMapping.packageId(row, columns.packageId),
                    type: TableMapping.text(row, columns.type),
                };
                addReferenced(
                    this.#authorizer.schema.mapping(type),
                    TableMapping.text(row, columns.scope),
                    TableMapping.text(row, columns.id),
                );
            }
        }
        for (const [relationName, field] of Object.entries(mapping.relations)) {
            const targetPermissions = traversed.get(relationName);
            if (
                field.key !== undefined ||
                targetPermissions === undefined ||
                mapping.policy.definition.relations[relationName]?.isScope === true
            ) {
                continue;
            }
            const subjectField = field.subject;
            const fixedSubject =
                subjectField === undefined
                    ? this.#authorizer.schema.relation(mapping.policy, relationName).subjects[0]
                    : undefined;
            for (const row of rows) {
                const value = row[field.column];
                if (value === null || value === undefined) {
                    continue;
                }
                const subject =
                    subjectField === undefined
                        ? fixedSubject
                        : {
                              packageId: TableMapping.packageId(row, subjectField.packageId),
                              type: TableMapping.text(row, subjectField.type),
                          };
                if (subject === undefined) {
                    continue;
                }
                const target = this.#authorizer.schema.mapping(subject);
                const scope =
                    target?.scope === undefined
                        ? Scope.universe.id
                        : (field.scope ?? TableMapping.scope(mapping, row));
                addReferenced(
                    target,
                    scope,
                    TableMapping.text(row, field.column),
                    targetPermissions,
                );
            }
        }
        for (const [target, scopes] of referenced) {
            const targetNames = referencedPermissions.get(target);
            const targetPermission =
                targetNames !== undefined && targetNames.size === 1
                    ? {
                          packageId: target.policy.definition.packageId,
                          type: target.policy.definition.name,
                          name: [...targetNames][0] ?? "",
                      }
                    : undefined;
            for (const [scope, ids] of scopes) {
                await this.#prefetch(
                    target,
                    await this.#rows(target, scope, [...ids]),
                    targetPermission,
                );
            }
        }
    }

    /** Collect the through arrows reachable from one permission on a policy, by relation name. */
    static #traversed(
        permissions: Readonly<Record<string, AccessExpression>>,
        name: string,
    ): Map<string, Set<string>> {
        // walk the permission's expression tree, following local permission references once each
        const relations = new Map<string, Set<string>>();
        const seen = new Set<string>([name]);
        const start = permissions[name];
        const pending: AccessExpression[] = start === undefined ? [] : [start];
        for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
            if (expression.kind === "through") {
                const names = relations.get(expression.relation) ?? new Set<string>();
                names.add(expression.permission);
                relations.set(expression.relation, names);
            } else if (expression.kind === "permission" && !seen.has(expression.name)) {
                seen.add(expression.name);
                const referenced = permissions[expression.name];
                if (referenced !== undefined) {
                    pending.push(referenced);
                }
            } else if (expression.kind === "union" || expression.kind === "intersection") {
                pending.push(...expression.expressions);
            } else if (expression.kind === "exclusion") {
                pending.push(expression.include, expression.exclude);
            }
        }

        return relations;
    }

    /** Collect a permission's tree: its expression's, or its bound roles. */
    async #permission(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tree> {
        const expression = this.#authorizer.schema.expression(permission);
        const step = {
            ...trail,
            path: [...trail.path, `${permission.type} ${permission.name}`],
        };

        return Tree.some([
            await this.#expression(expression, mapping, row, step),
            Tree.any(await this.#bound(permission, mapping, row, step)),
        ]);
    }

    /** Collect the tree of one expression, combining its branches like the expression. */
    async #expression(
        expression: AccessExpression,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tree> {
        switch (expression.kind) {
            case "none":
                return Tree.some([]);
            case "resource": {
                // grant nothing by attributes when the database has only the object's scope row
                const predicate = mapping.policy.resolve(expression);
                if (!TableMapping.decides(mapping, predicate)) {
                    return Tree.some([]);
                }

                // read the attributes from their columns
                const columns = Predicate.rename(predicate, (name) =>
                    TableMapping.attribute(mapping, name),
                );

                return { kind: "resource", match: Predicate.compile(columns, mapping.table), row };
            }
            case "context":
                return {
                    kind: "context",
                    match: Predicate.compile(mapping.policy.resolve(expression)),
                };
            case "union":
            case "intersection": {
                const branches = await Promise.all(
                    expression.expressions.map((child) =>
                        this.#expression(child, mapping, row, trail),
                    ),
                );

                return expression.kind === "union"
                    ? Tree.some(branches)
                    : { kind: "all", trees: branches };
            }
            case "exclusion":
                return {
                    kind: "except",
                    include: await this.#expression(expression.include, mapping, row, trail),
                    exclude: await this.#expression(expression.exclude, mapping, row, trail),
                };
            case "permission":
                return this.#permission(
                    mapping.policy.permission(expression.name),
                    mapping,
                    row,
                    trail,
                );
            case "relation":
                return Tree.any(await this.#relation(expression.name, mapping, row, trail));
            case "through":
                return this.#through(expression, mapping, row, trail);
            case "granters":
                return this.#granters(expression.reference, mapping, row, trail);
            case "readers":
                return this.#readers(expression, mapping, row, trail);
            case "contained":
                return await this.#contained(expression, mapping, row, trail);
            case "subjectSet":
                return await this.#subjectSet(expression, mapping, row, trail);
            case "self":
                return Reader.#self(mapping, row, trail);
        }
    }

    /** Grant a row to the members of one object's subject set in the row's scope. */
    async #subjectSet(
        expression: Extract<AccessExpression, { kind: "subjectSet" }>,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tree> {
        // read the row's object and the scopes the set counts in: its own, or its chain's and the universe
        const definition = mapping.policy.definition;
        const scope = TableMapping.scope(mapping, row);
        const object = {
            packageId: definition.packageId,
            type: definition.name,
            scope,
            id: TableMapping.text(row, mapping.id),
        };
        const chain =
            expression.scope === "row"
                ? [scope]
                : [scope, ...(await this.#rowChain(mapping, scope)).map((link) => link.id)];

        // grant to the set in each scope once
        const subjects = [...new Set(chain)].map((at) => ({
            ...expression.object,
            scope: at,
            id: expression.id,
            relation: expression.relation,
        }));

        return Tree.any(
            subjects.map((subject) => ({
                subject,
                arrows: trail.arrows,
                object,
                path: [
                    ...trail.path,
                    `set ${subject.relation} of ${subject.type} ${subject.id} in ${subject.scope}`,
                ],
            })),
        );
    }

    /** Grant a row to the principal it represents, a global one by its universe reference. */
    static #self(mapping: TableMapping, row: Row, trail: Trail): Tree {
        // read the row's object, and the principal reference it represents
        const definition = mapping.policy.definition;
        const object = {
            packageId: definition.packageId,
            type: definition.name,
            scope: TableMapping.scope(mapping, row),
            id: TableMapping.text(row, mapping.id),
        };
        const subject =
            definition.isGlobal === true ? { ...object, scope: Scope.universe.id } : object;

        return Tree.any([{ subject, arrows: trail.arrows, object, path: trail.path }]);
    }

    /** Grant a row to principals inside its scope, or inside the row as a scope, of some types. */
    async #contained(
        expression: Extract<AccessExpression, { kind: "contained" }>,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tree> {
        // find the scope containing the principals: the row itself for a scope, else the scope it lives in
        const definition = mapping.policy.definition;
        const scope = TableMapping.scope(mapping, row);
        const [nearest] = await this.#rowChain(mapping, scope);
        const object =
            definition.scope === true
                ? {
                      packageId: definition.packageId,
                      type: definition.name,
                      scope,
                      id: TableMapping.text(row, mapping.id),
                  }
                : nearest?.id === scope
                  ? nearest
                  : undefined;
        if (object === undefined) {
            return Tree.some([]);
        }

        // grant the scope's containment set, a global scope's also by its universe reference
        const marked = { ...trail, path: [...trail.path, CONTAINED] };
        const contained = Reader.#containment(object, expression.principals, marked);
        const global =
            definition.scope === true && definition.isGlobal === true
                ? [
                      Reader.#containment(
                          { ...object, scope: Scope.universe.id },
                          expression.principals,
                          marked,
                      ),
                  ]
                : [];

        return global.length === 0 ? contained : Tree.some([contained, ...global]);
    }

    /** Grant an object's containment set, only to principals of the named types when given. */
    static #containment(
        object: ObjectReference,
        principals: readonly ObjectTypeReference[] | undefined,
        trail: Trail,
    ): Tree {
        const grant = (subject: Subject): Tuple => ({
            subject,
            arrows: trail.arrows,
            object,
            path: trail.path,
        });
        const inside = Tree.any([grant({ ...object, relation: CONTAINED })]);

        return principals === undefined
            ? inside
            : {
                  kind: "all",
                  trees: [
                      inside,
                      Tree.any(principals.map((type) => grant({ ...type, scope: "*", id: "*" }))),
                  ],
              };
    }

    /** Collect the tuple tree of a row's referenced object, when local. */
    async #granters(
        reference: string,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tree> {
        // read the referenced object where its type grants and lives in this database
        const columns = TableMapping.reference(mapping, reference);
        const referenced = {
            packageId: TableMapping.packageId(row, columns.packageId),
            type: TableMapping.text(row, columns.type),
        };
        const target = this.#authorizer.schema.mapping(referenced);
        const grantedBy = target?.policy.definition.grantedBy;
        if (target === undefined || grantedBy === undefined) {
            return Tree.some([]);
        }
        const [related] = await this.#rows(target, TableMapping.text(row, columns.scope), [
            TableMapping.text(row, columns.id),
        ]);

        return related === undefined
            ? Tree.some([])
            : this.#permission(target.policy.permission(grantedBy), target, related, {
                  ...trail,
                  path: [
                      ...trail.path,
                      `grants on ${referenced.type} ${TableMapping.text(row, columns.id)}`,
                  ],
              });
    }

    /** Collect the tree of who sees the relationships of a row's referenced object. */
    async #readers(
        expression: Extract<AccessExpression, { kind: "readers" }>,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tree> {
        // read the referenced object when its type is local and differs from the row's type
        const columns = TableMapping.reference(mapping, expression.reference);
        const referenced = {
            packageId: TableMapping.packageId(row, columns.packageId),
            type: TableMapping.text(row, columns.type),
        };
        const mapped = this.#authorizer.schema.mapping(referenced);
        const target = mapped?.policy === mapping.policy ? undefined : mapped;
        const [related] =
            target === undefined
                ? []
                : await this.#rows(target, TableMapping.text(row, columns.scope), [
                      TableMapping.text(row, columns.id),
                  ]);
        if (target === undefined || related === undefined) {
            return Tree.some([]);
        }

        // see a concealed relation through its grant permission, any other through the relationship read or grant permission
        const relation = row[expression.relation];
        const definition = target.policy.definition;
        const declared =
            typeof relation === "string" && Object.hasOwn(definition.relations, relation)
                ? definition.relations[relation]
                : undefined;
        const concealed = declared?.concealed === true ? declared : undefined;
        const names =
            concealed === undefined
                ? [target.policy.visibility, definition.grantedBy]
                : [concealed.grantedBy];
        const step = {
            ...trail,
            path: [
                ...trail.path,
                `shares of ${referenced.type} ${TableMapping.text(row, columns.id)}`,
            ],
        };

        return Tree.some(
            await Promise.all(
                names
                    .filter((name): name is string => name !== undefined)
                    .map((name) =>
                        this.#permission(target.policy.permission(name), target, related, step),
                    ),
            ),
        );
    }

    /** Collect the subject in a field, or the subjects of the relation's relationships. */
    async #relation(name: string, mapping: TableMapping, row: Row, trail: Trail): Promise<Tuple[]> {
        // grant to the subject in a field
        const relation = this.#authorizer.schema.relation(mapping.policy, name);
        const field = mapping.relations[name];
        if (field) {
            const value = row[field.column];
            if (value === null || value === undefined) {
                return [];
            }
            const subject = Reader.fieldSubject(this.#authorizer.schema, name, mapping, field, row);

            return [
                {
                    subject,
                    object: Reader.object(mapping, row),
                    path: [...trail.path, `field ${field.column} holding relation ${name}`],
                    arrows: trail.arrows,
                },
            ];
        }

        // grant to the accepted subjects of the relation's relationships, and to the members of its set
        const relationships = await this.#rowRelationships(mapping, row);
        const object = Reader.object(mapping, row);
        const members = {
            subject: { ...object, relation: name },
            object,
            path: [...trail.path, `set ${name}`],
            arrows: trail.arrows,
        };

        return [
            ...relationships
                .filter((entry) => entry.relation === name && accepts(relation, entry.subject))
                .map((entry) => ({
                    subject: entry.subject,
                    condition: new TupleCondition(entry),
                    object,
                    path: [...trail.path, `relation ${name}`],
                    arrows: trail.arrows,
                })),
            members,
        ];
    }

    /** Read a field's subject: an identifier of the one type, or typed columns. */
    static fieldSubject(
        accessSchema: Authorizer["schema"],
        name: string,
        mapping: TableMapping,
        field: TableMapping["relations"][string],
        row: Row,
    ): Subject {
        const columns = field.subject;

        // type the identifier by the one type the relation accepts
        if (columns === undefined) {
            const type = accessSchema.onlySubject(mapping.policy, name);

            return {
                packageId: type.packageId,
                type: type.type,
                scope: field.scope ?? TableMapping.scope(mapping, row),
                id: TableMapping.text(row, field.column),
                ...(type.relation === undefined ? {} : { relation: type.relation }),
            };
        }
        // type the identifier by the row's columns
        else {
            const relation = columns.relation;
            const isSet =
                relation !== undefined && row[relation] !== null && row[relation] !== undefined;

            return {
                packageId: TableMapping.packageId(row, columns.packageId),
                type: TableMapping.text(row, columns.type),
                scope: TableMapping.text(row, columns.scope),
                id: TableMapping.text(row, field.column),
                ...(isSet ? { relation: TableMapping.text(row, relation) } : {}),
            };
        }
    }

    /** Collect the trees of a related object's permission by field, ancestors or relationships. */
    async #through(
        expression: Extract<AccessExpression, { kind: "through" }>,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tree> {
        // decide a permission of the enclosing scope by the relationships on the scope chain's objects
        const scope = TableMapping.scope(mapping, row);
        if (mapping.policy.definition.relations[expression.relation]?.isScope === true) {
            return this.#enclosing(expression, mapping, scope, trail);
        }

        // follow relationships to plain objects, each in its own scope
        const field = mapping.relations[expression.relation];
        if (!field) {
            return this.#throughRelationships(expression, mapping, row, scope, trail);
        }

        // follow the parent a field refers to
        return this.#throughField(expression, mapping, field, row, scope, trail);
    }

    /** Follow a row's relationships to plain objects in their scopes, adding arrow conditions. */
    async #throughRelationships(
        expression: Extract<AccessExpression, { kind: "through" }>,
        mapping: TableMapping,
        row: Row,
        scope: string,
        trail: Trail,
    ): Promise<Tree> {
        // select the relationships to plain objects
        const relation = this.#authorizer.schema.relation(mapping.policy, expression.relation);
        const relationships = (await this.#rowRelationships(mapping, row)).filter(
            (entry) =>
                entry.relation === expression.relation && entry.subject.relation === undefined,
        );

        // collect the trees of each related object in turn
        const trees: Tree[] = [];
        for (const entry of relationships) {
            trees.push(
                ...(await this.#throughRelationship(expression, relation, entry, scope, trail)),
            );
        }

        return Tree.some(trees);
    }

    /** Collect the trees of one relationship's object, none for a type the relation refuses. */
    async #throughRelationship(
        expression: Extract<AccessExpression, { kind: "through" }>,
        relation: RelationDescription,
        entry: SelectRecord<typeof accessRelationship>,
        scope: string,
        trail: Trail,
    ): Promise<Tree[]> {
        // find the accepted subject type of the relationship
        const subject = relation.subjects.find(
            (type) =>
                type.packageId === entry.subject.packageId && type.type === entry.subject.type,
        );
        if (subject === undefined) {
            return [];
        }

        // decide the permission on the related object under the arrow's conditions
        const target = this.#authorizer.schema.mapping(subject);
        if (target === undefined) {
            return [];
        }

        // collect its trees, none for a type not stored here
        const trees: Tree[] = [];
        const rows = await this.#rows(target, entry.subject.scope, [entry.subject.id]);
        for (const related of await this.#reached(scope, target, rows)) {
            trees.push(
                await this.#permission(
                    target.policy.permission(expression.permission),
                    target,
                    related,
                    {
                        arrows: [...trail.arrows, new TupleCondition(entry)],
                        path: [
                            ...trail.path,
                            `through relation ${expression.relation} to ${target.policy.definition.name} ${entry.subject.id}`,
                        ],
                    },
                ),
            );
        }

        return trees;
    }

    /** Follow a field's parent or its ancestors, in the row's scope or the field's scope. */
    async #throughField(
        expression: Extract<AccessExpression, { kind: "through" }>,
        mapping: TableMapping,
        field: TableMapping["relations"][string],
        row: Row,
        scope: string,
        trail: Trail,
    ): Promise<Tree> {
        // find the related type: the relation's one type, or the type in the row's columns
        const targets = this.#authorizer.schema.targets(
            mapping.policy,
            expression.relation,
            expression.permission,
        );
        const typed = field.subject;
        const subject =
            typed === undefined
                ? targets[0]
                : targets.find(
                      (type) =>
                          type.packageId === row[typed.packageId] && type.type === row[typed.type],
                  );
        if (subject === undefined) {
            return Tree.some([]);
        }

        // read the parent or the ancestors the field refers to, none unless stored here
        const target = this.#authorizer.schema.mapping(subject);
        if (target === undefined) {
            return Tree.some([]);
        }
        const isUnset = row[field.column] === null || row[field.column] === undefined;
        const direct = isUnset ? [] : [TableMapping.text(row, field.column)];
        const ids = expression.transitive
            ? await this.#ancestors(mapping, expression.relation, row)
            : direct;

        // decide the permission on each related object, a global type's at the universe it lives in
        const within = target.scope === undefined ? Scope.universe.id : (field.scope ?? scope);
        const column = expression.transitive ? target.id : (field.key ?? target.id);
        const targetPermission = target.policy.permission(expression.permission);

        // deduplicate single direct target lookups within this reader, using the cache when complete
        const { database } = this.#snapshot;
        const { commits } = database.state;
        const singleId = ids.length === 1 && !expression.transitive ? ids[0] : undefined;
        const rowKey =
            singleId === undefined ? undefined : Reader.#rowKey(target, within, column, singleId);
        if (singleId !== undefined && rowKey !== undefined && trail.arrows.length === 0) {
            const scopeKeys = this.#scopes.map((scopeObject) => Reader.#objectKey(scopeObject));
            const key = `${PermissionReference.key(targetPermission)}\0${within}\0${column}\0${singleId}\0${expression.relation}\0${scopeKeys.join("\0")}\0${trail.path.join("\0")}`;
            const pending = this.#throughTrees.get(key);
            if (pending !== undefined) {
                return pending;
            }
            const resolve = (async (): Promise<Tree> => {
                // reuse or populate the cross-reader cache when the row was not prefetched
                if (!this.#loaded.has(rowKey) && commits.isComplete) {
                    const cache = this.#authorizer.cache(database);
                    const answer = await cache.getTree(key, this.#snapshot);
                    if ("tree" in answer) {
                        return answer.tree;
                    }

                    // collect the target's tree recording its tables and reads, then cache it when current
                    const tables = new Set<string>();
                    const reads = new ReadSet();
                    const generation = commits.generation;
                    const recorded = this.#snapshot.tracking(tables).recording(reads);
                    const reader = new Reader(this.#authorizer, recorded, this.#scopes);
                    const rows = await reader.#rows(target, within, [singleId], column);
                    const collected = await Promise.all(
                        rows.map((related) =>
                            reader.#permission(targetPermission, target, related, {
                                ...trail,
                                path: [
                                    ...trail.path,
                                    `through ${expression.relation} to ${target.policy.definition.name} ${schema.string().parse(related[target.id])}`,
                                ],
                            }),
                        ),
                    );
                    const tree = Tree.some(collected);
                    this.#snapshot.reads?.add(reads);
                    const read = [
                        ...new Set([
                            ...tables,
                            ...reads.tables.map((table) => table[TABLE].sqlName),
                        ]),
                    ];
                    const isPositioned = this.#snapshot.position !== undefined;
                    const isCacheable =
                        (isPositioned || generation === commits.generation) &&
                        read.every((table) => commits.isVersioned(table)) &&
                        (isPositioned || (await this.#snapshot.touched(reads)) === undefined);
                    if (isCacheable) {
                        await cache.putTree(key, tree, read, reads, this.#snapshot);
                    }

                    return tree;
                }

                // evaluate the prefetched or uncached target once for every row sharing it
                const rows = await this.#rows(target, within, [singleId], column);
                const trees: Tree[] = [];
                for (const related of rows) {
                    trees.push(
                        await this.#permission(targetPermission, target, related, {
                            ...trail,
                            path: [
                                ...trail.path,
                                `through ${expression.relation} to ${target.policy.definition.name} ${schema.string().parse(related[target.id])}`,
                            ],
                        }),
                    );
                }

                return Tree.some(trees);
            })();
            this.#throughTrees.set(key, resolve);

            return resolve;
        }

        // read and evaluate each related object through this reader
        const rows = await this.#rows(target, within, ids, column);
        const trees: Tree[] = [];
        for (const related of rows) {
            trees.push(
                await this.#permission(targetPermission, target, related, {
                    ...trail,
                    path: [
                        ...trail.path,
                        `through ${expression.relation} to ${target.policy.definition.name} ${schema.string().parse(related[target.id])}`,
                    ],
                }),
            );
        }

        return Tree.some(trees);
    }

    /** Collect the chain objects' relationships and containment sets granting the permission. */
    async #enclosing(
        expression: Extract<AccessExpression, { kind: "through" }>,
        mapping: TableMapping,
        scope: string,
        trail: Trail,
    ): Promise<Tree> {
        // find the objects of the chain deciding the enclosing scope's permission
        const chain = await this.#rowChain(mapping, scope);
        const steps = this.#authorizer.schema.chainSteps(mapping.policy, expression, chain);

        // grant to the containment sets of the chain scopes allowing their principals
        const contained = steps.flatMap(({ object, contained: allowed }) =>
            allowed === undefined
                ? []
                : [
                      Reader.#containment(object, allowed.principals, {
                          ...trail,
                          path: [
                              ...trail.path,
                              `${CONTAINED} in ${object.type} ${object.id} enclosing it`,
                          ],
                      }),
                  ],
        );

        // grant to the subjects of the relationships
        const tuples = await Promise.all(
            steps
                .filter(({ relations }) => relations.length > 0)
                .map(async ({ object, relations }) =>
                    (await this.#relationships(object)).flatMap((entry) =>
                        entry.relation !== null && relations.includes(entry.relation)
                            ? [
                                  {
                                      subject: entry.subject,
                                      condition: new TupleCondition(entry),
                                      object,
                                      path: [
                                          ...trail.path,
                                          `relation ${entry.relation} on ${object.type} ${object.id} enclosing it`,
                                      ],
                                      arrows: trail.arrows,
                                  },
                              ]
                            : [],
                    ),
                ),
        );

        return Tree.some([Tree.any(tuples.flat()), ...contained]);
    }

    /** Collect the role bindings and scope owners granting a permission on the row or its chain. */
    async #bound(
        permission: PermissionReference | null,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
    ): Promise<Tuple[]> {
        // collect the covering bindings, leaving those inside the row, which cover what the row contains
        const id = Reader.object(mapping, row).id;
        const bindings = [
            ...(await this.#covering(mapping, row)),
            ...(await this.#scopeBindings(
                await this.#rowChain(mapping, TableMapping.scope(mapping, row)),
            )),
        ].filter((entry) => !Relationship.isInside(entry) || entry.object.id !== id);

        // pass each binding's role, which the caller's access decides
        const bound = bindings.map((entry) => ({
            subject: entry.subject,
            condition: new TupleCondition(entry),
            role: { id: entry.roleId, binding: entry.id, permission },
            object: entry.object,
            path: [
                ...trail.path,
                `role ${entry.roleId} bound on ${entry.object.type} ${entry.object.id}`,
            ],
            arrows: trail.arrows,
        }));

        // pass the owners of the scopes the row lives in beside the bindings
        return [...bound, ...(await this.#owners(permission, mapping, row, trail))];
    }

    /** Read the bindings on a row, its ancestors and its owner. */
    async #covering(mapping: TableMapping, row: Row): Promise<RoleBinding[]> {
        // read the owner's bindings for a row with a stored chain
        const scope = TableMapping.scope(mapping, row);
        const isChained = mapping.owner !== undefined && (await this.#stored(scope)) !== undefined;
        const owner = isChained ? mapping.owner : undefined;
        const [placed, bound] = await Promise.all([
            this.#placed(mapping, row),
            owner === undefined ? [] : this.#ownerBindings(mapping, owner, row),
        ]);

        return [...placed, ...bound];
    }

    /** Read the role bindings covering a row relation's owner, and on its enclosing scopes. */
    async #ownerBindings(
        mapping: TableMapping,
        relation: string,
        row: Row,
    ): Promise<RoleBinding[]> {
        // find the owner the relation's field refers to, none for an unset field
        const subject = this.#authorizer.schema.onlySubject(mapping.policy, relation);
        const field = TableMapping.field(mapping, relation);
        const value = row[field.column];
        if (value === null || value === undefined) {
            return [];
        }
        const referred = schema.string().parse(value);

        // read a scope owner's bindings along its stored chain, if any
        if (this.#authorizer.schema.policy(subject).definition.scope === true) {
            const chain = await this.#stored(referred);

            return chain === undefined ? [] : await this.#scopeBindings(chain);
        }

        // read any other owner's coverage, none unless stored here, and the bindings of its scope's chain
        const target = this.#authorizer.schema.mapping(subject);
        if (target === undefined) {
            return [];
        }
        const owners = await this.#rows(
            target,
            field.scope ?? TableMapping.scope(mapping, row),
            [referred],
            field.key ?? target.id,
        );
        const bindings = await Promise.all(
            owners.map(async (owner) => [
                ...(await this.#covering(target, owner)),
                ...(await this.#scopeBindings(
                    await this.#rowChain(target, TableMapping.scope(target, owner)),
                )),
            ]),
        );

        return bindings.flat();
    }

    /** Read the role bindings on the row, its tree ancestors, or its owner parent's chain. */
    async #placed(mapping: TableMapping, row: Row): Promise<RoleBinding[]> {
        // read the bindings on the row
        const definition = mapping.policy.definition;
        const direct = (await this.#rowRelationships(mapping, row)).filter((relationship) =>
            Relationship.isBinding(relationship),
        );
        const parent = mapping.parent;

        // read the bindings on tree ancestors
        if (parent !== undefined && TableMapping.selfRelations(mapping).includes(parent)) {
            const ancestors = await this.#ancestors(mapping, parent, row);
            const scope = TableMapping.scope(mapping, row);
            const above = await Promise.all(
                ancestors.map((ancestor) =>
                    this.#relationships({
                        scope,
                        packageId: definition.packageId,
                        type: definition.name,
                        id: ancestor,
                    }),
                ),
            );

            return [
                ...direct,
                ...above.flat().filter((relationship) => Relationship.isBinding(relationship)),
            ];
        }
        // read the bindings covering the owner parent, none unless stored here
        else if (parent !== undefined) {
            const subject = this.#authorizer.schema.onlySubject(mapping.policy, parent);
            const target = this.#authorizer.schema.mapping(subject);
            const parentId = row[TableMapping.field(mapping, parent).column];
            if (target === undefined || parentId === null || parentId === undefined) {
                return direct;
            }
            const parents = await this.#rows(target, TableMapping.scope(mapping, row), [
                schema.string().parse(parentId),
            ]);
            const covered = await Promise.all(
                parents.map((owner) => this.#covering(target, owner)),
            );

            return [...direct, ...covered.flat()];
        }
        // read the bindings on the row only
        else {
            return direct;
        }
    }

    /** Read the role bindings on a scope chain. */
    async #scopeBindings(chain: readonly ObjectReference[]): Promise<RoleBinding[]> {
        const bindings = await Promise.all(chain.map((object) => this.#relationships(object)));

        return bindings.flat().filter((relationship) => Relationship.isBinding(relationship));
    }

    /** Keep the related rows a scope reaches: global, in the scope, or propagated above it. */
    async #reached(scope: string, target: TableMapping, rows: readonly Row[]): Promise<Row[]> {
        // reach a global row always, else a row of the scope or a propagated one above it
        const chain = await this.#chain(scope);

        return rows.filter((row) => {
            const other = TableMapping.scope(target, row);
            const isAbove = chain.some((object) => object.id === other);

            return (
                target.scope === undefined ||
                other === scope ||
                (isAbove && TableMapping.isPropagated(target, row))
            );
        });
    }

    /** Read a scope's chain, nearest first, refusing a scope stored elsewhere. */
    async #chain(scope: string): Promise<readonly ObjectReference[]> {
        const chain = await this.#stored(scope);
        if (chain === undefined) {
            throw AccessError.of("SCOPE_NOT_FOUND", `scope '${scope}' not found`);
        }

        return chain;
    }

    /** Read a row's chain, stored or published. */
    async #rowChain(mapping: TableMapping, scope: string): Promise<readonly ObjectReference[]> {
        // take the stored chain
        const chain = await this.#stored(scope);
        const target = mapping.policy.definition.publishes;
        if (chain !== undefined) {
            return chain;
        }
        // take the universe for a type publishing there
        else if (target === "universe") {
            return [Scope.universe];
        }

        // take the reader's chain from the published scope
        const published = this.#scopes.findIndex(
            (object) =>
                typeof target === "object" &&
                object.packageId === target.packageId &&
                object.type === target.type,
        );
        if (published === -1) {
            throw AccessError.of("SCOPE_NOT_FOUND", `scope '${scope}' not found`);
        }

        return this.#scopes.slice(published);
    }

    /** Read a scope's stored chain once. */
    #stored(scope: string): Promise<readonly ObjectReference[] | undefined> {
        // reuse a chain known or read before
        const known = this.#chains.get(scope);
        if (known !== undefined) {
            return known;
        }

        // read the chain's objects from the scope rows
        const read = Scope.chains(this.#snapshot, [scope]).then((chains) =>
            chains.get(scope)?.map((link) => link.object),
        );
        this.#chains.set(scope, read);

        return read;
    }

    /** Read the relationships on a mapped row's object. */
    #rowRelationships(
        mapping: TableMapping,
        row: Row,
    ): Promise<SelectRecord<typeof accessRelationship>[]> {
        return this.#relationships(Reader.object(mapping, row));
    }

    /** Read every relationship on one object once. */
    #relationships(object: ObjectReference): Promise<SelectRecord<typeof accessRelationship>[]> {
        // reuse the relationships read before
        const key = Reader.#objectKey(object);
        const known = this.#read.get(key);
        if (known) {
            return known.then((byObject) => found(byObject, key));
        }

        // read them all and leave their conditions to each caller
        const read = Relationship.readByObject(this.#snapshot, [object]).then(
            (entries) => new Map([[key, entries]]),
        );
        this.#read.set(key, read);

        return read.then((byObject) => found(byObject, key));
    }

    /** Read rows of a mapped type in a scope by a column's values, in the values' order. */
    async #rows(
        mapping: TableMapping,
        scope: string,
        values: readonly string[],
        column = mapping.id,
    ): Promise<Row[]> {
        // read nothing for no values
        if (values.length === 0) {
            return [];
        }

        // read the unread rows in one query, and note the missing ones, by table, type and column
        const key = (value: string) => Reader.#rowKey(mapping, scope, column, value);
        const missing = values.filter((value) => !this.#loaded.has(key(value)));
        if (missing.length > 0) {
            const read = TableMapping.read(this.#snapshot, mapping, scope, missing, column).then(
                (rows) => new Map(rows.map((row) => [TableMapping.text(row, column), row])),
            );
            for (const value of missing) {
                this.#loaded.set(
                    key(value),
                    read.then((byValue) => byValue.get(value)),
                );
            }
        }

        // preserve the order of the values, nearest ancestors first
        const rows = await Promise.all(values.map((value) => found(this.#loaded, key(value))));

        return rows.flatMap((row) => (row === undefined ? [] : [row]));
    }

    /** Key an object reference in memory by its scope, package, type and identifier. */
    static #objectKey(object: ObjectReference): string {
        return `${object.scope}\0${object.packageId}\0${object.type}\0${object.id}`;
    }

    /** Key a row of a mapped type by its table, type, scope, and a column's value. */
    static #rowKey(mapping: TableMapping, scope: string, column: string, value: string): string {
        const { packageId, name } = mapping.policy.definition;

        return `${mapping.table[TABLE].sqlName}\0${packageId}\0${name}\0${scope}\0${column}\0${value}`;
    }

    /** Walk some rows' self relation up within a scope, each ancestor once, the nearest first. */
    async #walkUp(
        mapping: TableMapping,
        relation: string,
        scope: string,
        ids: readonly string[],
    ): Promise<{ readonly descendant: string; readonly ancestor: string }[]> {
        // step every walk to the parent its row names, ending at a root or a cycle
        const { column } = TableMapping.field(mapping, relation);
        const entries: { descendant: string; ancestor: string }[] = [];
        const seen = new Map(ids.map((id) => [id, new Set([id])]));
        let frontier = ids.map((id) => ({ descendant: id, at: id }));
        while (frontier.length > 0) {
            // read the frontier's rows and take the parents not seen on their walk
            const rows = await this.#rows(
                mapping,
                scope,
                frontier.map(({ at }) => at),
            );
            const parents = new Map(
                rows.map((row) => [TableMapping.text(row, mapping.id), row[column]]),
            );
            frontier = frontier.flatMap(({ descendant, at }) => {
                // step to an unseen parent, else end the walk
                const above = parents.get(at);
                const visited = found(seen, descendant);
                if (typeof above !== "string" || visited.has(above)) {
                    return [];
                }
                visited.add(above);

                return [{ descendant, at: above }];
            });
            entries.push(...frontier.map(({ descendant, at }) => ({ descendant, ancestor: at })));
        }

        return entries;
    }

    /** Read the identifiers of a row's proper ancestors through a tree. */
    async #ancestors(mapping: TableMapping, relation: string, row: Row): Promise<string[]> {
        // reuse the ancestry read before
        const id = TableMapping.text(row, mapping.id);
        const key = Reader.#ancestryKey(relation, TableMapping.scope(mapping, row), id);
        const known = this.#ancestry.get(key);
        if (known) {
            return found(await known, id);
        }

        // read the node's proper ancestors
        const read = (async () => {
            const walked = await this.#walkUp(mapping, relation, TableMapping.scope(mapping, row), [
                id,
            ]);

            return new Map([[id, walked.map((entry) => entry.ancestor)]]);
        })();
        this.#ancestry.set(key, read);

        return found(await read, id);
    }

    /** Reference a mapped row's object. */
    static object(mapping: TableMapping, row: Row): ObjectReference {
        const definition = mapping.policy.definition;

        return {
            packageId: definition.packageId,
            type: definition.name,
            scope: TableMapping.scope(mapping, row),
            id: TableMapping.text(row, mapping.id),
        };
    }

    /** Key a node's ancestry within one tree and scope. */
    static #ancestryKey(relation: string, scope: string, id: string): string {
        return JSON.stringify([relation, scope, id]);
    }

    /** Split values into chunks within the parameter budget. */
    static #chunks<Value>(values: readonly Value[]): Value[][] {
        const result: Value[][] = [];
        for (let start = 0; start < values.length; start += PREFETCH_CHUNK) {
            result.push(values.slice(start, start + PREFETCH_CHUNK));
        }

        return result;
    }
}

/** Read and decide tuple trees. */
export const Tree = {
    /** List every grant in a tree, for indexing and expiry. */
    flatten(tree: Tree): Tuple[] {
        switch (tree.kind) {
            case "any":
                return [...tree.tuples];
            case "some":
            case "all":
                return tree.trees.flatMap((branch) => Tree.flatten(branch));
            case "except":
                return [...Tree.flatten(tree.include), ...Tree.flatten(tree.exclude)];
            case "resource":
            case "context":
                return [];
        }
    },

    /** Decide whether a tree allows a caller's authority, as the compiled SQL predicate does. */
    permits(tree: Tree, access: Access): boolean {
        switch (tree.kind) {
            case "any":
                return tree.tuples.some(
                    (grant) => access.authority.failure(grant, access) === undefined,
                );
            case "some":
                return tree.trees.some((branch) => Tree.permits(branch, access));
            case "all":
                return tree.trees.every((branch) => Tree.permits(branch, access));
            case "except":
                return Tree.permits(tree.include, access) && !Tree.permits(tree.exclude, access);
            case "resource":
            case "context": {
                // read the row's attributes, or the request's
                const row = tree.kind === "resource" ? tree.row : undefined;
                const request = (name: string) => AccessContext.attribute(access.context, name);

                return (
                    tree.match({
                        field: (name) => (row === undefined ? request(name) : row[name]),
                        placeholder: request,
                        exists: (via) => {
                            throw AccessError.of(
                                "DECLARATION_BROKEN",
                                `policy conditions cannot follow relations: '${via}'`,
                            );
                        },
                        search: () => {
                            throw AccessError.of(
                                "DECLARATION_BROKEN",
                                "policy conditions cannot search",
                            );
                        },
                    }) === true
                );
            }
        }
    },

    /** Combine trees into one that allows when any of them allows. */
    some(trees: readonly Tree[]): Tree {
        return { kind: "some", trees };
    },

    /** Allow through any of some tuples. */
    any(tuples: readonly Tuple[]): Tree {
        return { kind: "any", tuples };
    },
};
