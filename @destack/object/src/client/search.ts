import type { JsonCondition } from "@destack/db";
import type { JsonObject } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import type { ObjectType } from "../object/object.ts";

/** What a search looks for. */
export interface SearchOptions {
    /** The searchable types whose objects it finds. */
    readonly types: readonly ObjectType[];
    /** The most objects it finds. */
    readonly limit: number;
    /** The condition the objects meet, any by default. */
    readonly where?: JsonCondition;
    /** What becomes of a text that finds nothing, kept as it is by default. */
    readonly typos?: "correct" | "keep";
}

/** What a search finds. */
export interface SearchResult {
    /** The text it found them by: the one given, else what that most likely meant. */
    readonly text: string;
    /** Whether that is another text than the one given. */
    readonly isCorrected: boolean;
    /** The objects, the best and newest first. */
    readonly hits: readonly Hit[];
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
