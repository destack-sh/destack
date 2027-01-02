import {
    Condition,
    type Dialect,
    Expression,
    FindOptions,
    Namespace,
    Predicate,
    type Relation,
    Relations,
    TABLE,
} from "@destack/db";
import { Failure } from "@destack/error";
import * as sync from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { Policy, type TableMapping } from "@destack/access";
import { Scope, type Query } from "@destack/sync";

import { present, schema } from "@destack/schema";
import type { ObjectQueryInput } from "../replica/replica.ts";
import type { ValueType } from "../presentation/value.ts";
import { ObjectType } from "../object/object.ts";
import { EVERY_SCOPE } from "../method/kind.ts";
import { Field, VALUE_ROLLUPS } from "../field/field.ts";
import type { KnownDeclaration } from "../object/description.ts";
import { textChunk, textNode } from "../text/object.ts";
import { CHUNKS } from "../text/table.ts";
import { RelationName } from "./name.ts";
import { Searchable } from "../trait/searchable.ts";

/** Maximum cached rollup namespaces kept per relation graph. */
const ROLLUP_NAMESPACE_CACHE_LIMIT = 256;

/** The lifecycle phases a root query selects: the trash, the archive and the templates. */
const SELECTIONS: readonly {
    readonly option: "deleted" | "archived" | "templates";
    readonly phase: QueryPhase;
    readonly noun: string;
    readonly required: "TRASH_REQUIRED" | "ARCHIVE_REQUIRED" | "TEMPLATES_REQUIRED";
    readonly invalid: "TRASH_INVALID" | "ARCHIVE_INVALID" | "TEMPLATES_INVALID";
}[] = [
    {
        option: "deleted",
        phase: "trashed",
        noun: "trash",
        required: "TRASH_REQUIRED",
        invalid: "TRASH_INVALID",
    },
    {
        option: "archived",
        phase: "archived",
        noun: "archive",
        required: "ARCHIVE_REQUIRED",
        invalid: "ARCHIVE_INVALID",
    },
    {
        option: "templates",
        phase: "template",
        noun: "templates",
        required: "TEMPLATES_REQUIRED",
        invalid: "TEMPLATES_INVALID",
    },
];

/** A lifecycle phase a root query selects alone: the trash, the archive or the templates. */
export const QueryPhase = Object.assign(schema.enum(["trashed", "archived", "template"]), {
    /** Select only the objects in a phase, by the query option selecting it. */
    only(phase: QueryPhase): Pick<ObjectQueryInput, "deleted" | "archived" | "templates"> {
        const { option } = present(
            SELECTIONS.find((selection) => selection.phase === phase),
            `the selection of phase '${phase}'`,
        );

        return { [option]: "only" };
    },
});
/** A lifecycle phase a root query selects alone. */
export type QueryPhase = schema.Infer<typeof QueryPhase>;

/** The compiled queries of a request, and the refusals of the others. */
export class Compilation {
    /** The accepted queries, by name. */
    readonly queries: Readonly<Record<string, Query>>;
    /** The refusal of each other query, by name. */
    readonly refusals: Readonly<Record<string, Failure>>;

    /** Create a compilation from its queries and refusals. */
    constructor(
        queries: Readonly<Record<string, Query>>,
        refusals: Readonly<Record<string, Failure>>,
    ) {
        this.queries = queries;
        this.refusals = refusals;
    }

    /** Whether a query is refused. */
    get isRefused(): boolean {
        return Object.keys(this.refusals).length > 0;
    }

    /** Read the queries, failing with the first refusal. */
    require(): Record<string, Query> {
        const [refusal] = Object.values(this.refusals);
        if (refusal !== undefined) {
            throw Failure.error(refusal);
        }

        return this.queries;
    }
}

