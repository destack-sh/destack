import { ObjectError } from "../error/error.ts";
import { type Column, index, type OpenCondition, Search, type TableConstraint } from "@destack/db";
import { CHUNKS } from "../text/table.ts";
import { present, schema } from "@destack/schema";

import type { ObjectDefinition, ObjectType } from "../object/object.ts";
import type { TraitBehavior } from "./trait.ts";
import { callableTrait } from "./trait.ts";

/** How callers find a type's objects. */
const SearchSchema = schema.object({
    /** The fields the space's full-text index covers, the most significant first. */
    text: schema.array(schema.string().min(1)).readonly(),
    /** The fields lists filter and count facets by, each indexed. */
    filter: schema.array(schema.string().min(1)).readonly(),
    /** The fields lists order by, each indexed. */
    sort: schema.array(schema.string().min(1)).readonly(),
});
/** The fields search ranks and lists filter and sort a type's objects by, with their columns. */
export type SearchFields = schema.Infer<typeof SearchSchema> & {
    /** The columns of the filter and sort fields. */
    readonly columns: readonly string[];
};

/** Where a type's searches look: its text fields' chunks, its column index and its extensions. */
export interface SearchedText {
    /** The text fields whose chunks searches read. */
    readonly texts: readonly string[];
    /** Whether the table's own index searches its other columns. */
    readonly isColumnSearched: boolean;
    /** The searchable types each object takes one of, searched as part of it. */
    readonly extensions: readonly ObjectType[];
}

/** The search of objects: resolving a definition's roles, expanding searches, indexing fields. */
export const Searchable = {
    /** Resolve a definition's search roles, searching property values too, absent without any. */
    of(
        definition: Pick<ObjectDefinition, "searchable" | "customizable" | "fields">,
    ): SearchFields | undefined {
        // leave a definition searching nothing or opted out
        if (definition.searchable === undefined || definition.searchable === false) {
            return undefined;
        }

        // search a customizable object's property values after its declared text
        const declared = SearchSchema.parse({
            text: [],
            filter: [],
            sort: [],
            ...definition.searchable,
        });
        const properties = definition.customizable === undefined ? [] : ["properties"];

        // read the column of each filter and sort field
        const indexed = [...new Set([...declared.filter, ...declared.sort])];
        const columns = indexed.map((name) => definition.fields?.[name]?.key(name) ?? name);

        return { ...declared, text: [...declared.text, ...properties], columns };
    },

    /** Expand a condition's searches: each word in a searched column or a searched text's chunk. */
    expand(object: ObjectType, condition: OpenCondition): OpenCondition {
        // leave a type searching no text and no extension to its table's index
        const texts = (object.search?.text ?? []).filter((name) => object.text.includes(name));
        const extensions = object.extensions.filter((extension) => extension.search !== undefined);
        if (texts.length === 0 && extensions.length === 0) {
            return condition;
        }
        const columns = (object.search?.text ?? []).filter((name) => !texts.includes(name));

        return Searchable.expandSearches(condition, {
            texts,
            isColumnSearched: columns.length > 0 || texts.length === 0,
            extensions,
        });
    },

    /** Index each filter and sort column once, after the objects' scope. */
    indexes(
        options: SearchFields,
        table: string,
        columns: Readonly<Record<string, Column>>,
    ): TableConstraint[] {
        const scope = columns["scope"];

        // index each field's column
        return options.columns.map((name) => {
            const column = present(columns[name], `the column of ${name}`);

            return scope === undefined
                ? index(`${table}_${name}`).on(column)
                : index(`${table}_${name}`).on(scope, column);
        });
    },

    /** Refuse a role pointing at an unknown field, or a field its role cannot read. */
    requireRoles(object: ObjectType, options: SearchFields): void {
        const roles = [
            ["text", options.text, SEARCHED_TYPES],
            ["filter", options.filter, INDEXED_TYPES],
            ["sort", options.sort, INDEXED_TYPES],
        ] as const;
        for (const [role, names, types] of roles) {
            for (const name of names) {
                const declared = object.fields[name];
                if (declared === undefined || !types.has(declared.type)) {
                    throw new TypeError(
                        `object ${object.name} declares ${name} '${role}', which is not a '${role}' field`,
                    );
                }
            }
        }
    },

    /** Expand the searches of a condition and the conditions it combines, related types' aside. */
    expandSearches(condition: OpenCondition, searched: SearchedText): OpenCondition {
        // expand the conditions a condition combines and negates, with its other entries
        const { SEARCH: search, AND: all, OR: any, NOT: negated, ...rest } = condition;
        const expand = (nested: OpenCondition) => Searchable.expandSearches(nested, searched);
        const combined = [
            ...Searchable.readConditions(all).map(expand),
            ...Searchable.expandWords(search, searched),
        ];

        return {
            ...rest,
            ...(combined.length === 0 ? {} : { AND: combined }),
            ...(any === undefined ? {} : { OR: Searchable.readConditions(any).map(expand) }),
            ...(negated === undefined ? {} : { NOT: expand(Searchable.readCondition(negated)) }),
        };
    },

    /** Expand a search into each word in a searched column, text chunk or extension. */
    expandWords(
        search: OpenCondition[string] | undefined,
        { texts, isColumnSearched, extensions }: SearchedText,
    ): OpenCondition[] {
        // match no words without a search, and refuse a search without text
        if (search === undefined) {
            return [];
        } else if (typeof search !== "string") {
            throw ObjectError.of("TEXT_REQUIRED", "search text is required");
        }

        // match each word in the object's own text, or in an extension's as part of it
        return Search.parse(search).words.map((word) => ({
            OR: [
                ...(isColumnSearched ? [{ SEARCH: word }] : []),
                ...(texts.length === 0
                    ? []
                    : [
                          {
                              [CHUNKS]: {
                                  field: { in: [...texts] },
                                  text: { ilike: `%${escapeLike(word)}%` },
                              },
                          },
                      ]),
                ...extensions.map((extension) => ({
                    [extension.name]: Searchable.expand(extension, { SEARCH: word }),
                })),
            ],
        }));
    },

    /** Read the conditions a combination lists, refusing an entry that is not a condition. */
    readConditions(entry: OpenCondition[string] | undefined): OpenCondition[] {
        if (entry === undefined) {
            return [];
        } else if (!Array.isArray(entry)) {
            throw ObjectError.of("COMBINATION_REQUIRED", "combination condition is required");
        }

        return entry.map((nested: unknown) => Searchable.readCondition(nested));
    },

    /** Read a condition, refusing an entry that is not a condition. */
    readCondition(entry: unknown): OpenCondition {
        if (!Searchable.isCondition(entry)) {
            throw ObjectError.of("COMBINATION_REQUIRED", "combination condition is required");
        }

        return entry;
    },

    /** Report whether an entry is a condition: an object of entries. */
    isCondition(entry: unknown): entry is OpenCondition {
        return typeof entry === "object" && entry !== null && !Array.isArray(entry);
    },
};

