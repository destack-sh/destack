import { Caller } from "@destack/access";
import { type Condition, TABLE } from "@destack/db";
import type { Projection, Snapshot } from "@destack/db/database";
import { present, schema } from "@destack/schema";
import { type Page, type RowChange, Scope, type Subscription } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { ObjectController } from "../object/controller.ts";
import type { ObjectType } from "../object/object.ts";
import { QUERIES_PUBLICATION } from "../replica/replica.ts";
import type { ObjectStore } from "../server/store.ts";
import { type TraitBehavior, callableTrait } from "./trait.ts";

/** Where and what objects publish: a scope up their chain, the rows, and the fields it reads. */
export interface PublishedDefinition {
    /** Where they publish: the universe, or the nearest scope of a type up their chain. */
    readonly to: "universe" | ObjectType;
    /** The rows that publish, every row when absent. */
    readonly where?: Condition;
    /** The fields the target reads, each declared and read without a guard. */
    readonly fields: readonly string[];
}

/** Objects their home publishes up their chain, with the fields the target reads. */
const publishedTrait: TraitBehavior<PublishedDefinition> = {
    key: "published",
    storages: ["durable"],
    options: (definition) => definition.published,
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
    validate: (options, object) => Published.require(object, options),
};

/** Publish the objects up their chain, with the fields the target reads. */
export const published = callableTrait("published", publishedTrait);

/** The publishing of objects: the target, the columns it reads, and the projection pushing them. */
export const Published = {
    /** Report whether a type publishes its objects. */
    is(object: ObjectType): boolean {
        return object.definition.published !== undefined;
    },

    /** Read a type's publishing. */
    of(object: ObjectType): PublishedDefinition {
        return present(object.definition.published, `the publishing of '${object.name}'`);
    },

    /** Refuse publishing a field the type lacks or guards. */
    require(object: ObjectType, options: PublishedDefinition): void {
        const guarded = new Set(object.guarded);
        const refused = options.fields.find(
            (name) => object.fields[name] === undefined || guarded.has(name),
        );
        if (refused !== undefined) {
            throw new TypeError(
                `published object '${object.name}' is invalid: publishes '${refused}', which it lacks or guards`,
            );
        }
    },

    /** List the columns a type's target reads: its key, its scope and its published fields'. */
    columns(object: ObjectType): ReadonlySet<string> {
        const { key, composites } = object.table[TABLE];
        const fields = Published.of(object).fields.flatMap(
            (name) => composites[name]?.columns ?? [name],
        );

        return new Set([...key, "scope", ...fields]);
    },

    /** Leave out a change's unpublished columns, listing them concealed. */
    conceal(object: ObjectType, change: RowChange): RowChange {
        // send a deletion's key as it is
        if (change.operation === "delete") {
            return change;
        }

        // conceal every column the target does not read
        const shown = Published.columns(object);
        const order = Object.keys(object.table[TABLE].columns);
        const concealed = order.filter((name) => !shown.has(name));
        const row = Object.fromEntries(
            Object.entries(change.row).filter(([name]) => shown.has(name)),
        );

        return { ...change, row, concealed };
    },

    /** Read the scope a scope's objects publish to: the universe, or the nearest of a type. */
    async target(store: ObjectStore, object: ObjectType, scope: string): Promise<string> {
        // publish to the universe
        const { to } = Published.of(object);
        if (to === "universe") {
            return Scope.universe.id;
        }

        // publish to the nearest scope of the type up the chain
        const chain = await Scope.chain(store.database.snapshot(), scope);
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

    /** Refuse pages writing rows outside their scope, or referencing objects the target lacks. */
    async verify(
        scope: string,
        pages: readonly Page[],
        types: readonly ObjectType[],
        view: Pick<Snapshot, "read">,
    ): Promise<void> {
        // refuse a change of a table no stored type owns
        const changes = pages.flatMap((page) => page.changes);
        const typed = changes.map((change) => {
            const object = types.find((type) => type.table[TABLE].sqlName === change.table);
            if (object === undefined) {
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
        }

        // take each written object's references
        const references = typed.flatMap(({ change, object }) => {
            const fields = change.operation === "delete" ? {} : object.fields;

            return Object.entries(fields).flatMap(([name, field]) => {
                // take the object a reference names, none once concealed or empty
                const parts = object.table[TABLE].composites[name]?.parts ?? {};
                const id = change.row[parts["id"] ?? name];
                const { target } = field;

                return typeof id === "string" && target !== undefined
                    ? [{ object: target(), id }]
                    : [];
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
    },

    /** Push each scope's objects to their target again once a read column changes. */
    projection(store: ObjectStore, object: ObjectType): Projection {
        // wake at the published columns and the condition's fields
        const { where } = Published.of(object);
        const columns = Object.keys(object.table[TABLE].columns);
        const read = new Set([...Published.columns(object), ...Object.keys(where ?? {})]);

        return {
            name: ObjectController.job(object, "publish"),
            key: "scope",
            result: "rows",
            all: { table: object.table, column: "scope" },
            reads: [{ table: object.table, fields: columns.filter((name) => read.has(name)) }],
            project: async (scope) => Published.push(store, object, scope),
        };
    },

    /** Push a scope's objects past the target's position up to the store's position now. */
    async push(store: ObjectStore, object: ObjectType, scope: string): Promise<void> {
        // subscribe the target to the scope's published rows
        const remote = present(store.subscriber?.remote, "the remote of a publishing store");
        const { where } = Published.of(object);
        const query = {
            object: object.name,
            package: object.package.id,
            ...(where === undefined ? {} : { where }),
        };
        const subscription: Subscription = {
            name: ObjectController.job(object, "publish"),
            publication: QUERIES_PUBLICATION,
            scope,
            target: await Published.target(store, object, scope),
            parameters: { queries: schema.json().parse({ [object.name]: query }) },
            revision: await store.database.log.position(),
        };

        // read the target's position as the store's principal, then the pages after it
        const signer = Caller.of(store.principal);
        const { position } = await remote.apply(subscription, [], signer);
        const pages: Page[] = [];
        const reading = new AbortController();
        try {
            for await (const page of store.source.pages(subscription, position, reading.signal)) {
                const changes = page.changes.map((change) => Published.conceal(object, change));
                pages.push({ ...page, changes });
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
