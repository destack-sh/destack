import { eq, TABLE } from "@destack/db";
import type { Projection } from "@destack/db/database";
import { Identifier, present, type Uuid } from "@destack/schema";
import { type Call, ObjectTypeReference, RequestId, Scope } from "@destack/sync";
import { CallError } from "../error/call.ts";
import { Claim } from "../claim/claim.ts";
import { ObjectController } from "../object/controller.ts";
import type { ObjectType } from "../object/object.ts";
import type { ObjectStore } from "../server/store.ts";
import { type TraitBehavior, callableTrait } from "./trait.ts";

/** The visibility a listed object takes to be listed. */
const PUBLIC = "public";

/** Destack's listing namespace: the DNS namespace's UUIDv8 of listing.destack.app. */
const LISTING_NAMESPACE: Uuid = "9cd84d79-8dea-8660-99b7-c878d5fb7f95";

/** What a listing of a type's objects carries: the fields every machine replicates. */
export interface ListedDefinition {
    /** The fields a listing shows, each declared and read without a guard. */
    readonly fields: readonly string[];
}

/** Objects their home lists in the universe's directory while their visibility is public. */
const listedTrait: TraitBehavior<ListedDefinition> = {
    key: "listed",
    storages: ["durable"],
    options: (definition) => definition.listed,
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
    validate: (options, object) => Listed.require(object, options),
};

/** List the objects in the universe's directory while public, with some of their fields. */
export const listed = callableTrait("listed", listedTrait);

/** The listing of objects: which fields anyone reads, and the projection writing them. */
export const Listed = {
    /** Report whether a type lists its public objects. */
    is(object: ObjectType): boolean {
        return object.definition.listed !== undefined;
    },

    /** Read the fields a type's listings show. */
    fields(object: ObjectType): readonly string[] {
        return present(object.definition.listed, `the listing of '${object.name}'`).fields;
    },

    /** Refuse a listed type without a visibility, or listing a field it lacks or guards. */
    require(object: ObjectType, options: ListedDefinition): void {
        const guarded = new Set(object.guarded);
        const refused = options.fields.find(
            (name) => object.fields[name] === undefined || guarded.has(name),
        );
        if (object.fields["visibility"] === undefined) {
            throw new TypeError(`listed object '${object.name}' is invalid: it has no visibility`);
        } else if (refused !== undefined) {
            throw new TypeError(
                `listed object '${object.name}' is invalid: it lists '${refused}', which it lacks or guards`,
            );
        }
    },

    /** Project each object of a listed type into the universe's directory while it is public. */
    projection(store: ObjectStore, object: ObjectType): Projection {
        const fields = Listed.fields(object);

        return {
            name: ObjectController.job(object, "list"),
            key: "id",
            result: "process",
            all: { table: object.table, column: "id" },
            // project again once a listed field or the visibility changes
            reads: [{ table: object.table, fields: [...fields, "visibility"] }],
            project: async (key) => project(store, object, fields, key),
        };
    },
};

/** Record an object's listing while it is public, else withdraw it. */
async function project(
    store: ObjectStore,
    object: ObjectType,
    fields: readonly string[],
    key: string,
): Promise<void> {
    // list through the universe's directory, as the store's principal, under the object's listing identifier
    const directory = present(store.directory, "the universe's directory");
    const listing = present(directory.listing, "the directory's listing type");
    const home = present(directory.home, "the directory's store");
    const objectType = ObjectTypeReference.key(object.typeReference);
    const { crypto } = store.environment;
    const id = await Identifier.hash("listing", LISTING_NAMESPACE, `${objectType}/${key}`, crypto);
    const mutation = (call: Call) => ({ id: RequestId.create(store.environment), calls: [call] });

    // read the object
    const [row] = await store.database
        .select()
        .from(object.table)
        .where(eq(object.table[TABLE].column("id"), key));

    // record a public object's listed fields under its owning account, as the store's chain links it
    if (row !== undefined && row["visibility"] === PUBLIC) {
        const values = Object.fromEntries(fields.map((name) => [name, row[name]]));
        const account = await Scope.object(store.database.snapshot(), Claim.owning(object, row));
        await home.mutate(
            mutation(
                listing.call("create", {
                    ...listing.in(Scope.universe.id),
                    id,
                    account,
                    objectType,
                    objectId: key,
                    fields: values,
                }),
            ),
        );
    }
    // withdraw the listing of one gone or no longer public, which a missing listing already is
    else {
        await home
            .mutate(
                mutation(listing.call("delete", listing.target({ scope: Scope.universe.id, id }))),
            )
            .catch((error: unknown) => {
                if (CallError.of(error)?.code !== "NOT_FOUND") {
                    throw error;
                }
            });
    }
}
