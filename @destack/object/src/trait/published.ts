import { type AccessExpression, Caller, Policy } from "@destack/access";
import { type Condition, Table, TABLE } from "@destack/db";
import type { Projection, Snapshot } from "@destack/db/database";
import { nth, present, schema } from "@destack/schema";
import {
    ObjectReference,
    ObjectTypeReference,
    type Page,
    Scope,
    type ScopeLink,
    type Subscription,
} from "@destack/sync";
import { Claim } from "../claim/claim.ts";
import { ObjectError } from "../error/error.ts";
import { Field } from "../field/field.ts";
import { ObjectController } from "../object/controller.ts";
import type { ObjectType } from "../object/object.ts";
import { RelationName } from "../query/name.ts";
import { DURABLE_PUBLICATION } from "../replica/replica.ts";
import { Shape, type RowShape } from "../replica/shape.ts";
import type { ObjectStore } from "../server/store.ts";
import { type TraitBehavior, callableTrait } from "./trait.ts";

/** Where and which objects publish: a scope up their chain, and the rows. */
export interface PublishedDefinition {
    /** Where they publish: the universe, or the nearest scope of a type up their chain. */
    readonly to: "universe" | ObjectType;
    /** The rows that publish, every row when absent. */
    readonly where?: Condition;
}

/** Objects their home publishes up their chain, as whole rows. */
const publishedTrait: TraitBehavior<PublishedDefinition> = {
    key: "published",
    storages: ["durable"],
    options: (definition) => definition.published,
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
    validate: (_options, object) => Published.require(object),
};

/** Publish the objects up their chain, as whole rows. */
export const published = callableTrait("published", publishedTrait);

