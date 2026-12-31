import { Condition, type JsonCondition, TABLE } from "@destack/db";
import { Identifier, JsonValue, schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import type { ObjectType } from "../object/object.ts";
import { PackageId } from "@destack/package";
import { TextSpan } from "../sequence/mark.ts";

/** The columns every object has in a search: its type's name and its app's package. */
const OBJECT_COLUMNS: ReadonlySet<string> = new Set(["type", "packageId"]);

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
    /** The permission the caller also has on each object, beside reading it. */
    readonly permission?: string;
    /** What becomes of a text that finds nothing, kept as it is by default. */
    readonly typos?: "correct" | "keep";
    /** Whether to include archived objects, false by default. */
    readonly includeArchived?: boolean;
    /** Whether to include trashed objects, false by default. */
    readonly includeDeleted?: boolean;
    /** Whether to compute facet counts over matched hits, false by default. */
    readonly facets?: boolean;
    /** Context signals that boost matching hits in ranking. */
    readonly boost?: SearchBoost;
    /** How the objects are ordered, the best match first by default. */
    readonly sort?: SearchSort;
}

/** How a search orders what it finds: the best match first, or the last edited first. */
export const SearchSort = schema.enum(["relevance", "edited"]);
/** How a search orders what it finds. */
export type SearchSort = schema.Infer<typeof SearchSort>;

/** The options that read only the presentation. */
const PRESENTED: ReadonlySet<string> = new Set<keyof SearchOptions>([
    "types",
    "limit",
    "typos",
    "facets",
    "boost",
    "sort",
]);

/** The most objects a search finds and counts, past which a person types another word. */
export const SEARCH_LIMIT = 500;

/** The options that exclude objects when false, their default. */
const EXCLUDING: ReadonlySet<string> = new Set<keyof SearchOptions>([
    "includeArchived",
    "includeDeleted",
]);

/** The options of a search. */
export const SearchOptions = {
    /** Narrow the types by a condition's type and app comparisons. */
    narrow(
        options: SearchOptions & { readonly types: readonly ObjectType[] },
    ): SearchOptions & { readonly types: readonly ObjectType[] } {
        // keep options without a condition
        const { where } = options;
        if (where === undefined) {
            return options;
        }

        // keep the types each comparison of an object column admits
        const { kept, compared } = split(where);
        const types = options.types.filter((type) =>
            compared.every(([column, entry]) =>
                admits(entry, column === "type" ? type.name : type.package.id),
            ),
        );
        const { where: _where, ...rest } = options;

        return { ...rest, types, ...(kept === undefined ? {} : { where: kept }) };
    },

    /** Split a condition into type and app comparisons and conditions on rows. */
    split(where: JsonCondition | undefined): ReturnType<typeof split> {
        return where === undefined ? { kept: undefined, compared: [] } : split(where);
    },

    /** Report whether a type has every field of the condition, and the permission. */
    covers(
        type: ObjectType,
        options: {
            readonly where?: JsonCondition | undefined;
            readonly permission?: string | undefined;
        },
    ): boolean {
        // look for each field among the type's fields, columns and attachments
        const { where = {}, permission } = options;
        const { columns } = type.table[TABLE];
        const attached = new Set(type.attachments.map(({ object }) => object.plural));
        const isComplete = [...fieldsOf(where)].every(
            (name) => name in type.fields || name in columns || attached.has(name),
        );

        return isComplete && (permission === undefined || type.permissions.includes(permission));
    },

    /** Compare two hits by the order of a search, the newest first among equal ones. */
    compare(options: Pick<SearchOptions, "sort">, one: Hit, other: Hit): number {
        // compare the relevance unless the last edit alone orders them, then the edits
        const relevance = options.sort === "edited" ? 0 : other.relevance - one.relevance;
        const edited = editedOf(other) - editedOf(one);

        // compare when they were created
        const [left, right] = [createdOf(one), createdOf(other)];
        const created = left === right ? 0 : left < right ? 1 : -1;

        return relevance || edited || created;
    },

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
    limit: schema.number().int().min(1).max(SEARCH_LIMIT),
    /** What becomes of a text that finds nothing, kept as it is by default. */
    typos: schema.enum(["correct", "keep"]).exactOptional(),
    /** The condition the objects meet, any by default. */
    where: Condition.schema.exactOptional(),
    /** The permission the caller also has on each object, beside reading it. */
    permission: schema.string().min(1).exactOptional(),
    /** Whether to include archived objects, false by default. */
    includeArchived: schema.boolean().exactOptional(),
    /** Whether to include trashed objects, false by default. */
    includeDeleted: schema.boolean().exactOptional(),
    /** Whether to compute facet counts over matched hits, false by default. */
    facets: schema.boolean().exactOptional(),
    /** Context signals that boost matching hits in ranking. */
    boost: SearchBoost.exactOptional(),
    /** How the objects are ordered, the best match first by default. */
    sort: SearchSort.exactOptional(),
});
/** A search as its home runs it. */
export type SearchRequest = schema.Infer<typeof searchRequest>;

