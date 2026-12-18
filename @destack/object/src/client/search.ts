import type { JsonCondition } from "@destack/db";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import type { ObjectType } from "../object/object.ts";
import { TextSpan } from "../sequence/mark.ts";

/** Context signals that float matching hits higher in ranking. */
export const SearchBoost = schema.object({
    /** Boost objects declared by this package, such as the active app. */
    packageId: PackageId.exactOptional(),
    /** Boost objects directly under this parent object identifier. */
    parent: schema.string().min(1).exactOptional(),
});
/** Context signals that float matching hits higher. */
export type SearchBoost = schema.Infer<typeof SearchBoost>;

/** What a search looks for. */
export interface SearchOptions {
    /** The types to find, or every one the scope searches when omitted. */
    readonly types?: readonly ObjectType[];
    /** The most objects it finds. */
    readonly limit: number;
    /** The condition the objects meet, any by default. */
    readonly where?: JsonCondition;
    /** What becomes of a text that finds nothing, kept as it is by default. */
    readonly typos?: "correct" | "keep";
    /** Filter to objects created or owned by one subject identifier. */
    readonly creator?: string;
    /** Filter to objects directly under one parent object identifier. */
    readonly parent?: string;
    /** Filter to objects updated at or after this epoch millisecond timestamp. */
    readonly updatedAfter?: number;
    /** Filter to objects updated at or before this epoch millisecond timestamp. */
    readonly updatedBefore?: number;
    /** Whether to include archived objects, false by default. */
    readonly includeArchived?: boolean;
    /** Whether to include trashed objects, false by default. */
    readonly includeDeleted?: boolean;
    /** Whether to compute facet counts over matched hits, false by default. */
    readonly facets?: boolean;
    /** Context signals that boost matching hits in ranking. */
    readonly boost?: SearchBoost;
    /** Milliseconds to wait before issuing the remote search. */
    readonly remoteDelay?: number;
}

/** The options that read only the presentation. */
const PRESENTED: ReadonlySet<string> = new Set<keyof SearchOptions>([
    "types",
    "limit",
    "typos",
    "facets",
    "boost",
    "remoteDelay",
]);

/** The options that exclude objects when false, their default. */
const EXCLUDING: ReadonlySet<string> = new Set<keyof SearchOptions>([
    "includeArchived",
    "includeDeleted",
]);

/** The options of a search. */
export const SearchOptions = {
    /** Report whether options filter beyond the presentation. */
    isFiltered(options: SearchOptions): boolean {
        return Object.entries(options).some(
            ([key, value]) =>
                value !== undefined &&
                !PRESENTED.has(key) &&
                !(EXCLUDING.has(key) && value === false),
        );
    },
};

/** A search as its home runs it: a scope, a text and the options, each type by reference. */
const searchRequest = schema.object({
    /** The scope to search in. */
    scope: schema.string().min(1),
    /** The text to find, empty for recently updated objects. */
    text: schema.string(),
    /** The types to find, or every one the scope searches when omitted. */
    types: schema.array(ObjectTypeReference).exactOptional(),
    /** The most objects it finds. */
    limit: schema.number().int().min(1).max(200),
    /** What becomes of a text that finds nothing, kept as it is by default. */
    typos: schema.enum(["correct", "keep"]).exactOptional(),
    /** Filter to objects created or owned by one subject identifier. */
    creator: schema.string().min(1).exactOptional(),
    /** Filter to objects directly under one parent object identifier. */
    parent: schema.string().min(1).exactOptional(),
    /** Filter to objects updated at or after this epoch millisecond timestamp. */
    updatedAfter: schema.number().int().exactOptional(),
    /** Filter to objects updated at or before this epoch millisecond timestamp. */
    updatedBefore: schema.number().int().exactOptional(),
    /** Whether to include archived objects, false by default. */
    includeArchived: schema.boolean().exactOptional(),
    /** Whether to include trashed objects, false by default. */
    includeDeleted: schema.boolean().exactOptional(),
    /** Whether to compute facet counts over matched hits, false by default. */
    facets: schema.boolean().exactOptional(),
    /** Context signals that boost matching hits in ranking. */
    boost: SearchBoost.exactOptional(),
});
/** A search as its home runs it. */
export type SearchRequest = schema.Infer<typeof searchRequest>;

/** A search as its home runs it, and how a replica asks it. */
export const SearchRequest = Object.assign(searchRequest, {
    /** Ask a scope's home to search a text, each type by reference, without a condition. */
    of(scope: string, text: string, options: SearchOptions): SearchRequest {
        const { types, where: _where, remoteDelay: _remoteDelay, ...rest } = options;

        return {
            scope,
            text,
            ...rest,
            ...(types === undefined ? {} : { types: types.map((type) => type.typeReference) }),
        };
    },

    /** Read a request's options, each of its types among some served ones. */
    options(request: SearchRequest, objects: readonly ObjectType[]): SearchOptions {
        // read every type when the request names none, else the served ones it names
        const { scope: _scope, text: _text, types, ...options } = request;
        if (types === undefined) {
            return options;
        }
        const served = objects.filter((object) =>
            types.some((reference) => object.isTypeOf(reference)),
        );

        return { ...options, types: served };
    },
});

/** Facet counts grouped by dimension name and value. */
export type SearchFacets = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** An object a search finds: its row, or its presentation where the caller only describes it. */
export const Hit = schema.object({
    /** The object. */
    reference: ObjectReference,
    /** The object's row, which shows its title and icon. */
    row: schema.jsonObject(),
    /** How relevant it is, as `Search.relevance` scores it. */
    relevance: schema.number(),
    /** The passage of its long text the search matched, with its inline nodes, absent for none. */
    excerpt: schema.array(TextSpan).exactOptional(),
});
/** An object a search finds. */
export type Hit = schema.Infer<typeof Hit>;

/** What a search finds. */
export const SearchResult = schema.object({
    /** The text it found them by: the one given, else what that most likely meant. */
    text: schema.string(),
    /** Whether that is another text than the one given. */
    isCorrected: schema.boolean(),
    /** The objects, the best and newest first. */
    hits: schema.array(Hit),
    /** Facet counts by dimension and value when requested via `facets: true`. */
    facets: schema
        .record(schema.string(), schema.record(schema.string(), schema.number()))
        .exactOptional(),
});
/** What a search finds. */
export type SearchResult = schema.Infer<typeof SearchResult>;