/** The publishing of objects: the target, the rows, and the projection pushing them. */
export const Published = {
    /** Report whether a type publishes its objects. */
    is(object: ObjectType): boolean {
        return object.declared.published !== undefined;
    },

    /** Read a type's publishing. */
    of(object: ObjectType): PublishedDefinition {
        return present(object.declared.published, `the publishing of '${object.name}'`);
    },

    /** Refuse objects guarding fields past their read, or reading other rows. */
    require(object: ObjectType): void {
        // refuse a field guarded by another permission than the type's read
        const [guarded] = object.concealable(object.reading?.name);
        if (guarded !== undefined) {
            throw new TypeError(
                `published object '${object.name}' is invalid: field '${guarded}' is guarded`,
            );
        }

        // refuse a read or list permission resting on relationship rows
        const undecided = [object.reading, object.listing].find(
            (permission) => permission !== undefined && !decides(object, permission.name),
        );
        if (undecided !== undefined) {
            throw new TypeError(
                `published object '${object.name}' is invalid: permission '${undecided.name}' reads relationships`,
            );
        }
    },

    /** List a type's object references, each with the published types it may name. */
    references(
        object: ObjectType,
        types: readonly ObjectType[],
    ): readonly {
        readonly property: string;
        readonly targets: readonly { readonly type: ObjectType; readonly relation: string }[];
    }[] {
        const { to } = Published.of(object);
        const publishing = types.filter(
            (type) => !type.same(object) && Published.is(type) && Published.of(type).to === to,
        );

        return Object.entries(object.fields).flatMap(([property, field]) => {
            // relate a typed reference by its property, while its type publishes to the target
            if (field.target !== undefined) {
                const named = field.target();
                const targets = publishing
                    .filter((type) => type.same(named))
                    .map((type) => ({ type, relation: property }));

                return targets.length === 0 ? [] : [{ property, targets }];
            }
            // relate a reference of any listed type by one relation per type publishing to the target
            else if (field.types !== undefined) {
                const named = field.types;
                const targets = publishing
                    .filter(
                        (type) =>
                            named.length === 0 ||
                            named.some((each) =>
                                each instanceof Policy ? type.policy.same(each) : type.same(each),
                            ),
                    )
                    .map((type) => ({
                        type,
                        relation: RelationName.of(property, type.table[TABLE].sqlName),
                    }));

                return [{ property, targets }];
            }

            return [];
        });
    },

    /** Read the condition a type's rows publish under, each referenced object published too. */
    condition(
        object: ObjectType,
        types: readonly ObjectType[],
        path: readonly ObjectType[] = [object],
    ): Condition | undefined {
        // publish a row only while each object it references publishes, holding a reference back up the path
        const { where } = Published.of(object);
        const held = Published.references(object, types).map(({ targets }) => ({
            OR: targets
                .filter(({ type }) => !path.some((each) => each.same(type)))
                .map(({ type, relation }) => ({
                    [relation]: Published.condition(type, types, [...path, type]) ?? true,
                })),
        }));
        const conditions = [...(where === undefined ? [] : [where]), ...held];

        return conditions.length === 0 ? undefined : { AND: conditions };
    },

    /** Follow at the target each object a row references in another scope, while it publishes. */
    shapes(object: ObjectType, types: readonly ObjectType[]): readonly RowShape[] {
        return Published.references(object, types)
            .filter(({ targets }) => targets.length > 0)
            .map(({ property, targets }) =>
                Shape.per(object, {
                    // share the store's space
                    parameters: async (_view, space) => space,
                    shape: async (row, space, view) => {
                        // follow none for an object of this scope or of a type that does not publish
                        const named = ObjectReference.parse(row[property]);
                        const target = targets.find(
                            ({ type }) =>
                                type.package.id === named.packageId && type.name === named.type,
                        )?.type;
                        if (target === undefined || named.scope === space) {
                            return undefined;
                        }

                        // follow the object where the row publishes
                        const scope = await Published.target(view, object, named.scope);
                        const query = {
                            object: target.name,
                            package: target.package.id,
                            where: { id: named.id },
                        };

                        return { scope, queries: [query] };
                    },
                }),
            );
    },

    /** Read the scope a scope's objects publish to: the universe, or the nearest of a type. */
    async target(view: Snapshot, object: ObjectType, scope: string): Promise<string> {
        // publish to the universe
        const { to } = Published.of(object);
        if (to === "universe") {
            return Scope.universe.id;
        }

        // publish to the nearest scope of the type up the chain
        const chain = await Scope.chain(view, scope);
        const link = chain.find(
            (each) => each.object.packageId === to.package.id && each.object.type === to.name,
        );
        if (link === undefined) {
            throw ObjectError.of(
                "SCOPE_OUTSIDE_CHAIN_INVALID",
                `scope '${scope}' is invalid: no '${to.name}' up its chain for '${object.name}' to publish to`,
            );
        }

        return link.object.id;
    },

    /**
     * Refuse pages writing rows of another scope, owner or name, or referencing missing objects.
     *
     * The chain has the publishing scope first and the scopes that contain it below the target.
     */
    async verify(
        chain: readonly Pick<ScopeLink, "object">[],
        pages: readonly Page[],
        types: readonly ObjectType[],
        store: Pick<ObjectStore, "database" | "directory">,
    ): Promise<void> {
        // read the publishing scope and the owners it publishes for
        const scope = nth(chain, 0).object.id;
        const owners = new Set(chain.map((link) => link.object.id));

        // refuse a change of a table no published type owns
        const changes = pages.flatMap((page) => page.changes);
        const typed = changes.map((change) => {
            const object = types.find((type) => type.table[TABLE].sqlName === change.table);
            if (object === undefined || !Published.is(object)) {
                throw ObjectError.of(
                    "TABLE_DENIED",
                    `table '${change.table}' is forbidden: a publisher cannot write it`,
                );
            }

            return { change, object, id: schema.string().parse(change.row["id"]) };
        });

        // read the rows the pages write, which their references may name
        const sent = new Set(
            typed.flatMap(({ change, id }) =>
                change.operation === "delete" ? [] : [`${change.table} ${id}`],
            ),
        );

        // refuse a row outside the scope, as sent or as stored, reading each table once
        const view = store.database.snapshot();
        const stored = await storedScopes(typed, view);
        for (const { change, object, id } of typed) {
            const held = stored.get(`${object.table[TABLE].sqlName} ${id}`);
            const isOutside =
                (change.operation !== "delete" && change.row["scope"] !== scope) ||
                (held !== undefined && held !== scope);
            if (isOutside) {
                throw ObjectError.of(
                    "ROW_OUTSIDE_SCOPE_DENIED",
                    `${object.name} '${id}' is forbidden: scope '${scope}' cannot write it`,
                );
            }

            // refuse an owner outside the scope's chain
            const { ownerColumn } = object;
            const owner = ownerColumn === undefined ? scope : change.row[ownerColumn];
            const isWithin = typeof owner === "string" && owners.has(owner);
            if (change.operation !== "delete" && !isWithin) {
                throw ObjectError.of(
                    "ROW_OUTSIDE_SCOPE_DENIED",
                    `${object.name} '${id}' is forbidden: scope '${scope}' cannot write it for another owner`,
                );
            }
        }

        // take each written object's references
        const references = typed.flatMap(({ change, object }) => {
            const fields = change.operation === "delete" ? {} : object.leaves;

            return Object.entries(fields).flatMap(([name, field]) => {
                // take the object a reference names, none for a subject or once concealed or empty
                const id = change.row[field.key(name)];
                const { target } = field;
                if (typeof id !== "string" || field.source.builder === "subject") {
                    return [];
                }
                // take a typed reference to a published type, which holds the row, leaving others as values
                else if (target !== undefined) {
                    const referenced = target();

                    return Published.is(referenced) ? [{ object: referenced, id }] : [];
                }
                // take the type an object reference names among the stored ones, refusing another
                else if (field.reference === "object") {
                    const columns = Field.columnsOf(name);
                    const packageId = change.row[columns.packageId];
                    const type = schema.string().parse(change.row[columns.type]);
                    const named = types.find(
                        (each) => each.package.id === packageId && each.name === type,
                    );
                    if (named === undefined) {
                        throw ObjectError.of("REFERENCE_NOT_FOUND", `${type} '${id}' not found`);
                    }

                    return [{ object: named, id }];
                }

                return [];
            });
        });

        // refuse an object neither sent nor held by a type the target stores, reading each table once
        const held = await storedScopes(
            references.filter(({ object }) => types.includes(object)),
            view,
        );
        for (const { object, id } of references) {
            const key = `${object.table[TABLE].sqlName} ${id}`;
            if (!sent.has(key) && !held.has(key)) {
                throw ObjectError.of("REFERENCE_NOT_FOUND", `${object.name} '${id}' not found`);
            }
        }

        // require the names of each object's last row in the store of the claims
        if (store.directory !== undefined && store.directory.home === undefined) {
            const last = new Map(typed.map((each) => [`${each.change.table} ${each.id}`, each]));
            const claims = await Promise.all(
                [...last.values()]
                    .filter(({ change }) => change.operation !== "delete")
                    .map(({ change, object }) =>
                        Claim.list(object, Table.receive(object.table, change.row), view),
                    ),
            );
            await Claim.require(store.database, claims.flat());
        }
    },

    /** Group the published types by the target they push to, one stream each. */
    streams(types: readonly ObjectType[]): readonly (readonly ObjectType[])[] {
        const streams = new Map<string, ObjectType[]>();
        for (const type of types.filter((each) => Published.is(each))) {
            // key each stream by its target: the universe, or a scope type
            const { to } = Published.of(type);
            const key = to === "universe" ? to : ObjectTypeReference.key(to.typeReference);
            streams.set(key, [...(streams.get(key) ?? []), type]);
        }

        return [...streams.values()];
    },

    /** Name a stream's job by its target. */
    job(types: readonly ObjectType[]): string {
        const { to } = Published.of(nth(types, 0));

        return to === "universe" ? "universe.publish" : ObjectController.job(to, "publish");
    },

    /** Read the projection pushing a stream's rows of a scope as their published columns change. */
    projection(store: ObjectStore, types: readonly ObjectType[]): Projection {
        return {
            name: Published.job(types),
            key: "scope",
            result: "rows",
            all: types.map((type) => ({ table: type.table, column: "scope" })),
            // wake at each change of the types' rows
            reads: types.map((type) => ({
                table: type.table,
                fields: Object.keys(type.table[TABLE].columns),
            })),
            project: async (scope) => Published.push(store, types, scope),
        };
    },

    /** Push an owned scope's rows of a stream's types past the target's position. */
    async push(store: ObjectStore, types: readonly ObjectType[], scope: string): Promise<void> {
        // leave a scope the store only replicates to its own store, as a target takes rows from their chain alone
        const chains = await Scope.chains(store.database.snapshot(), [scope]);
        const isOwned =
            chains.get(scope)?.some((link) => link.object.id === store.principal.id) === true;
        if (!isOwned) {
            return;
        }

        // subscribe the target to the scope's published rows, one query a type
        const remote = present(store.subscriber?.remote, "the remote of a publishing store");
        const queries = types.map((type) => {
            const where = Published.condition(type, store.relations.objects);
            const query = {
                object: type.name,
                package: type.package.id,
                ...(where === undefined ? {} : { where }),
            };

            return [ObjectTypeReference.key(type.typeReference), query] as const;
        });
        const subscription: Subscription = {
            name: Published.job(types),
            publication: DURABLE_PUBLICATION,
            scope,
            target: await Published.target(store.database.snapshot(), nth(types, 0), scope),
            parameters: { queries: schema.json().parse(Object.fromEntries(queries)) },
            revision: await store.database.log.position(),
        };

        // read the target's position as the store's principal, then the pages after it
        const signer = Caller.of(store.principal);
        const { position } = await remote.apply(subscription, [], signer);
        const pages: Page[] = [];
        const reading = new AbortController();
        try {
            for await (const page of store.source.pages(subscription, position, reading.signal)) {
                pages.push(page);
                if (page.complete) {
                    break;
                }
            }
        }
        // end the read, whose stream may wait on the next change
        finally {
            reading.abort();
        }

        // apply them at the target
        await remote.apply(subscription, pages, signer);
    },
};

