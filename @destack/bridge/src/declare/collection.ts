import { defineKind, ModuleMetadata, PackageVersion } from "@destack/package";
import { type Declaration, DeclarationReference } from "@destack/package/declare";
import { Duration, type JsonObject, JsonValue, schema } from "@destack/schema";
import { RecordKey, type RecordType } from "../record/record.ts";

/** One entry a collection lists. */
export const Entry = schema.object({
    /** The record of the entry's shape. */
    record: DeclarationReference,
    /** The key at the provider, the same for as long as the entry exists. */
    key: schema.string().min(1),
    /** The entry it is in, null in the followed thing itself. */
    parent: RecordKey.nullable(),
    /** The values, an empty one as such, since a value that is left out counts as not said. */
    values: schema.jsonObject(),
    /** The provider's version of the entry, such as an etag, null without one. */
    version: schema.string().min(1).nullable(),
    /** The values that the person may change on it, null for all that the collection updates. */
    fields: schema.array(schema.string().min(1)).nullable(),
    /** Whether the person may remove it, where the collection removes entries. */
    isRemovable: schema.boolean(),
});
/** One entry a collection lists. */
export type Entry = schema.Infer<typeof Entry>;

/** An entry that could not be taken over. */
export const Refusal = schema.object({
    /** The entry as people know it, empty without a title. */
    title: schema.string(),
    /** Why it was not taken. */
    reason: schema.string().min(1),
});
/** An entry that could not be taken over. */
export type Refusal = schema.Infer<typeof Refusal>;

/** The result of a collection's list. */
export const Listing = schema.object({
    /** The values of the followed thing itself, null for none. */
    root: schema.jsonObject().nullable(),
    /** The entries that are new or changed since the cursor. */
    changed: schema.array(Entry),
    /**
     * The keys of deleted entries, or what a listing without them says about deletions.
     *
     * After "unseen" the entries that no page has are gone, as the listing is complete.
     * After "unknown" none are, as the provider does not say, so their objects stay until a person
     *  deletes them.
     */
    gone: schema.union([schema.array(schema.string().min(1)), schema.enum(["unseen", "unknown"])]),
    /** The entries that no record can describe, which a person is told of. */
    refused: schema.array(Refusal),
    /** Where the next listing goes on, null to list everything again. */
    cursor: schema.string().nullable(),
    /** Whether more entries follow now. */
    hasMore: schema.boolean(),
    /** The milliseconds the provider asks to wait before the next listing, null for no wish. */
    interval: schema.number().int().positive().nullable(),
});
/** The result of a collection's list. */
export type Listing = schema.Infer<typeof Listing>;

/** What a provider answers to any request while it takes no more of them. */
export const Busy = schema.object({ kind: schema.literal("busy") });
/** What a provider answers while it takes no more requests. */
export type Busy = schema.Infer<typeof Busy>;

/** The input of a collection's list. */
export const ListInput = schema.object({
    /** The address of the followed thing. */
    address: schema.string().min(1),
    /** Where the listing goes on, null to list everything. */
    cursor: schema.string().nullable(),
    /** The values of the object the followed thing fills, such as a calendar's time zone. */
    values: schema.jsonObject(),
});
/** The input of a collection's list. */
export type ListInput = schema.Infer<typeof ListInput>;

/** The input of a collection's create. */
export const CreateInput = schema.object({
    /** The address of the followed thing. */
    address: schema.string().min(1),
    /** The key of the new entry: a digest in lowercase hexadecimal, the same at each try. */
    key: schema.string().min(1),
    /** The entry it is in, null in the followed thing itself. */
    parent: RecordKey.nullable(),
    /** The values. */
    values: schema.jsonObject(),
});
/** The input of a collection's create. */
export type CreateInput = schema.Infer<typeof CreateInput>;

/** The input of a collection's update. */
export const UpdateInput = schema.object({
    /** The address of the followed thing. */
    address: schema.string().min(1),
    /** The entry's key. */
    key: schema.string().min(1),
    /** The new values, those that changed here alone. */
    values: schema.jsonObject(),
    /** The version they change, which the provider must still have, null without one. */
    version: schema.string().min(1).nullable(),
});
/** The input of a collection's update. */
export type UpdateInput = schema.Infer<typeof UpdateInput>;

/** The input of a collection's remove. */
export const RemoveInput = UpdateInput.omit({ values: true });
/** The input of a collection's remove. */
export type RemoveInput = schema.Infer<typeof RemoveInput>;

