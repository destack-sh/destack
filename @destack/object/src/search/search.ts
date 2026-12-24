import { type AccessContext, PRESENT } from "@destack/access";
import {
    Condition,
    Excerpt,
    Expression,
    type JsonCondition,
    type Row,
    Search,
    TABLE,
    Table,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import type { Clock } from "@destack/environment";
import { JsonValue } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type Hit, type SearchFacets, SearchOptions, type SearchResult } from "../client/search.ts";
import type { ObjectType } from "../object/object.ts";
import type { Authorization } from "../server/authorization.ts";
import { SearchProjector, type SearchDocument } from "./projector.ts";
import { searchDocumentTable } from "./table.ts";
import { TextSpan } from "../sequence/mark.ts";
import { ObjectError } from "../error/error.ts";

/** Maximum candidate windows scanned when ACL post-filtering underfills. */
const MAX_WINDOWS = 4;

/** Maximum authorized matches tallied when computing facet counts. */
export const FACET_CAP = 500;

/** Matches a word containing a digit, which typo correction preserves verbatim. */
const DIGIT = /\d/u;

/** Maximum recency bonus added to full-text relevance in SQL. */
const RECENCY_BOOST = 2;

/** Half-life of the recency decay curve in milliseconds (7 days). */
const RECENCY_HALF_LIFE = 7 * 24 * 60 * 60 * 1000;

/** Bonus added in SQL when a query matches an object's numbered key verbatim. */
const KEY_BOOST = 10;

/** Bonus added in SQL when a hit matches the caller's active package or parent context. */
const CONTEXT_BOOST = 1.5;

/** Exact-hit ceiling below which weak body-only matches still trigger typo correction. */
const WEAK_HIT_LIMIT = 3;

/** One authorized candidate resolved for a search document. */
interface PermittedCandidate {
    /** The candidate's object type. */
    readonly type: ObjectType;
    /** The candidate's live row when loaded for hit rendering, absent for facet-only tallies. */
    readonly row: Row | undefined;
    /** What the caller may see of it: the whole object, or its presentation alone. */
    readonly access: "read" | "present";
}