/** Decide whether a row's fields alone decide a permission, without relationship rows. */
function decides(object: ObjectType, permission: string): boolean {
    // read a relation's field by the property its relation is declared under
    const declared = Object.entries(object.fields);
    const isField = (relation: string) =>
        declared.some(([property, field]) => field.relationAt(property) === relation);
    const permissions = new Map(Object.entries(object.policy.definition.permissions));
    const seen = new Set([permission]);

    // decide by one branch of a union, every branch of an intersection, and an exclusion in full
    const walk = (expression: AccessExpression | undefined): boolean => {
        switch (expression?.kind) {
            case "relation":
                return isField(expression.name);
            case "through":
                return isField(expression.relation);
            case "resource":
                return true;
            case "assignee":
            case "member":
                return false;
            case "permission":
                if (seen.has(expression.name)) {
                    return false;
                }
                seen.add(expression.name);

                return walk(permissions.get(expression.name));
            case "union":
                return expression.expressions.some(walk);
            case "intersection":
                return expression.expressions.every(walk);
            case "exclusion":
                return walk(expression.include) && walk(expression.exclude);
            case undefined:
            case "none":
            case "subjectSet":
            case "context":
            case "granters":
            case "readers":
            case "contained":
            case "self":
                return true;
        }
    };

    return walk(permissions.get(permission));
}

/** Read the scope of each stored object, keyed by its table and id, one read per table. */
async function storedScopes(
    objects: readonly { readonly object: ObjectType; readonly id: string }[],
    view: Pick<Snapshot, "read">,
): Promise<ReadonlyMap<string, string>> {
    // group the ids by type
    const byType = Map.groupBy(objects, ({ object }) => object);

    // read each type's rows at once
    const read = await Promise.all(
        [...byType].map(async ([object, each]) => {
            const ids = [...new Set(each.map(({ id }) => id))];
            const rows = await view.read(object.table).findMany({ where: { id: { in: ids } } });

            return rows.map(
                (row) =>
                    [
                        `${object.table[TABLE].sqlName} ${schema.string().parse(row["id"])}`,
                        schema.string().parse(row["scope"]),
                    ] as const,
            );
        }),
    );

    return new Map(read.flat());
}