/** What a provider answers to a write. */
export const Write = schema.discriminatedUnion("kind", [
    schema.object({
        /** It has the entry now, null once it is removed. */
        kind: schema.literal("written"),
        /** The entry. */
        entry: Entry.nullable(),
    }),
    schema.object({
        /** It has another version, or an entry of that key already. */
        kind: schema.literal("changed"),
    }),
    schema.object({
        /** It does not take the values. */
        kind: schema.literal("refused"),
        /** Why, as it says itself. */
        message: schema.string().min(1),
    }),
]);
/** What a provider answers to a write. */
export type Write = schema.Infer<typeof Write>;

/** The methods of a collection as manifests describe them. */
const CollectionMethods = schema.object({
    /** List what changed since a cursor. */
    list: schema.object({}),
    /** Create an entry under a key that the engine derives. */
    create: schema.object({}).exactOptional(),
    /** Change values of an entry. */
    update: schema
        .object({
            /** The values that the provider changes. */
            fields: schema.array(schema.string().min(1)).min(1),
        })
        .exactOptional(),
    /** Remove an entry. */
    remove: schema.object({}).exactOptional(),
});
/** The methods of a collection as manifests describe them. */
type CollectionMethods = schema.Infer<typeof CollectionMethods>;

/** The function by which a collection's code reaches its provider. */
export const FETCH = "fetch";

/** A request a collection's code sends to its provider. */
export const ProviderRequest = schema.object({
    /** The address. */
    url: schema.string().min(1),
    /** The HTTP method, GET by default. */
    method: schema.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).exactOptional(),
    /** The headers. */
    headers: schema.record(schema.string(), schema.string()).exactOptional(),
    /** The body as text. */
    body: schema.string().exactOptional(),
});
/** A request a collection's code sends to its provider. */
export type ProviderRequest = schema.Infer<typeof ProviderRequest>;

/** The response of a provider. */
export const ProviderResponse = schema.object({
    /** The HTTP status. */
    status: schema.number().int(),
    /** The headers, by lowercase name. */
    headers: schema.record(schema.string(), schema.string()),
    /** The body as text. */
    body: schema.string(),
});
/** The response of a provider. */
export type ProviderResponse = schema.Infer<typeof ProviderResponse>;

/** What a collection's code gets beside its input. */
export interface CollectionContext {
    /** Send a request to the provider, through the server and with its credential. */
    readonly fetch: (
        url: string,
        request?: Omit<ProviderRequest, "url">,
    ) => Promise<ProviderResponse>;
}

/** The code of a collection's methods, each answering "busy" where the provider has a limit. */
export interface CollectionHandler {
    /** List what changed since a cursor. */
    readonly list: (input: ListInput, context: CollectionContext) => Promise<Listing | Busy>;
    /** Create an entry, answering "changed" where the provider has one of that key. */
    readonly create?: (input: CreateInput, context: CollectionContext) => Promise<Write | Busy>;
    /** Change values of an entry, answering "changed" where the provider has another version. */
    readonly update?: (input: UpdateInput, context: CollectionContext) => Promise<Write | Busy>;
    /** Remove an entry, one that is gone already included. */
    readonly remove?: (input: RemoveInput, context: CollectionContext) => Promise<Write | Busy>;
}

/** A method of a collection as its module exports it. */
export type CollectionExport = (
    input: JsonValue,
    call: (name: string, input: JsonObject) => Promise<JsonValue>,
) => Promise<JsonValue>;

/** What a collection needs of a person's account at its provider. */
export const AccountNeed = schema.object({
    /** The issuer identifier of the server that people sign in at. */
    issuer: schema.url({ protocol: /^https$/u }),
    /** The API's base URL, below which the collection's requests go. */
    resource: schema.url({ protocol: /^https$/u }),
    /** The scopes its requests need. */
    scopes: schema.array(schema.string().min(1)).min(1),
});
/** What a collection needs of a person's account at its provider. */
export type AccountNeed = schema.Infer<typeof AccountNeed>;

/** A collection as manifests describe it. */
export const CollectionDescription = schema.object({
    /** The declaring package. */
    package: PackageVersion,
    /** The name, unique in its package. */
    name: schema.string().min(1),
    /** The record of its entries. */
    record: DeclarationReference,
    /** The account it reads with, null for public addresses. */
    account: AccountNeed.nullable(),
    /** The collection of the package whose entries it lists one of, null for an address. */
    of: schema.string().min(1).nullable(),
    /** The time between two listings, null for the one that suits a public file. */
    interval: Duration.nullable(),
    /** The methods it has. */
    methods: CollectionMethods,
});
/** A collection as manifests describe it. */
export type CollectionDescription = schema.Infer<typeof CollectionDescription>;