/** Space-wide and type-scoped full-text search over `search_document`. */
export class SearchIndex {
    /** The database holding `search_document` and the served tables. */
    readonly #database: DatabaseConnection;
    /** The clock used for recency decay in SQL ranking. */
    readonly #clock: Pick<Clock, "now">;
    /** The log projector maintaining `search_document`. */
    readonly projector: SearchProjector;
    /** Served object types indexed by `<packageId>/<type>`. */
    readonly #byKey = new Map<string, ObjectType>();
    /** Authorize a caller in a scope over a snapshot. */
    readonly #authorize: (
        caller: AccessContext,
        scope: string,
        snapshot: ReturnType<DatabaseConnection["snapshot"]>,
    ) => Promise<Authorization>;

    /** Create the search index for a store. */
    constructor(
        database: DatabaseConnection,
        objects: readonly ObjectType[],
        clock: Pick<Clock, "now">,
        authorize: (
            caller: AccessContext,
            scope: string,
            snapshot: ReturnType<DatabaseConnection["snapshot"]>,
        ) => Promise<Authorization>,
    ) {
        // bind the database, clock, projector, and indexed object map
        this.#database = database;
        this.#clock = clock;
        this.projector = new SearchProjector(database, objects, clock);
        this.#authorize = authorize;
        this.#index(objects);
    }

    /** Index the searchable types a store serves now. */
    declare(objects: readonly ObjectType[]): void {
        this.#index(objects);
        this.projector.declare(objects);
    }

    /** Key the searchable types by package and name. */
    #index(objects: readonly ObjectType[]): void {
        this.#byKey.clear();
        for (const object of objects) {
            if (object.isSearchable) {
                this.#byKey.set(`${object.policy.definition.packageId}/${object.name}`, object);
            }
        }
    }

    /** Drain pending log changes into `search_document` up to the current log head. */
    catchUp(): Promise<void> {
        return this.projector.catchUp();
    }

    /** Run the background search projector continuously until aborted. */
    run(signal: AbortSignal): Promise<void> {
        return this.projector.run(signal);
    }

    /** Search across indexed object types in a space, returning authorized hits in ranked order. */
    async search(
        caller: AccessContext,
        scope: string,
        text: string,
        options: SearchOptions,
    ): Promise<SearchResult> {
        // ensure the index reflects recent writes before querying
        await this.projector.catchUp();

        // run the exact search first
        const exact = await this.#execute(caller, scope, text, options);
        const isWeak =
            exact.hits.length === 0 || (exact.hits.length < WEAK_HIT_LIMIT && !exact.hasTitleMatch);
        if (!isWeak || options.typos !== "correct") {
            return {
                text,
                isCorrected: false,
                hits: exact.hits,
                ...(exact.facets === undefined ? {} : { facets: exact.facets }),
            };
        }

        // fall back to typo-corrected terms over search_document when exact search is empty or weak
        const corrected = await this.#correct(scope, text, options, exact.hits.length > 0);
        if (corrected === undefined) {
            return {
                text,
                isCorrected: false,
                hits: exact.hits,
                ...(exact.facets === undefined
                    ? options.facets === true
                        ? { facets: {} }
                        : {}
                    : { facets: exact.facets }),
            };
        }
        const matched = await this.#execute(caller, scope, corrected, options);

        // return corrected results directly when exact search found nothing, omitting empty corrections
        if (exact.hits.length === 0) {
            return {
                text: matched.hits.length === 0 ? text : corrected,
                isCorrected: matched.hits.length > 0,
                hits: matched.hits,
                ...(matched.facets === undefined ? {} : { facets: matched.facets }),
            };
        }

        // merge exact and corrected hits by relevance, keeping exact hits on duplicates
        const seen = new Set(exact.hits.map((hit) => ObjectReference.key(hit.reference)));
        const merged = [
            ...exact.hits,
            ...matched.hits.filter((hit) => !seen.has(ObjectReference.key(hit.reference))),
        ]
            .toSorted((left, right) => right.relevance - left.relevance)
            .slice(0, options.limit);

        return {
            text,
            isCorrected: false,
            hits: merged,
            ...(exact.facets === undefined ? {} : { facets: exact.facets }),
        };
    }

    /** Resolve matching object identifiers for one type's `SEARCH` condition. */
    async matchIds(
        scope: string,
        object: ObjectType,
        searchText: string,
    ): Promise<readonly string[]> {
        // catch up the projector and query the unified search index for this object type
        await this.projector.catchUp();
        const trimmed = searchText.trim();
        if (Search.of(trimmed).isEmpty) {
            return [];
        }
        const rows = await this.#database
            .snapshot()
            .read(searchDocumentTable)
            .findMany({
                where: {
                    scope,
                    packageId: object.policy.definition.packageId,
                    type: object.name,
                    SEARCH: trimmed,
                },
            });

        return rows.map((row) => row.objectId);
    }

    /** Execute one search pass against `search_document` and authorize candidate rows in batch. */
    async #execute(
        caller: AccessContext,
        scope: string,
        text: string,
        options: SearchOptions,
    ): Promise<{
        readonly hits: Hit[];
        readonly hasTitleMatch: boolean;
        readonly facets?: SearchFacets;
    }> {
        // return empty immediately when an explicit type filter names no types
        if (options.types !== undefined && options.types.length === 0) {
            return {
                hits: [],
                hasTitleMatch: false,
                ...(options.facets === true ? { facets: {} } : {}),
            };
        }

        // build the filter on scope, lifecycle, universal filters, optional types, and full-text
        const limit = options.limit;
        const trimmed = text.trim();
        const parsed = Search.of(trimmed);
        const { kept, compared } = SearchOptions.split(options.where);
        const where = this.#buildWhere(scope, trimmed, parsed, options, compared);
        const isFiltered = SearchOptions.isFiltered(options);
        const matches = SearchIndex.#matcher(kept);

        // page candidate windows with cursor pagination and authorize each matched type in batch
        const snapshot = this.#database.snapshot();
        const authorization = await this.#authorize(caller, scope, snapshot);
        const facetLimit = options.facets === true ? FACET_CAP : 0;
        const windowSize =
            facetLimit > 0 ? Math.max(limit * 4, FACET_CAP) : Math.max(limit * 4, 40);
        const hits: Hit[] = [];
        let hasTitleMatch = false;
        const facetCounts: Record<string, Record<string, number>> = {};
        let tallied = 0;
        let after: Row | undefined;

        // rank directly in SQL by weighted FTS relevance, exact key, recency decay, and context boost
        const relevance = parsed.isEmpty ? undefined : this.#score(parsed, trimmed, options);

        // scan up to MAX_WINDOWS cursor pages for ACL post-filtering and optional facet tallying
        for (
            let window = 0;
            window < MAX_WINDOWS && (hits.length < limit || tallied < facetLimit);
            window++
        ) {
            const rawRows = await snapshot.ordered<
                typeof searchDocumentTable,
                { readonly relevance?: number }
            >(searchDocumentTable, {
                where,
                orderBy:
                    relevance === undefined || options.sort === "edited"
                        ? { updatedAt: "desc" }
                        : { relevance: "desc", updatedAt: "desc" },
                limit: windowSize,
                ...(after === undefined ? {} : { after }),
                ...(relevance === undefined ? {} : { namespace: { extras: { relevance } } }),
            });
            if (rawRows.length === 0) {
                break;
            }
            const candidates = rawRows
                .map((row) => ({
                    document: Table.record(searchDocumentTable, row),
                    score: typeof row["relevance"] === "number" ? row["relevance"] : 0,
                }))
                .filter(({ document }) =>
                    parsed.matchesPhrases([
                        document.title,
                        document.key,
                        document.subtitle,
                        document.body,
                    ]),
                );
            // read the page's rows
            const permitted = await this.#filterPermitted(
                snapshot,
                authorization,
                scope,
                candidates.map(({ document }) => document),
                options.permission,
                kept === undefined ? limit - hits.length : candidates.length,
            );
            for (const { document, score } of candidates) {
                // match a PRESENT result by title, key and subtitle only, and never through a filter
                const match = permitted.get(document.id);
                const shown = [document.title, document.key, document.subtitle];
                const isHidden =
                    match?.access === "present" &&
                    (isFiltered || (!parsed.isEmpty && !parsed.isIn(shown)));
                if (match === undefined || isHidden || !matches(match.type, match.row)) {
                    continue;
                }

                // tally the facets of the objects it reads
                if (match.access === "read" && tallied < facetLimit) {
                    SearchIndex.tally(facetCounts, document);
                    tallied += 1;
                }

                // add the hit, without excerpt or weight for a PRESENT result
                if (hits.length < limit && match.row !== undefined) {
                    if (!parsed.isEmpty && parsed.isIn([document.title, document.key])) {
                        hasTitleMatch = true;
                    }
                    const excerpt =
                        match.access === "read" ? excerptOf(document, parsed) : undefined;
                    const weight = match.access === "read" ? score : (parsed.score(shown) ?? 0);
                    hits.push({
                        reference: match.type.reference(document.scope, document.objectId),
                        row: JsonValue.object(match.row),
                        relevance: weight,
                        ...(excerpt === undefined ? {} : { excerpt }),
                    });
                }
                if (hits.length >= limit && tallied >= facetLimit) {
                    break;
                }
            }
            if (rawRows.length < windowSize) {
                break;
            }
            after = rawRows.at(-1);
        }

        return {
            hits,
            hasTitleMatch,
            ...(options.facets === true ? { facets: facetCounts } : {}),
        };
    }

    /** Suggest a typo-corrected query from `search_document`'s full-text vocabulary. */
    async #correct(
        scope: string,
        text: string,
        options: SearchOptions,
        excludeExact = false,
    ): Promise<string | undefined> {
        // read closest terms from search_document's FTS index
        const fullText = searchDocumentTable[TABLE].fullText;
        const { words } = Search.of(text);
        if (fullText === undefined || words.length === 0) {
            return undefined;
        }
        const closest = await Promise.all(
            words.map(async (word, index) => {
                // preserve tokens containing digits such as IDs or dates
                if (DIGIT.test(word)) {
                    return word;
                }
                const terms = await fullText.terms(this.#database, word);
                const candidates = excludeExact
                    ? terms.filter((entry) => entry.term !== word)
                    : terms;

                return Search.closest(word, candidates, index === words.length - 1);
            }),
        );

        // relax trailing non-digit words only when exact search found nothing
        let kept = closest.filter((word) => word !== undefined);
        if (excludeExact && kept.length < words.length) {
            return undefined;
        }
        const snapshot = this.#database.snapshot();
        while (kept.length > 0) {
            const candidate = kept.join(" ");
            const parsed = Search.of(candidate);
            const { compared } = SearchOptions.split(options.where);
            const where = this.#buildWhere(scope, candidate, parsed, options, compared);
            const rows = await snapshot.ordered(searchDocumentTable, {
                where,
                orderBy: { updatedAt: "desc" },
                limit: 1,
            });
            if (rows.length > 0) {
                return candidate === words.join(" ") ? undefined : candidate;
            }
            if (excludeExact) {
                return undefined;
            }
            const last = kept.findLastIndex((word) => !DIGIT.test(word));
            kept = last === -1 ? [] : kept.toSpliced(last, 1);
        }

        return undefined;
    }

    /** Build the SQL relevance expression blending full-text, key, recency, and context signals. */
    #score(parsed: Search, trimmed: string, options: SearchOptions): Expression {
        // start with full-text relevance across title, numbered key, subtitle, and body
        let score: Expression = Expression.relevance(
            ["title", "key", "subtitle", "body"],
            parsed.words.join(" "),
        );

        // add smooth recency decay (0..RECENCY_BOOST) using squared age so denominator stays >= 1
        const age = Expression.divide(
            Expression.subtract(
                Expression.literal(this.#clock.now()),
                Expression.column("updatedAt"),
            ),
            Expression.literal(RECENCY_HALF_LIFE),
        );
        const recency = Expression.divide(
            Expression.literal(RECENCY_BOOST),
            Expression.add(Expression.literal(1), Expression.multiply(age, age)),
        );
        score = Expression.add(score, recency);

        // boost an exact numbered key match across common casings
        if (trimmed !== "" && !trimmed.includes(" ")) {
            const variants = [...new Set([trimmed, trimmed.toUpperCase(), trimmed.toLowerCase()])];
            const keyCases = variants.map((when) => ({
                when,
                then: Expression.literal(KEY_BOOST),
            }));
            score = Expression.add(
                score,
                Expression.case(Expression.column("key"), keyCases, Expression.literal(0)),
            );
        }

        // boost hits matching the active package or parent context
        const { boost } = options;
        if (boost?.packageId !== undefined) {
            score = Expression.add(
                score,
                Expression.case(
                    Expression.column("packageId"),
                    [{ when: boost.packageId, then: Expression.literal(CONTEXT_BOOST) }],
                    Expression.literal(0),
                ),
            );
        }
        if (boost?.parent !== undefined) {
            score = Expression.add(
                score,
                Expression.case(
                    Expression.column("parent"),
                    [{ when: boost.parent, then: Expression.literal(CONTEXT_BOOST) }],
                    Expression.literal(0),
                ),
            );
        }

        return score;
    }

    /** Compile a condition for each type with its fields. */
    static #matcher(
        where: JsonCondition | undefined,
    ): (type: ObjectType, row: Row | undefined) => boolean {
        // match every row without a condition
        if (where === undefined) {
            return () => true;
        }

        // compile it once per type
        const matchers = new Map<
            string,
            ((row: Readonly<Record<string, JsonValue | undefined>>) => boolean) | null
        >();

        return (type, row) => {
            if (!matchers.has(type.key)) {
                const isCovered = SearchOptions.covers(type, { where });
                matchers.set(
                    type.key,
                    isCovered ? Condition.matcher(where, type.table, refuseVariable) : null,
                );
            }
            const matcher = matchers.get(type.key);

            return (
                matcher !== null &&
                matcher !== undefined &&
                row !== undefined &&
                matcher(JsonValue.object(Table.record(type.table, row)))
            );
        };
    }

    /** Build the `search_document` filter for one query. */
    #buildWhere(
        scope: string,
        trimmed: string,
        parsed: Search,
        options: SearchOptions,
        compared: readonly (readonly [string, JsonValue])[],
    ): Condition<SearchDocument> {
        // combine scope, lifecycle, universal filters, optional type narrowing, and full-text match
        const clauses: Condition<SearchDocument>[] = [{ scope }];
        if (options.includeDeleted !== true) {
            clauses.push({ deletedAt: { isNull: true } });
        }
        if (options.includeArchived !== true) {
            clauses.push({ archivedAt: { isNull: true } });
        }
        if (options.types !== undefined && options.types.length > 0) {
            const packageIds = [
                ...new Set(options.types.map((type) => type.policy.definition.packageId)),
            ];
            // use a simple IN filter when all requested types belong to one package
            if (packageIds.length === 1 && packageIds[0] !== undefined) {
                const typeNames = [...new Set(options.types.map((type) => type.name))];
                clauses.push({ packageId: packageIds[0], type: { in: typeNames } });
            }
            // pair packageId and type per entry across multiple packages to avoid name collisions
            else {
                clauses.push({
                    OR: options.types.map((type) => ({
                        packageId: type.policy.definition.packageId,
                        type: type.name,
                    })),
                });
            }
        }

        // compare each document's type and app as the condition asks
        for (const [column, entry] of compared) {
            clauses.push(Condition.schema.parse({ [column]: entry }));
        }
        if (!parsed.isEmpty) {
            clauses.push({ SEARCH: trimmed });
        }

        return clauses.length === 1 && clauses[0] !== undefined ? clauses[0] : { AND: clauses };
    }

    /** Authorize candidate documents in batch per type, returning permitted rows by ID. */
    async #filterPermitted(
        snapshot: ReturnType<DatabaseConnection["snapshot"]>,
        authorization: Authorization,
        scope: string,
        candidates: readonly SearchDocument[],
        named: string | undefined,
        neededRows: number,
    ): Promise<Map<string, PermittedCandidate>> {
        // group candidates by object type
        const byType = new Map<ObjectType, SearchDocument[]>();
        for (const document of candidates) {
            const object = this.#byKey.get(`${document.packageId}/${document.type}`);
            if (object === undefined || object.reading === undefined) {
                continue;
            }
            // leave out types without the named permission
            else if (!SearchOptions.covers(object, { permission: named })) {
                continue;
            }
            const list = byType.get(object) ?? [];
            list.push(document);
            byType.set(object, list);
        }

        // authorize each type's candidate rows in one batch
        const permitted = new Map<string, PermittedCandidate>();
        await Promise.all(
            [...byType.entries()].map(async ([object, documents]) => {
                // fast-path types where the caller already has scope-wide read permission
                const permission = object.reading;
                if (permission === undefined) {
                    return;
                }
                if (named === undefined && authorization.access.hasEverywhere(permission)) {
                    // only load live rows for the documents needed to fill the page
                    const displayDocuments = neededRows > 0 ? documents.slice(0, neededRows) : [];
                    const loadedById = new Map<string, Row>();
                    if (displayDocuments.length > 0) {
                        const displayIds = displayDocuments.map((document) => document.objectId);
                        const rows = await snapshot.ordered(object.table, {
                            where: { scope, id: { in: displayIds } },
                            orderBy: { id: "asc" },
                            limit: displayIds.length,
                        });
                        for (const row of rows) {
                            const id = row["id"];
                            if (typeof id === "string") {
                                loadedById.set(id, row);
                            }
                        }
                    }
                    for (const document of documents) {
                        permitted.set(document.id, {
                            type: object,
                            row: loadedById.get(document.objectId),
                            access: "read",
                        });
                    }

                    return;
                }

                // load candidate rows for row-level authorization
                const ids = documents.map((document) => document.objectId);
                const rows = await snapshot.ordered(object.table, {
                    where: { scope, id: { in: ids } },
                    orderBy: { id: "asc" },
                    limit: ids.length,
                });
                if (rows.length === 0) {
                    return;
                }
                const read = await authorization.filterAt(rows, permission, snapshot, scope);

                // take only those the caller has the named permission on
                const allowed =
                    named === undefined
                        ? read
                        : await authorization.filterAt(
                              read,
                              object.permission(named),
                              snapshot,
                              scope,
                          );
                const allowedById = new Map<string, Row>();
                for (const row of allowed) {
                    const id = row["id"];
                    if (typeof id === "string") {
                        allowedById.set(id, row);
                    }
                }
                for (const document of documents) {
                    const row = allowedById.get(document.objectId);
                    if (row !== undefined) {
                        permitted.set(document.id, { type: object, row, access: "read" });
                    }
                }

                // conceal the guarded columns of the rows it may only present
                const unread = named === undefined ? rows.filter((row) => !read.includes(row)) : [];
                if (unread.length === 0 || !object.permissions.includes(PRESENT)) {
                    return;
                }
                const described = await authorization.filterAt(
                    unread,
                    object.permission(PRESENT),
                    snapshot,
                    scope,
                );
                const describedById = new Map(described.map((row) => [row["id"], row]));
                for (const document of documents) {
                    const row = describedById.get(document.objectId);
                    if (row !== undefined) {
                        const shown = Object.entries(row).filter(
                            ([column]) => object.guards[column] === undefined,
                        );
                        permitted.set(document.id, {
                            type: object,
                            row: Object.fromEntries(shown),
                            access: "present",
                        });
                    }
                }
            }),
        );

        return permitted;
    }

    /** Count an object's type, app, creator and declared filter values into `counts`. */
    static tally(
        counts: Record<string, Record<string, number>>,
        document: Pick<SearchDocument, "type" | "packageId" | "creator" | "facets">,
    ): void {
        // increment the type, app and creator buckets
        incrementFacet(counts, "type", document.type);
        incrementFacet(counts, "app", document.packageId);
        if (document.creator !== null) {
            incrementFacet(counts, "creator", document.creator);
        }

        // count each filter value
        for (const [dimension, value] of Object.entries(document.facets)) {
            const values = Array.isArray(value) ? value : [value];
            for (const item of values) {
                if (
                    typeof item === "string" ||
                    typeof item === "number" ||
                    typeof item === "boolean"
                ) {
                    incrementFacet(counts, dimension, String(item));
                }
            }
        }
    }
}

/** Increment one facet dimension's value count. */
function incrementFacet(
    counts: Record<string, Record<string, number>>,
    dimension: string,
    value: string,
): void {
    const bucket = counts[dimension] ?? {};
    bucket[value] = (bucket[value] ?? 0) + 1;
    counts[dimension] = bucket;
}

/** Cut the passage of a document a search matches: its body, its subtitle, else its start. */
function excerptOf(document: SearchDocument, search: Search): TextSpan[] | undefined {
    // cut the body, reading its nodes back
    const body = search.excerpt(document.body);
    if (body !== undefined) {
        return TextSpan.excerpt(body, document.nodes);
    }

    // cut the subtitle instead
    const subtitle = search.excerpt(document.subtitle);
    if (subtitle !== undefined) {
        return TextSpan.excerpt(subtitle, []);
    }

    // cut the body's start where nothing in it matches
    const start = Excerpt.start(document.body);

    return start === undefined ? undefined : TextSpan.excerpt(start, document.nodes);
}

/** Refuse a variable in a search's condition. */
function refuseVariable(variable: string): never {
    throw ObjectError.of(
        "READ_INVALID",
        `variable '${variable}' is invalid: a search's condition reads only its rows`,
    );
}
