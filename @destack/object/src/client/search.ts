import type { JsonCondition } from "@destack/db";
import { schema } from "@destack/schema";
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

/** The options that read only the presentation. */
const PRESENTED: ReadonlySet<string> = new Set<keyof SearchOptions>([
    "types",
    "limit",
    "typos",
    "facets",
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
    /** The passage of its long text the search matched, absent where none did. */
    excerpt: schema.string().exactOptional(),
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
