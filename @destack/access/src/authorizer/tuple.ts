import { AccessContext } from "../context/context.ts";
import { type ObjectReference, type ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { type Match, Predicate, type Row, TABLE, type RecordImage } from "@destack/db";
import { type Snapshot } from "@destack/db/database";
import { found, present, schema } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { CONTAINED, type AccessExpression } from "../declare/expression.ts";
import { PermissionReference } from "../declare/permission.ts";
import { accepts, type RelationDescription } from "../declare/subject.ts";
import { Relationship } from "../relationship/relationship.ts";
import type { RoleBinding, accessRelationship } from "../relationship/table.ts";
import type { Access } from "./access.ts";
import type { Authorizer } from "./authorizer.ts";
import type { ExplanationNode, ExplanationStep } from "./decision.ts";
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
    readonly path: readonly ExplanationStep[];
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
          /** Allow every caller who belongs to the scope the row lives in. */
          readonly kind: "place";
          /** The scope's relations that let a caller read it, beside its roles. */
          readonly related: Tree;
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
    readonly path: readonly ExplanationStep[];
}

/** Collect the tuple trees of a permission on rows of one mapped type, once for all callers. */
export class Reader {
    /** The authorizer whose policies define the tuples. */
    readonly #authorizer: Authorizer;
    /** The database as the tuples are read from it: live, or at a position. */
    readonly snapshot: Snapshot;
    /** The scope chain the tuples are read for, nearest first. */
    readonly #scopes: readonly ObjectReference[];
    /** The stored chain of each scope read so far. */
    readonly #chains: Map<string, Promise<readonly ObjectReference[] | undefined>>;
    /** The read holding each object's relationships, by object key. */
    readonly #read: Map<
        string,
        Promise<ReadonlyMap<string, RecordImage<typeof accessRelationship>[]>>
    >;
    /** The walk holding each node's proper ancestors, by tree, scope and node. */
    readonly #ancestry: Map<string, Promise<ReadonlyMap<string, string[]>>>;
    /** The rows read so far, absent where none exists, by type, scope and identifier. */
    readonly #loaded: Map<string, Promise<Row | undefined>>;
    /** Whether each object read so far is in a limited one, by object key. */
    readonly #enclosed = new Map<string, boolean>();
    /** The target trees resolved through single direct references within this reader. */
    readonly #throughTrees: Map<string, Promise<Tree>>;