/** How a definition declares its query roles, or `false` to opt out of universal search. */
export type SearchableDefinition = false | Partial<SearchFields>;

/** The field types full-text search reads, a JSON object by its string values. */
const SEARCHED_TYPES: ReadonlySet<string> = new Set(["string", "text", "enum", "json"]);

/** The field types an index orders and filters by. */
const INDEXED_TYPES: ReadonlySet<string> = new Set([
    "string",
    "integer",
    "number",
    "boolean",
    "time",
    "date",
    "enum",
    "reference",
    "subject",
    "object",
    "fractionalIndex",
    "blob",
    "state",
]);

/** Objects found by query roles, each filter or sort field indexed in the objects' scope. */
const searchableTrait: TraitBehavior<SearchFields> = {
    key: "searchable",
    storages: ["durable", "events"],
    options: (definition) => Searchable.of(definition),
    columns: () => ({}),
    constraints: (options, table, columns) => Searchable.indexes(options, table, columns),
    // index the searchable fields' text, which a list's `SEARCH` condition matches
    table: (options) => ({ fullText: options.text }),
    methods: () => ({}),
    validate: (options, object) => Searchable.requireRoles(object, options),
};

/** Find objects by text, and index the fields callers filter and sort by. */
export const searchable = callableTrait("searchable", searchableTrait);

/** Escape `%`, `_` and `\` for a SQL `ilike` substring match. */
function escapeLike(text: string): string {
    return text.replaceAll(/[\\%_]/gu, (character) => `\\${character}`);
}
