import { defineKind, ModuleMetadata, PackageVersion } from "@destack/package";
import { type Declaration, DeclarationReference } from "@destack/package/declare";
import { type JsonObject, JsonValue, schema } from "@destack/schema";
import { RecordKey, type RecordType } from "../record/record.ts";

/** One entry a collection lists. */
export const Entry = schema.object({
    /** The record of the entry's shape. */
    record: DeclarationReference,
    /** The key at the provider, the same for as long as the entry exists. */
    key: schema.string().min(1),
    /** The entry it is in, null in the followed thing itself. */
    parent: RecordKey.nullable(),
    /** The values. */
    values: schema.jsonObject(),
});
/** One entry a collection lists. */
export type Entry = schema.Infer<typeof Entry>;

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
    /** Where the next listing goes on, null to list everything again. */
    cursor: schema.string().nullable(),
    /** Whether more entries follow now. */
    hasMore: schema.boolean(),
    /** The milliseconds the provider asks to wait before the next listing, null for no wish. */
    interval: schema.number().int().positive().nullable(),
});
/** The result of a collection's list. */
export type Listing = schema.Infer<typeof Listing>;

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

/** The methods of a collection as manifests describe them. */
const CollectionMethods = schema.object({
    /** List what changed since a cursor. */
    list: schema.object({}),
});

/** The function by which a collection's code reaches its provider. */
export const FETCH = "fetch";

/** A request a collection's code sends to its provider. */
export const ProviderRequest = schema.object({
    /** The address. */
    url: schema.string().min(1),
    /** The headers. */
    headers: schema.record(schema.string(), schema.string()).exactOptional(),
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

/** The code of a collection's methods. */
export interface CollectionHandler {
    /** List what changed since a cursor. */
    readonly list: (input: ListInput, context: CollectionContext) => Promise<Listing>;
}

/** A method of a collection as its module exports it. */
export type CollectionExport = (
    input: JsonValue,
    call: (name: string, input: JsonObject) => Promise<JsonValue>,
) => Promise<JsonValue>;

/** A collection as manifests describe it. */
export const CollectionDescription = schema.object({
    /** The declaring package. */
    package: PackageVersion,
    /** The name, unique in its package. */
    name: schema.string().min(1),
    /** The record of its entries. */
    record: DeclarationReference,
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
    handle(methods: CollectionHandler): { readonly list: CollectionExport } {
        return {
            // let it reach its provider through the server that calls it
            list: async (input, call) => {
                const listing = await methods.list(ListInput.parse(input), {
                    fetch: async (url, request = {}) =>
                        ProviderResponse.parse(await call(FETCH, { url, ...request })),
                });

                return JsonValue.of(Listing.parse(listing));
            },
        };
    }

    /** Describe an entry of the collection, refusing values of another shape. */
    entry(key: string, values: schema.Infer<Values>, parent: RecordKey | null = null): Entry {
        const read = JsonValue.object(this.record.values.parse(values));

        return { record: this.record.reference, key, parent, values: read };
    }
}

/** The methods a collection may have. */
const METHODS = {
    /** List what changed since a cursor. */
    list: () => ({}),
};

/** Declare one kind of entry at a provider. */
export function defineCollection<Values extends schema.Schema>(
    definition: {
        /** The name, unique in its package. */
        readonly name: string;
        /** The record of its entries. */
        readonly record: RecordType<Values>;
    },
    methods: (method: typeof METHODS) => schema.Infer<typeof CollectionMethods>,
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
            methods: methods(METHODS),
        }),
    );
}
