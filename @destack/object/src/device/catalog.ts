import { defineTable, eq, inArray, json, text } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { Failure } from "@destack/error";
import { type JsonObject, JsonValue, present, schema, Version } from "@destack/schema";
import * as sync from "@destack/sync";
import type { TelemetryScope } from "@destack/telemetry";
import { ObjectError } from "../error/error.ts";
import { ObjectDescription, ObjectTypePool } from "../object/description.ts";
import type { ObjectType } from "../object/object.ts";
import { RelationGraph } from "../query/query.ts";
import { shapeFollower } from "../replica/follower.ts";
import {
    DURABLE_PUBLICATION,
    DurableParameters,
    EPHEMERAL_PUBLICATION,
    EphemeralParameters,
    EXTERNAL_PUBLICATION,
    ObjectQueryInput,
} from "../replica/replica.ts";
import { replicaRequest } from "../replica/request.ts";

/** An object type a device declared at runtime, which it declares again on opening. */
export const typeDeclaration = defineTable("type_declaration", {
    /** The scope of the client that declared it. */
    scope: text("scope").primaryKey(),
    /** The type's reference key. */
    key: text("key").primaryKey(),
    /** The type's description in its build's format. */
    description: json("description", schema.jsonObject()).notNull(),
});

/** The object types a device's clients know, stored for the device's next opening. */
export class DeviceCatalog {
    /** The known types with those the engine exports. */
    readonly pool: ObjectTypePool;
    /** The types the engine exports. */
    readonly #exported = ObjectTypePool.of([]);
    /** Extracted references per object type. */
    readonly #typeReferences = new WeakMap<ObjectType, readonly sync.ObjectTypeReference[]>();
    /** The device's database. */
    readonly #database: DatabaseConnection;
    /** The device's log. */
    readonly #instruments: TelemetryScope;

    /** Store a pool's types and their database. */
    private constructor(
        pool: ObjectTypePool,
        database: DatabaseConnection,
        instruments: TelemetryScope,
    ) {
        this.pool = pool;
        this.#database = database;
        this.#instruments = instruments;
    }

    /** Declare the stored types beside known ones, deleting a scope's types when one is invalid. */
    static async open(
        database: DatabaseConnection,
        known: readonly ObjectType[],
        instruments: TelemetryScope,
    ): Promise<DeviceCatalog> {
        // answer an empty catalog before the database has its stored type table
        if (!database.state.isApplied(typeDeclaration)) {
            return new DeviceCatalog(ObjectTypePool.of(known), database, instruments);
        }

        // read each scope's descriptions
        const rows = await database.snapshot().read(typeDeclaration).findMany({});
        const parsedByKey = new Map<
            string,
            { readonly raw: JsonObject; readonly description: ObjectDescription | undefined }
        >();
        const parsed = rows.map((row) => {
            // reuse an equal description across scopes
            const cached = parsedByKey.get(row.key);
            if (cached !== undefined && JsonValue.equals(cached.raw, row.description)) {
                return { ...row, description: cached.description };
            }

            // parse it once
            const description = ObjectDescription.safeParse(row.description).data;
            parsedByKey.set(row.key, { raw: row.description, description });

            return { ...row, description };
        });
        const scopes = Map.groupBy(parsed, (row) => row.scope);

        // take the latest release of each type
        const latest = new Map<string, ObjectDescription>();
        for (const { key, description } of parsed) {
            const other = latest.get(key)?.package.version;
            if (
                description !== undefined &&
                (other === undefined || Version.compare(description.package.version, other) > 0)
            ) {
                latest.set(key, description);
            }
        }

        // declare each scope's types
        const invalid = new Map<string, Error>();
        const pool = ObjectTypePool.of(known);
        for (const [scope, declared] of scopes) {
            const refused = DeviceCatalog.#declareStored(pool, declared, latest);
            if (refused !== undefined) {
                invalid.set(scope, refused);
            }
        }

        // refuse a scope's types that count a type without a description
        const catalog = new DeviceCatalog(pool, database, instruments);
        for (const [scope, declared] of scopes) {
            if (invalid.has(scope)) {
                continue;
            }
            const types = declared.flatMap(({ key }) => pool.objects.get(key) ?? []);
            const counting = types.filter((type) => RelationGraph.counted(type).length > 0);
            const [missing] = counting.length === 0 ? [] : catalog.#references(counting).missing;
            if (missing !== undefined) {
                invalid.set(
                    scope,
                    ObjectError.of(
                        "DECLARATION_INVALID",
                        `stored types are invalid: '${missing}' is not stored with them`,
                    ),
                );
            }
        }
        if (invalid.size === 0) {
            return catalog;
        }

        // delete the invalid scopes' types with their follows, which their homes describe again
        const deleted = [...invalid.keys()];
        await database.transaction(async (transaction) => {
            await transaction
                .delete(typeDeclaration)
                .where(inArray(typeDeclaration.scope, deleted));
            await transaction.delete(shapeFollower).where(inArray(shapeFollower.scope, deleted));
            await transaction.delete(replicaRequest).where(inArray(replicaRequest.scope, deleted));
        });
        for (const [scope, error] of invalid) {
            instruments.log.warn("destack.client.undeclared", {
                "destack.scope.id": scope,
                "destack.object.types": (scopes.get(scope) ?? []).map((row) => row.key),
                ...Failure.attributes(Failure.of(error)),
            });
        }

        return await DeviceCatalog.open(database, known, instruments);
    }