/** The kind of the collections that bridges declare. */
export const COLLECTION_KIND = defineKind({
    name: "collection",
    description: CollectionDescription,
});

/** One kind of entry at a provider. */
export class Collection<Values extends schema.Schema = schema.Schema> implements Declaration {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, unique in its package. */
    readonly name: string;
    /** The record of its entries. */
    readonly record: RecordType<Values>;
    /** The collection as manifests describe it. */
    readonly description: CollectionDescription;

    /** Create a collection of a record. */
    constructor(record: RecordType<Values>, description: CollectionDescription) {
        // take the declaration, and the record as its package declares it
        this.package = description.package;
        this.name = description.name;
        this.record = record;
        this.description = description;
    }

    /** Give the methods their code, in `<collection>.handler.ts` beside the collection. */
    handle(methods: CollectionHandler): CollectionExports {
        // require the code of what the collection declares, and no other
        const { name, description } = this;
        const refuse = () => Promise.reject(new TypeError(`'${name}' does not have the method`));
        for (const method of ["create", "update", "remove"] as const) {
            if ((description.methods[method] === undefined) !== (methods[method] === undefined)) {
                throw new TypeError(
                    `handler of '${name}' is invalid: '${method}' must be declared`,
                );
            }
        }

        // let each reach its provider through the server that calls it
        const { list, create = refuse, update = refuse, remove = refuse } = methods;

        return {
            list: exported(ListInput, Listing, list),
            create: exported(CreateInput, Write, create),
            update: exported(UpdateInput, Write, update),
            remove: exported(RemoveInput, Write, remove),
        };
    }

    /** Describe an entry of the collection, refusing values of another shape. */
    entry(
        key: string,
        values: schema.Infer<Values>,
        given: Partial<Pick<Entry, "parent" | "version" | "fields" | "isRemovable">> = {},
    ): Entry {
        const read = JsonValue.object(this.record.values.parse(values));

        return {
            record: this.record.reference,
            key,
            parent: null,
            version: null,
            fields: null,
            isRemovable: true,
            ...given,
            values: read,
        };
    }
}

/** The code of a collection as its module exports it. */
type CollectionExports = Readonly<Record<keyof CollectionMethods, CollectionExport>>;

/** Export a method that takes and answers JSON, and reaches its provider through its caller. */
function exported<Input extends schema.Schema, Output extends schema.Schema>(
    input: Input,
    output: Output,
    method: (
        input: schema.Infer<Input>,
        context: CollectionContext,
    ) => Promise<schema.Infer<Output> | Busy>,
): CollectionExport {
    const answered = schema.union([output, Busy]);

    return async (given, call) => {
        const answer = await method(input.parse(given), {
            fetch: async (url, request = {}) =>
                ProviderResponse.parse(await call(FETCH, { url, ...request })),
        });

        return JsonValue.of(answered.parse(answer));
    };
}

/** The methods a collection may have. */
const METHODS = {
    /** List what changed since a cursor. */
    list: () => ({}),
    /** Create an entry. */
    create: () => ({}),
    /** Change some values of an entry. */
    update: (options: NonNullable<CollectionMethods["update"]>) => options,
    /** Remove an entry. */
    remove: () => ({}),
};

/** Declare one kind of entry at a provider. */
export function defineCollection<Values extends schema.Schema>(
    definition: {
        /** The name, unique in its package. */
        readonly name: string;
        /** The record of its entries. */
        readonly record: RecordType<Values>;
        /** The account it reads with, absent for public addresses. */
        readonly account?: AccountNeed;
        /** The collection whose entries it lists one of, such as the calendars for events. */
        readonly of?: Collection;
        /** The time between two listings, an hour by default. */
        readonly interval?: Duration;
    },
    methods: (method: typeof METHODS) => CollectionMethods,
    module?: ModuleMetadata,
): Collection<Values> {
    const owner = ModuleMetadata.require(module, "defineCollection").package;
    const { name, record } = definition;

    return new Collection(
        record,
        CollectionDescription.parse({
            package: owner,
            name,
            record: record.reference,
            account: definition.account ?? null,
            of: definition.of?.name ?? null,
            interval: definition.interval ?? null,
            methods: methods(METHODS),
        }),
    );
}