    /** Read tuples from a snapshot of a database for rows within a scope chain. */
    constructor(authorizer: Authorizer, snapshot: Snapshot, scopes: readonly ObjectReference[]) {
        // start with empty state
        this.#chains = new Map<string, Promise<readonly ObjectReference[] | undefined>>();
        this.#read = new Map<
            string,
            Promise<ReadonlyMap<string, RecordImage<typeof accessRelationship>[]>>
        >();
        this.#ancestry = new Map<string, Promise<ReadonlyMap<string, string[]>>>();
        this.#loaded = new Map<string, Promise<Row | undefined>>();
        this.#throughTrees = new Map<string, Promise<Tree>>();

        // take the authorizer, the snapshot and the scope chain
        this.#authorizer = authorizer;
        this.snapshot = snapshot;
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
        relationships: readonly RecordImage<typeof accessRelationship>[],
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

        return Tree.any(await this.#bound(null, mapping, row, { arrows: [], path: [] }));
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
        const isSameType = mapping.policy.same(this.#authorizer.schema.policy(permission));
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
                          path: [...trail.path, { kind: "owner" as const, name: "owner", object }],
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
        // decide at once which rows are in a limited object
        await this.#enclose(mapping, rows);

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
            const byObject = new Map<string, RecordImage<typeof accessRelationship>[]>(
                objects.map((object) => [Reader.#objectKey(object), []]),
            );
            for (const chunk of Reader.#chunks(objects)) {
                for (const entry of await Relationship.readByObject(this.snapshot, chunk)) {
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
            mapping.policy.same(this.#authorizer.schema.policy(permission))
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
                !mapping.policy.same(target.policy) &&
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
        // read the permission's expression and extend the trail
        const expression = this.#authorizer.schema.expression(permission);
        const step = {
            ...trail,
            path: [
                ...trail.path,
                {
                    kind: "permission" as const,
                    name: permission.name,
                    object: Reader.object(mapping, row),
                },
            ],
        };

        // evaluate the expression and covering role bindings in parallel
        const [evaluated, bound] = await Promise.all([
            this.#expression(expression, mapping, row, step),
            this.#bound(permission, mapping, row, step),
        ]);

        return Tree.some([evaluated, Tree.any(bound)]);
    }

    /** Collect the tree of one expression, combining its branches like the expression. */
    async #expression(
        expression: AccessExpression,
        mapping: TableMapping,
        row: Row,
        trail: Trail,
        isExcluded = false,
    ): Promise<Tree> {
        switch (expression.kind) {
            case "none":
                return Tree.some([]);
            case "resource": {
                // fail closed when attributes are unavailable: deny grants, treat exclusions as matching
                const predicate = mapping.policy.resolve(expression);
                if (!TableMapping.decides(mapping, predicate)) {
                    return isExcluded ? { kind: "all", trees: [] } : Tree.some([]);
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
                        this.#expression(child, mapping, row, trail, isExcluded),
                    ),
                );

                return expression.kind === "union"
                    ? Tree.some(branches)
                    : { kind: "all", trees: branches };
            }
            case "exclusion": {
                const [include, exclude] = await Promise.all([
                    this.#expression(expression.include, mapping, row, trail, isExcluded),
                    this.#expression(expression.exclude, mapping, row, trail, !isExcluded),
                ]);

                return { kind: "except", include, exclude };
            }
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
            case "place":
                return {
                    kind: "place",
                    related: await this.#enclosing(
                        READING_SCOPE,
                        mapping,
                        TableMapping.scope(mapping, row),
                        trail,
                    ),
                };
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
                    {
                        kind: "relation" as const,
                        name: subject.relation,
                        object: {
                            packageId: subject.packageId,
                            type: subject.type,
                            scope: subject.scope,
                            id: subject.id,
                        },
                    },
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
        const marked = {
            ...trail,
            path: [...trail.path, { kind: "contained" as const, name: CONTAINED, object }],
        };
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
            : this.#permission(target.policy.permission(grantedBy), target, related, trail);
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
        const target = mapping.policy.same(mapped?.policy) ? undefined : mapped;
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

        return Tree.some(
            await Promise.all(
                names
                    .filter((name): name is string => name !== undefined)
                    .map((name) =>
                        this.#permission(target.policy.permission(name), target, related, trail),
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
                    path: [
                        ...trail.path,
                        { kind: "relation" as const, name, object: Reader.object(mapping, row) },
                    ],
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
            path: [...trail.path, { kind: "relation" as const, name, object }],
            arrows: trail.arrows,
        };

        return [
            ...relationships
                .filter((entry) => entry.relation === name && accepts(relation, entry.subject))
                .map((entry) => ({
                    subject: entry.subject,
                    condition: new TupleCondition(entry),
                    object,
                    path: [...trail.path, { kind: "relation" as const, name, object }],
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
        entry: RecordImage<typeof accessRelationship>,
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
                            {
                                kind: "through" as const,
                                name: expression.relation,
                                object: Reader.object(target, related),
                            },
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

        // deduplicate single direct target lookups within this reader
        const singleId = ids.length === 1 && !expression.transitive ? ids[0] : undefined;
        if (singleId !== undefined && trail.arrows.length === 0) {
            const scopeKeys = this.#scopes.map((scopeObject) => Reader.#objectKey(scopeObject));
            const key = `${PermissionReference.key(targetPermission)}\0${within}\0${column}\0${singleId}\0${expression.relation}\0${scopeKeys.join("\0")}\0${JSON.stringify(trail.path)}`;
            const pending = this.#throughTrees.get(key);
            if (pending !== undefined) {
                return pending;
            }
            const resolve = (async (): Promise<Tree> => {
                // evaluate the target once for every row sharing it
                const rows = await this.#rows(target, within, [singleId], column);
                const trees: Tree[] = [];
                for (const related of rows) {
                    trees.push(
                        await this.#permission(targetPermission, target, related, {
                            ...trail,
                            path: [
                                ...trail.path,
                                {
                                    kind: "through" as const,
                                    name: expression.relation,
                                    object: Reader.object(target, related),
                                },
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
                        {
                            kind: "through" as const,
                            name: expression.relation,
                            object: Reader.object(target, related),
                        },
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
                              { kind: "contained" as const, name: CONTAINED, object },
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
                                          {
                                              kind: "relation" as const,
                                              name: entry.relation,
                                              object,
                                          },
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
        // collect the covering bindings in parallel, the scopes' only where nothing above is limited
        const id = Reader.object(mapping, row).id;
        const isCut =
            this.#authorizer.schema.isLimited(mapping, row) ||
            (await this.#isEnclosed(mapping, row));
        const [covering, scoped] = await Promise.all([
            this.#covering(mapping, row),
            isCut
                ? []
                : this.#rowChain(mapping, TableMapping.scope(mapping, row)).then((chain) =>
                      this.#scopeBindings(chain),
                  ),
        ]);
        const bindings = [...covering, ...scoped].filter(
            (entry) => !Relationship.isInside(entry) || entry.object.id !== id,
        );

        // pass each binding's role, which the caller's access decides
        const bound = bindings.map((entry) => ({
            subject: entry.subject,
            condition: new TupleCondition(entry),
            role: { id: entry.roleId, binding: entry.id, permission },
            object: entry.object,
            path: [
                ...trail.path,
                { kind: "role" as const, name: entry.roleId, object: entry.object },
            ],
            arrows: trail.arrows,
        }));

        // pass the owners of the scopes the row lives in beside the bindings
        return [...bound, ...(await this.#owners(permission, mapping, row, trail))];
    }

    /** List the rows that are in no limited object, at any depth. */
    async open(mapping: TableMapping, rows: readonly Row[]): Promise<readonly Row[]> {
        await this.#enclose(mapping, rows);

        return rows.filter(
            (row) => !found(this.#enclosed, Reader.#objectKey(Reader.object(mapping, row))),
        );
    }

    /** Report whether a row is in a limited object, at any depth. */
    async #isEnclosed(mapping: TableMapping, row: Row): Promise<boolean> {
        await this.#enclose(mapping, [row]);

        return found(this.#enclosed, Reader.#objectKey(Reader.object(mapping, row)));
    }

    /** Note for each row whether it is in a limited object, reading what they are in by level. */
    async #enclose(mapping: TableMapping, rows: readonly Row[]): Promise<void> {
        // start at the rows not decided before
        const key = (row: Row) => Reader.#objectKey(Reader.object(mapping, row));
        const undecided = rows.filter((row) => !this.#enclosed.has(key(row)));

        // walk up a level at a time, noting what each object is in and which ones are limited
        const above = new Map<string, readonly string[]>();
        const limited = new Set<string>();
        let level = [{ mapping, rows: undecided }];
        while (level.length > 0) {
            // group what the level's rows are in by type and scope, each object once
            const groups = new Map<string, Map<string, ObjectReference>>();
            for (const each of level) {
                for (const row of each.rows) {
                    // stop at a limited object
                    const name = Reader.#objectKey(Reader.object(each.mapping, row));
                    const isLimited = this.#authorizer.schema.isLimited(each.mapping, row);
                    if (isLimited) {
                        limited.add(name);
                    }

                    // group what any other is in
                    const objects = isLimited ? [] : this.#containers(each.mapping, row);
                    above.set(
                        name,
                        objects.map((object) => Reader.#objectKey(object)),
                    );
                    for (const object of objects) {
                        const type = Reader.#objectKey({ ...object, id: "" });
                        const group = groups.get(type) ?? new Map<string, ObjectReference>();
                        groups.set(type, group.set(Reader.#objectKey(object), object));
                    }
                }
            }

            // read each group's objects not met before
            const next = await Promise.all(
                [...groups.values()].map(async (group) => {
                    // skip a group whose objects a lower level met
                    const unread = [...group].filter(([name]) => !above.has(name));
                    const [first] = unread;
                    if (first === undefined) {
                        return [];
                    }

                    // read them to walk on from
                    const target = this.#authorizer.schema.requireMapping(first[1]);
                    const read = await this.#rows(
                        target,
                        first[1].scope,
                        unread.map(([, { id }]) => id),
                    );

                    // note those that are gone as limited
                    const names = new Set(
                        read.map((row) => Reader.#objectKey(Reader.object(target, row))),
                    );
                    for (const [name] of unread) {
                        if (!names.has(name)) {
                            limited.add(name);
                        }
                    }

                    return [{ mapping: target, rows: read }];
                }),
            );
            level = next.flat();
        }

        // follow each row up to a limited object
        for (const row of undecided) {
            const seen = new Set([key(row)]);
            for (const name of seen) {
                for (const container of above.get(name) ?? []) {
                    seen.add(container);
                }
            }
            this.#enclosed.set(
                key(row),
                [...seen].some((name) => name !== key(row) && limited.has(name)),
            );
        }
    }

    /** List the objects a row is in that can be limited, or are in one that can. */
    #containers(mapping: TableMapping, row: Row): readonly ObjectReference[] {
        const { schema: declared } = this.#authorizer;

        return declared.containerRelations(mapping).flatMap((relation) => {
            // skip an empty relation, a scope, and an object stored elsewhere
            if (!TableMapping.isRelated(mapping, relation, row)) {
                return [];
            }
            const field = TableMapping.field(mapping, relation);
            const object = Reader.fieldSubject(declared, relation, mapping, field, row);
            const target = declared.mapping(object);

            return target === undefined || target.policy.definition.scope === true ? [] : [object];
        });
    }

    /** Read the bindings on a row, its ancestors and its owner. */
    async #covering(mapping: TableMapping, row: Row): Promise<RoleBinding[]> {
        // stop at a limited row
        if (this.#authorizer.schema.isLimited(mapping, row)) {
            return this.#direct(mapping, row);
        }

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
            owners.map(async (owner) => {
                // leave out the scopes' bindings where the owner is cut off from them
                const isCut =
                    this.#authorizer.schema.isLimited(target, owner) ||
                    (await this.#isEnclosed(target, owner));
                const chain = isCut
                    ? []
                    : await this.#rowChain(target, TableMapping.scope(target, owner));

                return [
                    ...(await this.#covering(target, owner)),
                    ...(await this.#scopeBindings(chain)),
                ];
            }),
        );

        return bindings.flat();
    }

    /** Read the role bindings on the row, its tree ancestors, or its owner parent's chain. */
    async #placed(mapping: TableMapping, row: Row): Promise<RoleBinding[]> {
        // read the bindings on the row
        const definition = mapping.policy.definition;
        const direct = await this.#direct(mapping, row);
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

    /** Read the role bindings on the row itself. */
    async #direct(mapping: TableMapping, row: Row): Promise<RoleBinding[]> {
        return (await this.#rowRelationships(mapping, row)).filter((relationship) =>
            Relationship.isBinding(relationship),
        );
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
        const read = Scope.chains(this.snapshot, [scope]).then((chains) =>
            chains.get(scope)?.map((link) => link.object),
        );
        this.#chains.set(scope, read);

        return read;
    }

    /** Read the relationships on a mapped row's object. */
    #rowRelationships(
        mapping: TableMapping,
        row: Row,
    ): Promise<RecordImage<typeof accessRelationship>[]> {
        return this.#relationships(Reader.object(mapping, row));
    }

    /** Read every relationship on one object once. */
    #relationships(object: ObjectReference): Promise<RecordImage<typeof accessRelationship>[]> {
        // reuse the relationships read before
        const key = Reader.#objectKey(object);
        const known = this.#read.get(key);
        if (known) {
            return known.then((byObject) => found(byObject, key));
        }

        // read them all and leave their conditions to each caller
        const read = Relationship.readByObject(this.snapshot, [object]).then(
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
            const read = TableMapping.read(this.snapshot, mapping, scope, missing, column).then(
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
        // step every walk to the parent its row names, ending at a root, a cycle or a limited row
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
                rows.map((row) => [
                    TableMapping.text(row, mapping.id),
                    this.#authorizer.schema.isLimited(mapping, row) ? undefined : row[column],
                ]),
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

/** The way to who may read the scope around an object. */
const READING_SCOPE = {
    kind: "through",
    relation: "scope",
    permission: "read",
    transitive: false,
} as const satisfies AccessExpression;

/** The explanation of a tree with nothing for the caller, which refuses. */
const EMPTY: ExplanationNode = { kind: "some", isAllowed: false, nodes: [] };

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
            case "place":
                return [];
        }
    },

    /** Decide whether a tree allows a caller's authority, as the compiled SQL predicate does. */
    permits(tree: Tree, access: Access): boolean {
        // skip map allocation on leaf trees, memoizing composite diamond graphs
        if (tree.kind === "any" || tree.kind === "resource" || tree.kind === "context") {
            return permitsTree(tree, access, undefined);
        }

        return permitsTree(tree, access, new Map());
    },

    /** Combine trees into one that allows when any of them allows. */
    some(trees: readonly Tree[]): Tree {
        return { kind: "some", trees };
    },

    /** Allow through any of some tuples. */
    any(tuples: readonly Tuple[]): Tree {
        return { kind: "any", tuples };
    },

    /** Explain a tree for a caller, without other subjects' tuples. */
    explain(tree: Tree, access: Access, roles: ReadonlyMap<string, string>): ExplanationNode {
        // keep the tuples of the caller and the sets the caller is in
        if (tree.kind === "any") {
            const nodes = tree.tuples.flatMap((tuple): ExplanationNode[] => {
                const failure = access.authority.failure(tuple, access);
                if (failure === "subject") {
                    return [];
                }

                return [
                    {
                        kind: "tuple",
                        isAllowed: failure === undefined,
                        steps: Tree.steps(tuple, roles),
                        subject: tuple.subject,
                        ...(failure === undefined ? {} : { failure }),
                    },
                ];
            });

            return Tree.union(nodes);
        }
        // keep the branches of a union with something for the caller
        else if (tree.kind === "some") {
            const nodes = tree.trees.map((branch) => Tree.explain(branch, access, roles));

            return Tree.union(nodes);
        }
        // keep every branch of an intersection that gives the caller more than conditions
        else if (tree.kind === "all") {
            const nodes = tree.trees.map((branch) => Tree.explain(branch, access, roles));
            if (
                nodes.some((node) => Tree.isEmpty(node)) &&
                nodes.every((node) => Tree.isEmpty(node) || node.kind === "condition")
            ) {
                return EMPTY;
            }

            return { kind: "all", isAllowed: nodes.every((node) => node.isAllowed), nodes };
        }
        // keep both sides of an exclusion
        else if (tree.kind === "except") {
            const include = Tree.explain(tree.include, access, roles);
            const exclude = Tree.explain(tree.exclude, access, roles);
            const isAllowed = include.isAllowed && !exclude.isAllowed;
            if (Tree.isEmpty(include)) {
                return EMPTY;
            }

            return { kind: "except", isAllowed, include, exclude };
        }
        // decide a condition as the tree does
        else {
            return { kind: "condition", isAllowed: Tree.permits(tree, access), on: tree.kind };
        }
    },

    /** List the distinct paths of a tree's tuples for other subjects than the caller. */
    paths(tree: Tree, access: Access, roles: ReadonlyMap<string, string>): ExplanationStep[][] {
        // collect each distinct path of other subjects' tuples
        const paths = new Map<string, ExplanationStep[]>();
        for (const tuple of Tree.flatten(tree)) {
            if (access.authority.failure(tuple, access) === "subject") {
                paths.set(JSON.stringify(tuple.path), Tree.steps(tuple, roles));
            }
        }

        return [...paths.values()];
    },

    /** Report whether an explained node has nothing for the caller. */
    isEmpty(node: ExplanationNode): boolean {
        return node.kind === "some" && node.nodes.length === 0;
    },

    /** Read a tuple's steps, each role by its name. */
    steps(tuple: Tuple, roles: ReadonlyMap<string, string>): ExplanationStep[] {
        return tuple.path.map((step) =>
            step.kind === "role"
                ? { ...step, name: present(roles.get(step.name), `the name of role ${step.name}`) }
                : step,
        );
    },

    /** Combine explained nodes into one flat union, one node as it is. */
    union(nodes: readonly ExplanationNode[]): ExplanationNode {
        // splice inner unions, then take one node as it is
        const kept = nodes.flatMap((node) => (node.kind === "some" ? node.nodes : [node]));
        const [first, ...rest] = kept;
        if (first !== undefined && rest.length === 0) {
            return first;
        }

        return { kind: "some", isAllowed: kept.some((node) => node.isAllowed), nodes: kept };
    },
};

/** Evaluate one decision tree node, memoizing shared composite subtrees when a map is provided. */
function permitsTree(tree: Tree, access: Access, memo: Map<Tree, boolean> | undefined): boolean {
    // reuse prior decisions for shared subtrees
    const prior = memo?.get(tree);
    if (prior !== undefined) {
        return prior;
    }

    // evaluate by tree kind
    let result: boolean;
    switch (tree.kind) {
        case "any":
            result = tree.tuples.some(
                (grant) => access.authority.failure(grant, access) === undefined,
            );
            break;
        case "some":
            result = tree.trees.some((branch) => permitsTree(branch, access, memo));
            break;
        case "all":
            result = tree.trees.every((branch) => permitsTree(branch, access, memo));
            break;
        case "except":
            result =
                permitsTree(tree.include, access, memo) && !permitsTree(tree.exclude, access, memo);
            break;
        case "place":
            result = access.hasPlace() || permitsTree(tree.related, access, memo);
            break;
        case "resource":
        case "context": {
            // read the row's attributes, or the request's
            const row = tree.kind === "resource" ? tree.row : undefined;
            const request = (name: string) => AccessContext.attribute(access.context, name);
            result =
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
                }) === true;
            break;
        }
    }
    memo?.set(tree, result);

    return result;
}