    /** Declare one scope's stored types a pool lacks, returning why one is invalid. */
    static #declareStored(
        pool: ObjectTypePool,
        rows: readonly {
            readonly key: string;
            readonly description?: ObjectDescription | undefined;
        }[],
        latest: ReadonlyMap<string, ObjectDescription>,
    ): Error | undefined {
        // refuse an unknown format
        const other = rows.find((row) => row.description === undefined);
        if (other !== undefined) {
            return ObjectError.of(
                "DECLARATION_INVALID",
                `stored type '${other.key}' is invalid: its format must be a known one`,
            );
        }

        // refuse a reference to a type without a description
        const descriptions = rows
            .filter((row) => !pool.objects.has(row.key))
            .map((row) => present(latest.get(row.key), `the description of ${row.key}`));
        const [missing] = pool.missing(descriptions);
        if (missing !== undefined) {
            return ObjectError.of(
                "DECLARATION_INVALID",
                `stored type '${sync.ObjectTypeReference.key(missing)}' is invalid: a type refers to it, so it must be stored too`,
            );
        }

        // declare them, returning the refusal of an invalid one
        try {
            pool.declare(descriptions);

            return undefined;
        } catch (error) {
            if (
                ObjectError.is(error, "DECLARATION_INVALID") ||
                ObjectError.is(error, "DECLARATION_UNSUPPORTED")
            ) {
                return error;
            }
            throw error;
        }
    }

    /** Declare described types. */
    declare(descriptions: readonly ObjectDescription[]): ObjectType[] {
        // leave the pool as it is without any
        if (descriptions.length === 0) {
            return [];
        }

        return this.pool.declare(descriptions);
    }

    /** Copy the catalog, to declare types that its database does not have yet. */
    copy(): DeviceCatalog {
        const { objects, policies } = this.pool;
        const pool = ObjectTypePool.of([...objects.values(), ...policies.values()]);

        return new DeviceCatalog(pool, this.#database, this.#instruments);
    }

    /** Add declared types, in place of those of the same references. */
    add(types: readonly ObjectType[]): void {
        for (const type of types) {
            this.pool.add(type);
        }
    }

    /** List some types with those they refer to and those their rollups read. */
    withReferences(types: readonly ObjectType[]): ObjectType[] {
        return this.#references(types).listed;
    }

    /** Resolve the types a client lacks from the pool and new descriptions, with references. */
    resolve(
        known: readonly ObjectType[],
        types: readonly sync.ObjectTypeReference[],
        described: readonly ObjectDescription[] = [],
    ): ObjectType[] {
        // take the types the client lacks
        const knownKeys = new Set(
            known.map((object) => sync.ObjectTypeReference.key(object.typeReference)),
        );
        const lacking = types.filter(
            (reference) => !knownKeys.has(sync.ObjectTypeReference.key(reference)),
        );
        if (lacking.length === 0) {
            return [];
        }

        // declare the described types the pool lacks
        const { objects } = this.pool;
        this.declare(described.filter((each) => !objects.has(ObjectDescription.key(each))));

        // list the requested and described types with their references
        const keys = new Set([
            ...lacking.map((reference) => sync.ObjectTypeReference.key(reference)),
            ...described.map((each) => ObjectDescription.key(each)),
        ]);
        const declared = [...keys]
            .filter((key) => !knownKeys.has(key))
            .map((key) => present(objects.get(key), `the type ${key}`));

        return this.withReferences(declared).filter(
            (type) => declared.includes(type) || !known.some((each) => each.same(type)),
        );
    }

    /** List the keys of some types without those that refer to or read a type the catalog lacks. */
    complete(keys: readonly string[]): string[] {
        // walk them together, then each alone once a reference is missing
        const { objects } = this.pool;
        const known = keys.flatMap((key) => objects.get(key) ?? []);
        const isComplete = (types: readonly ObjectType[]) => {
            const { missing, unread } = this.#references(types);

            return missing.length === 0 && unread.length === 0;
        };
        const complete = isComplete(known) ? known : known.filter((type) => isComplete([type]));

        return complete.map((type) => sync.ObjectTypeReference.key(type.typeReference));
    }

    /** List some types with the types they read, those the catalog has in its release. */
    withRead(types: readonly ObjectType[]): ObjectType[] {
        const { objects } = this.pool;
        const released = types.map(
            (type) => objects.get(sync.ObjectTypeReference.key(type.typeReference)) ?? type,
        );

        return new RelationGraph([...objects.values()]).withRead(released);
    }

    /** List the types among some with a layout that reads a type the catalog lacks. */
    incomplete(types: readonly ObjectType[]): ObjectType[] {
        const graph = new RelationGraph([...this.pool.objects.values()]);

        return types.filter((type) =>
            RelationGraph.followed(type).some((via) => graph.find(type, via) === undefined),
        );
    }

    /** List the types a scope's clients declared, by reference. */
    async stored(scope: string): Promise<sync.ObjectTypeReference[]> {
        const rows = await this.#database
            .select({ key: typeDeclaration.key })
            .from(typeDeclaration)
            .where(eq(typeDeclaration.scope, scope));

        return rows.map(
            ({ key }) => present(this.pool.objects.get(key), `the type ${key}`).typeReference,
        );
    }

    /** Store types a scope's client declared and those they refer to. */
    async store(
        transaction: DatabaseConnection,
        scope: string,
        declared: readonly ObjectType[],
    ): Promise<void> {
        // write nothing for a client that lacks none
        if (declared.length === 0) {
            return;
        }

        // take the types they refer to, refusing a missing one
        const { listed, missing } = this.#references(declared);
        const [first] = missing;
        if (first !== undefined) {
            throw new TypeError(`type '${first}' is missing`);
        }

        // read the stored ones
        const stored = await transaction
            .select()
            .from(typeDeclaration)
            .where(eq(typeDeclaration.scope, scope));
        const byKey = new Map(stored.map(({ key, description }) => [key, description]));

        // write the new and changed ones
        const rows = listed.map((type) => {
            const description = ObjectDescription.of(type);

            return { scope, key: ObjectDescription.key(description), description };
        });
        const changed = rows.filter(({ key, description }) => {
            const before = byKey.get(key);

            return before === undefined || !JsonValue.equals(before, description);
        });
        for (const row of changed) {
            await transaction
                .insert(typeDeclaration)
                .values(row)
                .onConflictDoUpdate({
                    target: [typeDeclaration.scope, typeDeclaration.key],
                    set: row,
                });
        }
    }

    /** List the types with stored changes, queries or rows beside some served ones. */
    async list(served: readonly ObjectType[]): Promise<{
        readonly types: readonly ObjectType[];
        readonly live: Map<string, readonly sync.ObjectTypeReference[]>;
    }> {
        // answer nothing before the database has its stored tables
        if (
            ![typeDeclaration, sync.mutation, sync.replica].every((table) =>
                this.#database.state.isApplied(table),
            )
        ) {
            return { types: [], live: new Map() };
        }

        // read the types the queued and refused changes call, and those each scope queries
        const view = this.#database.snapshot();
        const mutations = await view.read(sync.mutation).findMany({});
        const callKeys = mutations.flatMap(({ calls }) =>
            calls.map(({ type }) => sync.ObjectTypeReference.key(type)),
        );
        const queryKeys = await DeviceCatalog.#queryKeys(view);

        // list the stored types with a change, query or row
        const { keys: live, byScope } = await this.#live(view, new Set(callKeys), queryKeys);

        // take the ones not served
        const servedKeys = new Set(served.flatMap((type) => DeviceCatalog.#keys(type)));
        const byKey = new Map(
            [...this.pool.objects.values()].flatMap((type) =>
                DeviceCatalog.#keys(type).map((key) => [key, type] as const),
            ),
        );
        const allKeys = [...callKeys, ...queryKeys.map(({ key }) => key), ...live];
        const extraKeys = [...new Set(allKeys)].filter((key) => !servedKeys.has(key));

        // read each with the types it refers to or counts, leaving out one that lacks any
        const missing = new Map<string, readonly string[]>();
        const types: ObjectType[] = [];
        for (const key of extraKeys) {
            const type = byKey.get(key);
            const closure = type && this.#references([type]);
            if (closure === undefined || closure.missing.length > 0) {
                missing.set(key, closure?.missing ?? [key]);
            } else {
                types.push(...closure.listed);
            }
        }

        // report the types without a whole description
        if (missing.size > 0) {
            this.#instruments.log.warn("destack.client.undescribed", {
                "destack.object.types": [...missing.keys()],
                "destack.object.missing": [...new Set([...missing.values()].flat())],
            });
        }

        return {
            types: [...new Set(types)].filter((type) => !served.some((each) => each.same(type))),
            live: byScope,
        };
    }

    /** List the keys of the stored types in use, and their references by scope. */
    async #live(
        view: Snapshot,
        callKeys: ReadonlySet<string>,
        queryKeys: readonly { readonly scope: string; readonly key: string }[],
    ): Promise<{
        readonly keys: string[];
        readonly byScope: Map<string, readonly sync.ObjectTypeReference[]>;
    }> {
        // read each scope's stored types and replicated tables
        const stored = await this.#database
            .select({ scope: typeDeclaration.scope, key: typeDeclaration.key })
            .from(typeDeclaration);
        const replicas = await view.read(sync.replica).findMany({});
        const keys: string[] = [];
        const byScope = new Map<string, readonly sync.ObjectTypeReference[]>();
        for (const [scope, rows] of Map.groupBy(stored, (row) => row.scope)) {
            // take the types its queries, the changes and its rows need, with their packages' types
            const queries = new Set(
                queryKeys.filter((query) => query.scope === scope).map(({ key }) => key),
            );
            const tables = new Set(
                replicas.filter((row) => row.scope === scope).flatMap((row) => row.tables),
            );
            const types = rows
                .map(({ key }) => present(this.pool.objects.get(key), `the type ${key}`))
                .filter(
                    (type) =>
                        DeviceCatalog.#keys(type).some(
                            (key) => queries.has(key) || callKeys.has(key),
                        ) || tables.has(type.sqlName),
                );
            const { listed } = this.#references(types);
            const liveKeys = new Set(
                listed.map((type) => sync.ObjectTypeReference.key(type.typeReference)),
            );

            // record and log the live and idle types
            const current = rows.filter(({ key }) => liveKeys.has(key)).map(({ key }) => key);
            const idle = rows.filter(({ key }) => !liveKeys.has(key)).map(({ key }) => key);
            byScope.set(
                scope,
                current.map(
                    (key) => present(this.pool.objects.get(key), `the type ${key}`).typeReference,
                ),
            );
            keys.push(...current);
            this.#instruments.log.debug("destack.client.redeclared", {
                "destack.scope.id": scope,
                "destack.object.types": current,
                "destack.object.idle": idle,
            });
        }

        return { keys, byScope };
    }

    /**
     * Walk some types and every type they refer to or read.
     *
     * A type is missing when a definition or a rollup needs it, and unread when only a layout does.
     */
    #references(types: readonly ObjectType[]): {
        readonly listed: ObjectType[];
        readonly missing: string[];
        readonly unread: string[];
    } {
        // walk the references of each definition beyond the exported types
        const listed = new Map<string, ObjectType>();
        const missing = new Set<string>();
        const unread = new Set<string>();
        const pending = [...types];
        let graph: RelationGraph | undefined;
        for (let type = pending.pop(); type !== undefined; type = pending.pop()) {
            const key = sync.ObjectTypeReference.key(type.typeReference);
            if (listed.has(key)) {
                continue;
            }
            listed.set(key, type);

            // take each type it refers to
            let references = this.#typeReferences.get(type);
            if (references === undefined) {
                references = this.#exported.references(ObjectDescription.definition(type));
                this.#typeReferences.set(type, references);
            }
            for (const reference of references) {
                const target = sync.ObjectTypeReference.key(reference);
                const referenced = this.pool.objects.get(target);
                if (referenced === undefined) {
                    missing.add(target);
                } else {
                    pending.push(referenced);
                }
            }

            // take each type its rollups and layouts read
            const relations = [
                ...RelationGraph.counted(type).map((via) => ({ via, absent: missing })),
                ...RelationGraph.followed(type).map((via) => ({ via, absent: unread })),
            ];
            if (relations.length > 0) {
                graph ??= new RelationGraph([...this.pool.objects.values()]);
                for (const { via, absent } of relations) {
                    const related = graph.find(type, via)?.object;
                    if (related === undefined) {
                        absent.add(`${key}.${via}`);
                    } else {
                        pending.push(related);
                    }
                }
            }
        }

        return { listed: [...listed.values()], missing: [...missing], unread: [...unread] };
    }

    /** List the keys of the types each scope's followers, requests and replicas query. */
    static async #queryKeys(
        view: Snapshot,
    ): Promise<{ readonly scope: string; readonly key: string }[]> {
        // read the queries of each scope
        const followers = await view.read(shapeFollower).findMany({});
        const requests = await view.read(replicaRequest).findMany({});
        const subscriptions = await view.read(sync.replicaSubscription).findMany({});
        const queries = [
            ...followers.map(({ scope, queries: list }) => ({
                scope,
                queries: schema.array(ObjectQueryInput).parse(JSON.parse(list)),
            })),
            ...requests.map(({ scope, subscription: { publication, parameters } }) => ({
                scope,
                queries: DeviceCatalog.#namedQueries(publication, parameters),
            })),
            ...subscriptions.map(({ scope, publication, parameters }) => ({
                scope,
                queries: DeviceCatalog.#namedQueries(publication, parameters),
            })),
        ];

        return queries.flatMap(({ scope, queries: list }) =>
            list.map(({ package: packageId, object }) => ({
                scope,
                key: sync.ObjectTypeReference.key({ packageId, type: object }),
            })),
        );
    }

    /** Read the named queries of a replica's parameters, none for a publication without them. */
    static #namedQueries(publication: string, parameters: JsonObject): readonly ObjectQueryInput[] {
        // read the queries of the durable and external publications
        if (publication === DURABLE_PUBLICATION || publication === EXTERNAL_PUBLICATION) {
            return Object.values(DurableParameters.parse(parameters).queries ?? {});
        }
        // read the ephemeral ones
        else if (publication === EPHEMERAL_PUBLICATION) {
            return Object.values(EphemeralParameters.parse(parameters).queries ?? {});
        }
        // read none for the others
        else {
            return [];
        }
    }

    /** List a type's keys: its reference's, and the one of its queries. */
    static #keys({ typeReference, package: { id }, name }: ObjectType): readonly string[] {
        return [
            sync.ObjectTypeReference.key(typeReference),
            sync.ObjectTypeReference.key({ packageId: id, type: name }),
        ];
    }
}