/** The relations between a set of served object types, which their queries compile against. */
export class RelationGraph {
    /** The served object types, with the text types any of them needs. */
    readonly objects: readonly ObjectType[];
    /** The relations between the listed types. */
    readonly relations: Relations;
    /** The served types queries list. */
    readonly #listable: readonly ObjectType[];
    /** The first listed type of each table, by table, as types sharing a table are the same. */
    readonly #byTable = new Map<string, ObjectType>();
    /** The listed types near each table's type, by table. */
    readonly #near = new Map<string, Set<ObjectType>>();
    /** The position of each listed type. */
    readonly #positions = new Map<ObjectType, number>();
    /** The relations of each reference to several types, one per type, by table and reference. */
    readonly #variants = new Map<ObjectType["table"], Map<string, readonly string[]>>();
    /** The inverse references, by target table. */
    readonly #inverses = new Map<string, Inverse[]>();
    /** The relations in each type's history, by the owner's table and by the related table. */
    readonly #history = {
        byOwner: new Map<string, HistoryRelation[]>(),
        byType: new Map<string, HistoryRelation[]>(),
    };
    /** Cached rollup namespaces by object, scope, and visibility SQL text. */
    readonly #rollupNamespaces = new Map<string, Namespace>();

    /** Derive served types' relations: references, parents, children, attachments, join types. */
    constructor(served: readonly ObjectType[]) {
        // serve the types with their extensions
        const objects = RelationGraph.withExtensions(served);
        this.objects = objects;

        // index the listable types by table, keeping the first of each as `same` finds it
        this.#listable = objects.filter((object) => object.listing !== undefined);
        for (const type of this.#listable) {
            const table = RelationGraph.#table(type);
            if (!this.#byTable.has(table)) {
                this.#byTable.set(table, type);
            }
        }

        // note each listed type under its parent's table and under each table it references
        for (const [position, type] of this.#listable.entries()) {
            this.#positions.set(type, position);
            const referenced = Object.values(type.fields).map((field) => field.target?.());
            for (const near of [type.parent?.object, ...referenced]) {
                if (near !== undefined && near !== "any") {
                    this.#note(RelationGraph.#table(near), type);
                }
            }
        }

        // note each host's attachment types and text chunks under its table
        const tabled = Map.groupBy(this.#listable, (type) => RelationGraph.#table(type));
        for (const host of this.#listable) {
            const attached = host.attachments.flatMap(({ object }) =>
                object.isAttachment ? [object] : [],
            );
            const taken = host.text.length > 0 ? [...attached, textChunk] : attached;
            for (const type of taken.flatMap(
                (each) => tabled.get(RelationGraph.#table(each)) ?? [],
            )) {
                this.#note(RelationGraph.#table(host), type);
            }
        }

        // index inverse references by target table, those within structs and variants too
        for (const referrer of this.#listable) {
            for (const [property, field] of Object.entries(referrer.leaves)) {
                // take a reference with an inverse, and its targets
                const name = field.inverseRelation;
                if (name === undefined || !field.isObjectReference) {
                    continue;
                }
                const on = { kind: "key", column: field.key(property), parent: "id" } as const;
                const isOne = field.reference === "identifier";
                const targets = isOne
                    ? [this.#of(field.target?.())]
                    : field.types !== undefined
                      ? this.#referred(field.types)
                      : [];

                // add it under each target table
                const tables = new Set(
                    targets.flatMap((target) =>
                        target === undefined ? [] : [RelationGraph.#table(target)],
                    ),
                );
                for (const table of tables) {
                    const inverses = this.#inverses.get(table) ?? [];
                    inverses.push({
                        name,
                        referrer,
                        reference: property,
                        on,
                        ...(isOne ? {} : { property }),
                    });
                    this.#inverses.set(table, inverses);
                }
            }
        }

        // index the relations of each history served here
        for (const type of this.#listable) {
            for (const [reference, field] of Object.entries(type.leaves)) {
                const owner = field.isContent ? this.#of(field.target?.()) : undefined;
                if (owner === undefined) {
                    continue;
                }

                // require templated types in the history of templated owners
                const isUntemplated = type.isCopyable && type.lifecycle.templated === undefined;
                if (owner.lifecycle.templated !== undefined && isUntemplated) {
                    throw new TypeError(
                        `object '${type.name}' must be templated like its owner '${owner.name}'`,
                    );
                }

                // read the inverse relation, or the plural of its type
                const name = field.inverseRelation ?? type.plural;
                const found = { owner, type, name, reference, column: field.key(reference) };
                for (const [index, side] of [
                    [this.#history.byOwner, owner],
                    [this.#history.byType, type],
                ] as const) {
                    const table = RelationGraph.#table(side);
                    index.set(table, [...(index.get(table) ?? []), found]);
                }
            }
        }

        // relate each listed type to the listed types it references, nests in or contains
        const tables = new Map<ObjectType["table"], Record<string, Relation>>();
        for (const object of this.#listable) {
            tables.set(object.table, this.#direct(object));
        }

        // relate the two types each junction joins to each other, by the other type's plural
        const typed = new Map(this.#listable.map((type) => [type.table, type]));
        for (const [table, named] of tables) {
            const joined = Object.values(named)
                .filter((first) => typed.get(first.table)?.isJunction === true)
                .flatMap((first) => QueryDerivation.junctions(first, tables))
                .filter(([, relation]) => relation.table !== table);
            for (const [, relation] of joined) {
                // refuse a joined type's plural another relation of the type takes
                const far = present(typed.get(relation.table), "the joined type");
                if (named[far.plural] !== undefined) {
                    const near = present(typed.get(table), "the joining type");
                    throw new TypeError(
                        `object '${near.name}' relates to '${far.plural}' twice: through a junction and another relation`,
                    );
                }
                named[far.plural] = relation;
            }
        }
        this.relations = new Relations(tables);
    }

    /** Build or reuse the namespace of a node's computed values under a visibility. */
    namespace(node: sync.Node, visibility: sync.Visibility, dialect: Dialect): Namespace {
        // reuse the namespace: the selection fixes the order of the conditions
        const key = JSON.stringify([node.selection, visibility.key(dialect)]);
        const cached = this.#rollupNamespaces.get(key);
        if (cached !== undefined) {
            return cached;
        }

        // build it once within the bound
        const namespace = node.namespace(visibility);
        if (this.#rollupNamespaces.size >= ROLLUP_NAMESPACE_CACHE_LIMIT) {
            this.#rollupNamespaces.clear();
        }
        this.#rollupNamespaces.set(key, namespace);

        return namespace;
    }

    /** Compile object queries of a scope chain, nearest first, by default every listed type's. */
    queries(
        queries: Readonly<Record<string, ObjectQueryInput>> | undefined,
        chain: readonly string[],
    ): Compilation {
        // default to every listed object type of the scope's level
        const scope = present(chain[0], "the scope chain's first scope");
        const isGlobal = scope === Scope.universe.id;
        const named = queries ?? QueryDerivation.defaultQueries(this.objects, isGlobal);

        // compile each query, or read its refusal
        const compiled: Record<string, Query> = {};
        const refusals: Record<string, Failure> = {};
        for (const [name, query] of Object.entries(named)) {
            try {
                // find the query's object type
                const { object: objectName, package: packageId, ...options } = query;
                const object = this.objects.find(
                    (entry) => entry.name === objectName && entry.package.id === packageId,
                );
                if (!object) {
                    throw ObjectError.of("TYPE_NOT_FOUND", `object type '${objectName}' not found`);
                }
                // refuse a type of another scope level
                else if (options.scope !== EVERY_SCOPE && object.isGlobal !== isGlobal) {
                    throw ObjectError.of(
                        "SCOPE_INVALID",
                        `object '${objectName}' is invalid: not in scope '${scope}'`,
                    );
                }

                // validate its tree too, which checks its columns, lookups and rollups
                const read = this.read(object, options, chain);
                sync.Node.validate(read);
                compiled[name] = read;
            } catch (error) {
                // fail loudly on anything but an invalid query or an unknown type
                const failure = Failure.of(error);
                if (failure.code !== "BAD_REQUEST" && failure.code !== "NOT_FOUND") {
                    throw error;
                }
                refusals[name] = failure;
            }
        }

        return new Compilation(compiled, refusals);
    }

    /** Compile an object query in a scope chain. */
    read(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        chain: readonly string[] | "every",
    ): Query {
        // narrow to the named scope's rows
        const { scope, ...options } = query;
        const isEvery = scope === EVERY_SCOPE || chain === "every";
        const where =
            scope === undefined || scope === EVERY_SCOPE
                ? options.where
                : options.where === undefined
                  ? { scope }
                  : { AND: [options.where, { scope }] };

        // read every scope, else the chain
        const compiled = this.compile(object, {
            ...options,
            ...(where === undefined ? {} : { where }),
        });

        return { ...compiled, scopes: isEvery ? "every" : object.readScopes(chain) };
    }

    /** Compile one object query: its table, the served types' relations and what it selects. */
    compile(
        object: ObjectType,
        options: Omit<ObjectQueryInput, "object" | "package">,
    ): Omit<Query, "scopes"> {
        // refuse a permission the type does not declare
        const { permission, limitBy, ...found } = options;
        if (permission !== undefined && !object.permissions.includes(permission)) {
            throw ObjectError.of(
                "PERMISSION_INVALID",
                `permission '${permission}' is invalid: unknown to object ${object.name}`,
            );
        }

        // refuse a limit by more groups than it can count for
        if (limitBy !== undefined && !object.isLimitable(limitBy)) {
            throw ObjectError.of(
                "READ_INVALID",
                `read of '${object.name}' is invalid: limits by '${limitBy.join(", ")}', beyond a few enums`,
            );
        }

        // pass the permission it names, the dataflow guards the rest
        const compiled = {
            table: object.table,
            relations: this.relations,
            ...QueryDerivation.compileOptions(object, found, this, true),
        };

        return {
            ...compiled,
            ...(limitBy === undefined ? {} : { limitBy }),
            ...(permission === undefined ? {} : { permission }),
        };
    }

    /** Find the first rollup counting over a relation the related types lack, absent for none. */
    missingRollup():
        | { readonly object: ObjectType; readonly rollup: string; readonly relation: string }
        | undefined {
        return this.objects
            .flatMap((object) =>
                Object.entries(object.rollups).flatMap(([rollup, expression]) =>
                    Expression.rollups(expression)
                        .filter(({ via }) => this.relations.of(object.table)[via] === undefined)
                        .map(({ via }) => ({ object, rollup, relation: via })),
                ),
            )
            .at(0);
    }

    /** List some types with those their rollups count and the known ones their layouts follow. */
    withRead(types: readonly ObjectType[]): ObjectType[] {
        // add each type once, as the graph may list a copy of a given one
        const found = [...types];
        for (const type of found) {
            const counted = RelationGraph.counted(type).map((via) => this.related(type, via));
            const followed = RelationGraph.followed(type).map((via) => this.find(type, via));
            const read = [...counted, ...followed].flatMap((related) => related?.object ?? []);
            for (const object of read) {
                if (!found.some((each) => each.same(object))) {
                    found.push(object);
                }
            }
        }

        return found;
    }

    /** List the declarations installed types resolve against: served types, scopes and policies. */
    static known(
        types: readonly ObjectType[],
        policies: readonly (Policy | ObjectType | TableMapping)[],
    ): KnownDeclaration[] {
        // add the extensions and every enclosing scope type
        const served = RelationGraph.withExtensions(types);
        const scopes = new Set(served.flatMap((type) => type.scopes));
        for (const scope of scopes) {
            scope.scopes.forEach((enclosing) => scopes.add(enclosing));
        }
        const tables = new Set(served.map((type) => type.sqlName));

        return [
            ...served,
            ...[...scopes].filter((scope) => !tables.has(scope.sqlName)),
            ...policies.filter(
                (policy) => policy instanceof Policy || policy instanceof ObjectType,
            ),
        ];
    }

    /** Find the object type a relation of a type leads to, with the relation. */
    related(
        object: ObjectType,
        name: string,
    ): { readonly object: ObjectType; readonly relation: Relation } {
        // refuse a relation of a layout until the graph has its type
        const found = this.find(object, name);
        if (found === undefined && RelationGraph.followed(object).includes(name)) {
            throw ObjectError.of(
                "TYPE_UNAVAILABLE",
                `type of '${object.name}.${name}' is unavailable: not described yet`,
            );
        }
        // refuse a name the type does not relate by
        else if (found === undefined) {
            throw ObjectError.of(
                "INCLUDE_INVALID",
                `include '${name}' is invalid: unknown to object ${object.name}`,
            );
        }

        return found;
    }

    /** Find the object type a relation of a type leads to, undefined for one the graph lacks. */
    find(
        object: ObjectType,
        name: string,
    ): { readonly object: ObjectType; readonly relation: Relation } | undefined {
        const relation = this.relations.of(object.table)[name];
        const target = this.objects.find((entry) => entry.table === relation?.table);

        return relation === undefined || target === undefined
            ? undefined
            : { object: target, relation };
    }

    /** List the relations that the rollups of a type count. */
    static counted(type: ObjectType): string[] {
        const rollups = Object.values(type.rollups).flatMap((each) => Expression.rollups(each));

        return [...new Set(rollups.map(({ via }) => via))];
    }

    /** List the relations that the conditions of a type's layouts follow. */
    static followed(type: ObjectType): string[] {
        // resolve each condition over the type's fields
        const names = Namespace.fields(type.table, { extras: type.rollups });
        const followed = type.layouts.flatMap(({ where }) =>
            where === undefined
                ? []
                : Predicate.relations(Condition.resolve(type.table[TABLE].condition(where), names)),
        );

        return [...new Set(followed.map(({ via }) => via))];
    }

    /** Read a field's value type. */
    valueType(
        object: ObjectType,
        name: string,
        properties: Readonly<Record<string, Field>> = {},
    ): ValueType {
        // read the measured field of a value rollup
        const rollup = object.rollups[name];
        if (
            rollup?.kind === "rollup" &&
            VALUE_ROLLUPS.has(rollup.function) &&
            rollup.column !== undefined
        ) {
            const related = this.related(object, rollup.via).object;

            return related.valueType(rollup.column);
        }

        return object.valueType(name, properties);
    }

    /** Relate a type to its referenced types, parent, children, attachments and referrers. */
    #direct(object: ObjectType): Record<string, Relation> {
        // key each relation once, the first declaration winning
        const named: Record<string, Relation> = {};
        const relate = (name: string, relation: Relation) => {
            named[name] ??= relation;
        };

        // relate the types references refer to, within structs and variants too, and the parent
        //  by its nesting, which knows the hosts an attachment's parent may be
        const variants = new Map<string, string[]>();
        const leaves = Object.entries(object.leaves).filter(
            ([property]) => object.parent === undefined || property !== "parent",
        );
        for (const [property, field] of leaves) {
            const served = this.#of(field.target?.());
            const relation = field.relationAt(property);
            const on = { kind: "key", column: "id", parent: field.key(property) } as const;
            // relate the one type a reference refers to
            if (field.isObjectReference && served !== undefined) {
                relate(relation, QueryDerivation.one(served, on));
            }
            // relate each type a reference to several types refers to, by its own key
            else if (field.types !== undefined) {
                for (const target of this.#referred(field.types)) {
                    const name = RelationName.of(relation, RelationGraph.#table(target));
                    relate(name, QueryDerivation.one(target, on));
                    variants.set(relation, [...(variants.get(relation) ?? []), name]);
                }
            }
        }
        const parent = this.#of(object.parent?.object);
        const toParent = { kind: "key", column: "id", parent: "parentId" } as const;
        if (parent !== undefined) {
            relate("parent", QueryDerivation.one(parent, toParent));
        }
        // relate a parent of any type through each listed host taking the type, by its own key
        else if (object.parent?.object === "any") {
            for (const host of this.#listable.filter((each) => each.attaches(object))) {
                const name = RelationName.of("parent", RelationGraph.#table(host));
                relate(name, QueryDerivation.one(host, toParent));
                variants.set("parent", [...(variants.get("parent") ?? []), name]);
            }
        }
        this.#variants.set(object.table, variants);

        // read the tables the type takes as attachments, the text chunks with its text
        const attached = new Set(
            object.attachments.flatMap(({ object: attachment }) =>
                attachment.isAttachment ? [RelationGraph.#table(attachment)] : [],
            ),
        );
        if (object.text.length > 0) {
            attached.add(RelationGraph.#table(textChunk));
        }

        // relate the children nested in, attached to or referencing the type, in listed order
        const near = [...(this.#near.get(RelationGraph.#table(object)) ?? [])].toSorted(
            (left, right) => this.#position(left) - this.#position(right),
        );
        for (const children of near) {
            const isTaken = attached.has(RelationGraph.#table(children));
            const isAttached = !children.same(object) && isTaken;
            const column = QueryDerivation.childColumn(children, object, isAttached);
            const reference = QueryDerivation.referenceTo(children, object);
            if (column !== undefined && reference?.[1].inverseRelation !== undefined) {
                continue;
            }
            const where = isAttached
                ? { parent: { packageId: object.policy.definition.packageId, type: object.name } }
                : undefined;
            // relate an extension once, by its type's name, and other children by their plural
            if (column !== undefined && isAttached && children.isExtension) {
                const on = { kind: "key", column, parent: "id" } as const;
                relate(children.name, QueryDerivation.one(children, on, where));
            } else if (column !== undefined) {
                const on = { kind: "key", column, parent: "id" } as const;
                relate(children.plural, QueryDerivation.many(children, on, where));
            }
        }

        // relate the objects below and above one in its tree
        const { tree } = object.table[TABLE];
        if (tree !== undefined) {
            for (const kind of ["descendants", "ancestors"] as const) {
                const on = { kind, column: tree.parent };
                relate(kind, QueryDerivation.many(object, on));
            }
        }

        // relate the referrers whose reference to the type names its inverse, by that name
        for (const inverse of this.#inverses.get(RelationGraph.#table(object)) ?? []) {
            // match a reference to several types by this type, through the value storing it
            const columns =
                inverse.property === undefined ? undefined : Field.columnsOf(inverse.property);
            const stored = inverse.referrer.table[TABLE];
            const where =
                columns === undefined
                    ? undefined
                    : {
                          AND: [
                              stored.compare(columns.packageId, object.policy.definition.packageId),
                              stored.compare(columns.type, object.name),
                          ],
                      };
            relate(inverse.name, QueryDerivation.many(inverse.referrer, inverse.on, where));
        }

        return named;
    }

    /** List the relations in an object's history. */
    history(object: ObjectType): readonly HistoryRelation[] {
        return this.#history.byOwner.get(RelationGraph.#table(object)) ?? [];
    }

    /** List the relations by which an object's rows belong to the history of their owners. */
    owners(object: ObjectType): readonly HistoryRelation[] {
        return this.#history.byType.get(RelationGraph.#table(object)) ?? [];
    }

    /** Replace each included reference to several types with its relation to each type. */
    expand(object: ObjectType, included: FindOptions["with"]): FindOptions["with"] {
        const variants = this.#variants.get(object.table);
        if (included === undefined || variants === undefined || variants.size === 0) {
            return included;
        }

        return Object.fromEntries(
            Object.entries(included).flatMap(([name, selected]) =>
                (variants.get(name) ?? [name]).map((each) => [each, selected]),
            ),
        );
    }

    /** List the listed types some types or principal kinds cover, every one for none. */
    #referred(declared: readonly (ObjectType | Policy)[]): ObjectType[] {
        return this.#listable.filter(
            (type) =>
                declared.length === 0 ||
                declared.some((each) =>
                    each instanceof Policy ? type.policy.same(each) : type.same(each),
                ),
        );
    }

    /** Note a listed type as near a table's type. */
    #note(table: string, type: ObjectType): void {
        this.#near.set(table, (this.#near.get(table) ?? new Set()).add(type));
    }

    /** Read a listed type's place in the list. */
    #position(type: ObjectType): number {
        return present(this.#positions.get(type), "the listed type's position");
    }

    /** Find the listed type sharing a type's table, absent for none. */
    #of(type: ObjectType | "any" | undefined): ObjectType | undefined {
        return type === undefined || type === "any"
            ? undefined
            : this.#byTable.get(RelationGraph.#table(type));
    }

    /** Add each served type's extensions and the text types beside text, then attach them. */
    static withExtensions(served: readonly ObjectType[]): ObjectType[] {
        // add each type's extensions once, the added ones' in turn as the list grows
        const types = [...served];
        for (const type of types) {
            const added = type.extensions.filter(
                (extension) => !types.some((each) => each.same(extension)),
            );
            types.push(...added);
        }

        // add the text types beside types with text
        const isText = types.some((object) => object.text.length > 0);
        const missing = [textChunk, textNode].filter(
            (type) => !types.some((each) => each.same(type)),
        );

        // attach the types that go on a trait's objects
        return ObjectType.compose(isText ? [...types, ...missing] : types);
    }

    /** Read a type's table name, which identifies it across copies. */
    static #table(type: ObjectType): string {
        return type.table[TABLE].sqlName;
    }
}

/** A relation in its owner's history, such as a canvas's shapes. */
export interface HistoryRelation {
    /** The owning type. */
    readonly owner: ObjectType;
    /** The related type. */
    readonly type: ObjectType;
    /** The name of the relation, as the owner reads it. */
    readonly name: string;
    /** The related type's reference to the owner. */
    readonly reference: string;
    /** The related type's column of the owner's identifier. */
    readonly column: string;
}

/** A reference with an inverse relation. */
interface Inverse {
    /** The inverse relation's name. */
    readonly name: string;
    /** The type holding the reference. */
    readonly referrer: ObjectType;
    /** The referrer's property holding the reference. */
    readonly reference: string;
    /** The join from the referrer's key to the target's identifier. */
    readonly on: Relation["on"];
    /** The reference's property, set for a reference to several types. */
    readonly property?: string;
}

/** The derivation of object types' queries: defaults, relations, joins, trash and archive. */
const QueryDerivation = {
    /** Query every listed object type of a scope level by name, including its trash and archive. */
    defaultQueries(
        objects: readonly ObjectType[],
        isGlobal: boolean,
    ): Record<string, ObjectQueryInput> {
        const listed = objects.filter(
            (object) => object.listing !== undefined && object.isGlobal === isGlobal,
        );

        // name each query by its type, and by its package too where several packages' types share the name
        const isShared = (object: ObjectType) =>
            listed.some((other) => other.name === object.name && !other.same(object));

        return Object.fromEntries(
            listed.map((object) => [
                isShared(object) ? `${object.package.name}/${object.name}` : object.name,
                {
                    object: object.name,
                    package: object.package.id,
                    ...Object.fromEntries(
                        SELECTIONS.filter((selection) =>
                            object.lifecycle.phases.includes(selection.phase),
                        ).map((selection) => [selection.option, "include"]),
                    ),
                },
            ]),
        );
    },

    /** Compile what a query or an included relation selects, requiring a listed object type. */
    compileOptions(
        object: ObjectType,
        options: Omit<ObjectQueryInput, "object" | "package">,
        graph: RelationGraph,
        isRoot: boolean,
    ): FindOptions {
        // require a listed object type, selecting its trash and archive at the root only
        if (object.listing === undefined) {
            throw ObjectError.of(
                "LISTING_REQUIRED",
                `listing of object ${object.name} is required`,
            );
        }
        QueryDerivation.requireSelections(object, options, isRoot);

        // include the requested relations, a text holder's chunks among them
        const requested = graph.expand(object, options.with);
        const includes =
            object.text.length === 0 || options.aggregate !== undefined
                ? requested
                : { ...requested, [CHUNKS]: {} };
        const included = Object.fromEntries(
            FindOptions.includes({ with: includes ?? {} }).map(
                ([name, selected]): [string, FindOptions] => [
                    name,
                    QueryDerivation.compileOptions(
                        graph.related(object, name).object,
                        selected,
                        graph,
                        false,
                    ),
                ],
            ),
        );

        // filter a root's trashed and archived rows, which relations leave out for included ones
        const where = QueryDerivation.joined([
            ...(options.where === undefined ? [] : [Searchable.expand(object, options.where)]),
            ...(isRoot ? QueryDerivation.selected(object, options) : []),
        ]);

        // compute the requested values over the type's rollups
        const computed =
            options.extras === undefined
                ? undefined
                : Object.fromEntries(
                      Object.entries(options.extras).map(([name, each]): [string, Expression] => [
                          name,
                          Expression.inline(each, object.rollups),
                      ]),
                  );

        // read every rollup for objects, those of the condition for an aggregate
        const rollups =
            options.aggregate === undefined
                ? object.rollups
                : QueryDerivation.rollupsOf(object, where ?? {});
        const extras = { ...rollups, ...computed };

        return {
            ...(Object.keys(extras).length === 0 ? {} : { extras }),
            ...(where === undefined ? {} : { where }),
            ...(options.orderBy !== undefined
                ? { orderBy: options.orderBy }
                : object.order === undefined || options.aggregate !== undefined
                  ? {}
                  : { orderBy: object.order }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
            ...(options.aggregate === undefined ? {} : { aggregate: options.aggregate }),
            ...(Object.keys(included).length === 0 ? {} : { with: included }),
        };
    },

    /** Find the rollups of a type that a condition compares. */
    rollupsOf(object: ObjectType, where: Condition): Record<string, Expression> {
        const names = Namespace.fields(object.table, { extras: object.rollups });
        const fields = Predicate.fields(
            Condition.resolve(object.table[TABLE].condition(where), names),
        );

        return Object.fromEntries(
            Object.entries(object.rollups).filter(([name]) => fields.has(name)),
        );
    },

    /** Refuse selecting the trash or archive of a type without one, or of an included type. */
    requireSelections(
        object: ObjectType,
        options: Omit<ObjectQueryInput, "object" | "package">,
        isRoot: boolean,
    ): void {
        for (const { option, phase, noun, required, invalid } of SELECTIONS) {
            // require the lifecycle phase, and a root query
            if (options[option] !== undefined && !object.lifecycle.phases.includes(phase)) {
                throw ObjectError.of(required, `${noun} of object ${object.name} is required`);
            } else if (options[option] !== undefined && !isRoot) {
                throw ObjectError.of(
                    invalid,
                    `${noun} selection is invalid: included ${object.name} objects cannot select their ${noun}`,
                );
            }
        }
    },

    /** Select a root query's rows by phase: the asked ones, else all but the selectable ones. */
    selected(
        object: ObjectType,
        options: Omit<ObjectQueryInput, "object" | "package">,
    ): Condition[] {
        // take the phases asked for alone, else leave out the excluded ones
        const only = SELECTIONS.filter(({ option }) => options[option] === "only");
        const { phases } = object.lifecycle;
        const left = phases.filter((phase) =>
            SELECTIONS.every(
                (selection) => selection.phase !== phase || options[selection.option] === "include",
            ),
        );
        // select each phase asked for alone, its roots only, without the rows in an earlier phase
        if (only.length > 0) {
            const each = only.map(({ phase }) => {
                const later = phases.slice(phases.indexOf(phase));
                const first = object.lifecycle.where([...left, ...later]);

                return {
                    AND: [
                        object.lifecycle.where([phase]),
                        ...(Object.keys(first).length === 0 ? [] : [first]),
                        ...QueryDerivation.roots(object, phase),
                    ],
                };
            });
            const [one] = each;

            return [each.length === 1 && one !== undefined ? one : { OR: each }];
        }

        // select by the left phases' condition, none when it takes every row
        const where = object.lifecycle.where(left);

        return Object.keys(where).length === 0 ? [] : [where];
    },

    /** Select the roots of a phase: objects in it on their own, not with their parent. */
    roots(object: ObjectType, phase: QueryPhase): Condition[] {
        // leave out the children trashed with their parent
        const { parent } = object;
        if (phase === "trashed" && parent?.delete === "trash") {
            return [{ isTrashedWithParent: false }];
        }
        // take the templates' roots
        else if (phase === "template") {
            return [{ isTemplateRoot: true }];
        }
        // take every object in the phase
        else {
            return [];
        }
    },

    /** Relate through a junction's to-many relation to each type it references. */
    junctions(
        first: Relation,
        tables: ReadonlyMap<ObjectType["table"], Readonly<Record<string, Relation>>>,
    ): [string, Relation][] {
        // join through a keyed to-many relation only
        const joins = tables.get(first.table);
        if (first.cardinality !== "many" || first.on.kind !== "key" || joins === undefined) {
            return [];
        }

        // join each keyed reference of the join type other than its parent
        const { column } = first.on;

        return Object.entries(joins).flatMap(([far, second]): [string, Relation][] => {
            if (second.cardinality !== "one" || second.on.kind !== "key" || far === "parent") {
                return [];
            }
            const on = {
                kind: "junction" as const,
                table: first.table,
                from: { column, key: "id" },
                to: { column: second.on.parent, key: "id" },
            };

            return [[far, { table: second.table, cardinality: "many", on }]];
        });
    },

    /** Find the column relating children to a type: the parent column, or their one reference. */
    childColumn(children: ObjectType, object: ObjectType, isAttached: boolean): string | undefined {
        // relate a type to itself through its parent relation only
        if (children.same(object)) {
            return undefined;
        }
        // relate nested and attached children by parent
        else if (object.same(children.parent?.object) || isAttached) {
            return "parentId";
        }
        // relate referrers by their only reference's identifier column
        else {
            const reference = QueryDerivation.referenceTo(children, object);

            return reference === undefined ? undefined : reference[1].key(reference[0]);
        }
    },

    /** Relate one object of a type, leaving its trash out. */
    one(target: ObjectType, on: Relation["on"], where?: Condition): Relation {
        return QueryDerivation.excludeSelected(target, {
            table: target.table,
            cardinality: "one",
            on,
            ...(where === undefined ? {} : { where }),
        });
    },

    /** Relate many objects of a type, leaving its trash and archive out. */
    many(target: ObjectType, on: Relation["on"], where?: Condition): Relation {
        return QueryDerivation.excludeSelected(target, {
            table: target.table,
            cardinality: "many",
            on,
            ...(where === undefined ? {} : { where }),
        });
    },

    /** Leave a type's trashed objects out of a relation, and its archived ones out of a list. */
    excludeSelected(target: ObjectType, relation: Relation): Relation {
        const archived = relation.cardinality === "one" ? "include" : "exclude";
        const where = QueryDerivation.joined([
            ...(relation.where === undefined ? [] : [relation.where]),
            ...QueryDerivation.selected(target, { archived }),
        ]);

        return where === undefined ? relation : { ...relation, where };
    },

    /** Find a type's only unqualified reference field to another type. */
    referenceTo(from: ObjectType, to: ObjectType): readonly [string, Field] | undefined {
        const fields = Object.entries(from.fields).filter(
            ([, field]) => field.type === "reference" && to.same(field.target?.()),
        );
        const [only, ...others] = fields;

        return only !== undefined && others.length === 0 ? only : undefined;
    },

    /** Join conditions into one, a single condition as itself, absent when there are none. */
    joined(conditions: readonly Condition[]): Condition | undefined {
        const [only, ...others] = conditions;

        return only === undefined || others.length === 0 ? only : { AND: conditions };
    },
};
