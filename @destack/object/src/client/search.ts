import type { JsonCondition } from "@destack/db";
import { type JsonObject, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import type { ObjectType } from "../object/object.ts";

/** What a search looks for. */
export interface SearchOptions {
    /** The searchable types to find, or all indexed types when omitted. */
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
}

/** The options that narrow by presentation alone: what to find, of which types, how many. */
const PRESENTED: ReadonlySet<string> = new Set<keyof SearchOptions>([
    "types",
    "limit",
    "typos",
    "facets",
]);

/** The options that leave objects out when false, as they do by default. */
const EXCLUDING: ReadonlySet<string> = new Set<keyof SearchOptions>([
    "includeArchived",
    "includeDeleted",
]);

/** What a search looks for, and how it narrows beyond what it finds by. */
export const SearchOptions = {
    /** Report whether options narrow by more than text and types, any other option counting. */
    isFiltered(options: SearchOptions): boolean {
        return Object.entries(options).some(
            ([key, value]) =>
                value !== undefined &&
                !PRESENTED.has(key) &&
                !(EXCLUDING.has(key) && value === false),
        );
    },
};

/** Facet counts grouped by dimension name and value. */
export type SearchFacets = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** What a search finds. */
export interface SearchResult {
    /** The text it found them by: the one given, else what that most likely meant. */
    readonly text: string;
    /** Whether that is another text than the one given. */
    readonly isCorrected: boolean;
    /** The objects, the best and newest first. */
    readonly hits: readonly Hit[];
    /** Facet counts by dimension and value when requested via `facets: true`. */
    readonly facets?: SearchFacets;
}

/** An object a search finds. */
export interface Hit {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object. */
    readonly reference: ObjectReference;
    /** The object's row, which shows its title and icon. */
    readonly row: JsonObject;
    /** How relevant it is, as `Search.relevance` scores it. */
    readonly relevance: number;
    /** The passage of its long text the search matched, absent where none did. */
    readonly excerpt?: string;
}

/** What disclosing shows: the object whole where the caller reads it, else its presentation. */
export interface Disclosure {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object. */
    readonly reference: ObjectReference;
    /**
     * The record as the caller may see it, or its presentation alone.
     *
     * A whole record holds its columns without text chunks or rollups, unlike what `get` returns.
     */
    readonly row: JsonObject;
    /** Whether the caller reads the object or only describes it. */
    readonly access: "read" | "describe";
}

/** One disclosure as sent over the store wire protocol. */
export const EncodedDisclosure = schema.object({
    /** The object's reference. */
    reference: ObjectReference,
    /** The object's row, or its presentation's fields. */
    row: schema.jsonObject(),
    /** Whether the caller reads the object or only describes it. */
    access: schema.enum(["read", "describe"]),
});
/** One disclosure as sent over the store wire protocol. */
export type EncodedDisclosure = schema.Infer<typeof EncodedDisclosure>;

/** One search hit as sent over the store wire protocol. */
export const EncodedHit = schema.object({
    /** The matched object's reference. */
    reference: ObjectReference,
    /** The object's row, which shows its title and icon. */
    row: schema.jsonObject(),
    /** How relevant the hit is. */
    relevance: schema.number(),
    /** The passage of its text the search matched, absent where none did. */
    excerpt: schema.string().exactOptional(),
});
/** One search hit as sent over the store wire protocol. */
export type EncodedHit = schema.Infer<typeof EncodedHit>;

/** A search result as sent over the store wire protocol. */
export const EncodedSearchResult = schema.object({
    /** The text it found them by: the one given, else what that most likely meant. */
    text: schema.string(),
    /** Whether that is another text than the one given. */
    isCorrected: schema.boolean(),
    /** The matched hits, the best and newest first. */
    hits: schema.array(EncodedHit),
    /** Facet counts by dimension and value when requested. */
    facets: schema
        .record(schema.string(), schema.record(schema.string(), schema.number()))
        .exactOptional(),
});
/** A search result as sent over the store wire protocol. */
export type EncodedSearchResult = schema.Infer<typeof EncodedSearchResult>;