/** A search as its home runs it, and how a replica asks it. */
export const SearchRequest = Object.assign(searchRequest, {
    /** Ask a scope's home to search a text, each type by reference. */
    of(scope: string, text: string, options: SearchOptions): SearchRequest {
        const { types, ...rest } = options;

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

/** Read the UUID of a hit's object, which sorts by its creation across types, else its key. */
function createdOf(hit: Hit): string {
    const { id } = hit.reference;
    const parsed = schema.anyIdentifier().safeParse(id);

    return parsed.success ? Identifier.uuid(parsed.data) : id;
}

/** Read when a hit's object was last edited, never for a type that does not tell. */
function editedOf(hit: Hit): number {
    const { updatedAt } = hit.row;

    return updatedAt === undefined ? 0 : schema.number().parse(updatedAt);
}

/** Split a condition's top-level comparisons of object columns from its conditions on rows. */
function split(condition: JsonCondition): {
    readonly kept: JsonCondition | undefined;
    readonly compared: readonly (readonly [string, JsonValue])[];
} {
    // read each entry into one side
    const kept: Record<string, JsonValue> = {};
    const compared: (readonly [string, JsonValue])[] = [];
    for (const [name, entry] of Object.entries(condition)) {
        // split each conjunct the same way
        if (name === "AND") {
            const parts = schema.array(Condition.schema).parse(entry).map(split);
            compared.push(...parts.flatMap((part) => part.compared));
            const rows = parts.flatMap((part) => (part.kept === undefined ? [] : [part.kept]));
            if (rows.length > 0) {
                kept["AND"] = rows;
            }
        }
        // take a comparison of an object column
        else if (OBJECT_COLUMNS.has(name)) {
            compared.push([name, JsonValue.of(entry)]);
        }
        // refuse an object column under OR or NOT, which no row has
        else if (
            (name === "OR" || name === "NOT") &&
            [...fieldsOf({ [name]: entry })].some((field) => OBJECT_COLUMNS.has(field))
        ) {
            throw new TypeError(
                `search condition is invalid: compares '${name}' of object columns`,
            );
        }
        // keep every other condition on rows
        else {
            kept[name] = JsonValue.of(entry);
        }
    }

    return {
        kept: Object.keys(kept).length === 0 ? undefined : Condition.schema.parse(kept),
        compared,
    };
}

/** Report whether a comparison admits an object column's value. */
function admits(entry: JsonValue, value: string): boolean {
    // compare a plain value or list directly
    if (typeof entry !== "object" || entry === null) {
        return entry === value;
    } else if (Array.isArray(entry)) {
        return entry.includes(value);
    }

    // decide each operator
    return Object.entries(entry).every(([operator, operand]) => {
        const values = Array.isArray(operand) ? operand : [operand];
        if (operator === "eq" || operator === "in") {
            return values.includes(value);
        } else if (operator === "ne" || operator === "notIn") {
            return !values.includes(value);
        } else {
            throw new TypeError(
                `search condition is invalid: compares an object column with '${operator}'`,
            );
        }
    });
}

/** Read a condition's fields, nested ones too. */
function fieldsOf(condition: JsonCondition): Set<string> {
    // read nested conditions too
    const fields = new Set<string>();
    for (const [name, entry] of Object.entries(condition)) {
        if (name === "AND" || name === "OR") {
            const nested = schema.array(Condition.schema).parse(entry);
            nested.forEach((each) => fieldsOf(each).forEach((field) => fields.add(field)));
        } else if (name === "NOT") {
            fieldsOf(Condition.schema.parse(entry)).forEach((field) => fields.add(field));
        } else {
            fields.add(name);
        }
    }

    return fields;
}
