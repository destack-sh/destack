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
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import type { Clock } from "@destack/environment";
import type { PackageId } from "@destack/package";
import { JsonValue, zip } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    type Hit,
    SEARCH_LIMIT,
    type SearchFacets,
    SearchOptions,
    type SearchResult,
    type SearchSort,
} from "../client/search.ts";
import type { ObjectType } from "../object/object.ts";
import type { Authorization } from "../server/authorization.ts";
import { SearchProjector, type SearchDocument } from "./projector.ts";
import { searchDocumentTable } from "./table.ts";
import { TextSpan } from "../sequence/mark.ts";

/** Maximum candidate windows scanned when ACL post-filtering underfills. */
const MAX_WINDOWS = 4;

/** Matches a word containing a digit, which typo correction preserves verbatim. */
const DIGIT = /\d/u;

/** Maximum near words a typo correction tries for each word, as each runs a search of its own. */
const MAX_CORRECTIONS = 4;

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
    /** The document's texts the caller may read, absent where it may read all of them. */
    readonly shown?: readonly string[];
}

/** A document that matches a search. */
interface Candidate {
    /** The document. */
    readonly document: SearchDocument;
    /** How relevant the index finds it. */
    readonly score: number;
}

/** A document's identifiers, with what orders it. */
type RankedDocument = Pick<SearchDocument, "id" | "packageId" | "type" | "objectId" | "updatedAt"> &
    Pick<Candidate, "score">;

/** The documents that a search reads in windows. */
interface WindowOptions {
    /** The filter on the index. */
    readonly where: Condition<SearchDocument>;
    /** How relevant a document is to the text, undefined without a text. */
    readonly relevance: Expression | undefined;
    /** The types of their objects. */
    readonly types: readonly ObjectType[];
    /** What their objects meet, undefined for no condition. */
    readonly listing: Omit<ObjectListing, "limit"> | undefined;
    /** The order. */
    readonly sort: SearchSort;
    /** The most documents of a window. */
    readonly size: number;
}

/** The objects of a type that a search lists. */
export interface ObjectListing {
    /** The condition they meet. */
    readonly where: JsonCondition;
    /** The most objects. */
    readonly limit: number;
    /** Whether to list the archived ones too. */
    readonly includeArchived: boolean;
    /** Whether to list the trashed ones too. */
    readonly includeDeleted: boolean;
}

/** List the identifiers of a type's objects in a scope, the last edited first. */
export type ObjectLister = (
    authorization: Authorization,
    scope: string,
    object: ObjectType,
    listing: ObjectListing,
) => Promise<readonly string[]>;

/** What the facets count of a document. */
type Tally = Pick<SearchDocument, "type" | "packageId" | "creator" | "facets">;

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
        snapshot: Snapshot,
    ) => Promise<Authorization>;
    /** List a type's objects that meet a condition, by their identifiers. */
    readonly #list: ObjectLister;

    /** Create the search index for a store. */
    constructor(
        database: DatabaseConnection,
        objects: readonly ObjectType[],
        clock: Pick<Clock, "now">,
        isMissing: (packageId: PackageId) => boolean,
        authorize: (
            caller: AccessContext,
            scope: string,
            snapshot: Snapshot,
        ) => Promise<Authorization>,
        list: ObjectLister,
    ) {
        // bind the database, clock, projector, and indexed object map
        this.#database = database;
        this.#clock = clock;
        this.projector = new SearchProjector(database, objects, isMissing);
        this.#authorize = authorize;
        this.#list = list;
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

        // fall back to typo-corrected terms over search_document when exact search is empty or weak
        const corrected =
            isWeak && options.typos === "correct"
                ? await this.#correct(caller, scope, text, options, exact.hits.length > 0)
                : undefined;
        const count = (tallies: ReadonlyMap<string, Tally>) =>
            options.facets === true ? { facets: SearchIndex.#count(tallies.values()) } : {};
        if (corrected === undefined) {
            return { text, isCorrected: false, hits: exact.hits, ...count(exact.tallies) };
        }
        const matched = await this.#execute(caller, scope, corrected, options);

        // return corrected results directly when exact search found nothing, omitting empty corrections
        if (exact.hits.length === 0) {
            return {
                text: matched.hits.length === 0 ? text : corrected,
                isCorrected: matched.hits.length > 0,
                hits: matched.hits,
                ...count(matched.tallies),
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
            ...count(new Map([...exact.tallies, ...matched.tallies])),
        };
    }

    /** Resolve matching object identifiers for one type's `SEARCH` condition. */
    async matchIds(
        authorization: Authorization,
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
        const snapshot = this.#database.snapshot();
        const documents = await snapshot.read(searchDocumentTable).findMany({
            where: {
                scope,
                packageId: object.policy.definition.packageId,
                type: object.name,
                SEARCH: trimmed,
            },
        });

        // leave out those matching only by fields hidden from the caller
        const ids = documents.map((document) => document.objectId);
        if (SearchIndex.#guarded(object).length === 0 || ids.length === 0) {
            return ids;
        }
        const rows = await snapshot.ordered(object.table, {
            where: { scope, id: { in: ids } },
            orderBy: { id: "asc" },
            limit: ids.length,
        });
        const { hidden } = await authorization.concealed(object, rows, snapshot);
        const hiddenById = new Map<unknown, readonly string[]>(
            zip(rows, hidden).map(([row, names]) => [row["id"], names]),
        );
        const parsed = Search.of(trimmed);
        const matching = documents.filter((document) => {
            // show nothing of an object gone meanwhile
            const names = hiddenById.get(document.objectId);
            const shown = names === undefined ? [] : SearchIndex.#shown(object, document, names);

            return shown === undefined || parsed.isIn(shown);
        });

        return matching.map((document) => document.objectId);
    }

    /** List the fields of a type's documents that some of its readers may not read. */
    static #guarded(object: ObjectType): readonly string[] {
        // list the fields the documents have
        const { title, subtitle } = object.presentation;
        const names = [title, subtitle, "labels", ...(object.search?.text ?? object.text)];
        const searched = object.table[TABLE].stored(names.filter((name) => name !== undefined));

        // take those another permission than the type's reading guards
        const guarded = object.concealable(object.reading?.name);

        return searched.filter((name) => guarded.includes(name));
    }

    /** List a document's texts with no field hidden from the caller, absent where none is. */
    static #shown(
        object: ObjectType,
        document: SearchDocument,
        hidden: readonly string[],
    ): readonly string[] | undefined {
        // return no list where the caller reads every field
        if (!SearchIndex.#guarded(object).some((name) => hidden.includes(name))) {
            return undefined;
        }

        // leave out each text with a hidden field
        const { title, subtitle } = object.presentation;
        const isShown = (names: readonly (string | undefined)[]) =>
            object.table[TABLE]
                .stored(names.filter((name) => name !== undefined))
                .every((name) => !hidden.includes(name));

        return [
            document.key,
            ...(isShown([title]) ? [document.title] : []),
            ...(isShown([subtitle, "labels"]) ? [document.subtitle] : []),
            ...(isShown(object.search?.text ?? object.text) ? [document.body] : []),
        ];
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
        readonly tallies: ReadonlyMap<string, Tally>;
    }> {
        // return empty immediately when an explicit type filter names no types
        if (options.types !== undefined && options.types.length === 0) {
            return { hits: [], hasTitleMatch: false, tallies: new Map() };
        }

        // build the filter on scope, lifecycle, universal filters, optional types, and full-text
        const limit = options.limit;
        const trimmed = text.trim();
        const parsed = Search.of(trimmed);
        const { kept: condition, compared } = SearchOptions.split(options.where);
        const types = options.types?.filter((type) =>
            SearchOptions.covers(type, { where: condition }),
        );
        if (types?.length === 0) {
            return { hits: [], hasTitleMatch: false, tallies: new Map() };
        }
        const where = this.#buildWhere(
            scope,
            trimmed,
            parsed,
            { ...options, ...(types === undefined ? {} : { types }) },
            compared,
        );
        const isFiltered = SearchOptions.isFiltered(options);

        // page candidate windows with cursor pagination and authorize each matched type in batch
        const snapshot = this.#database.snapshot();
        const authorization = await this.#authorize(caller, scope, snapshot);
        const facetLimit = options.facets === true ? SEARCH_LIMIT : 0;
        const windowSize = facetLimit > 0 ? SEARCH_LIMIT : Math.max(limit * 4, 40);
        const found: {
            readonly document: SearchDocument;
            readonly match: PermittedCandidate;
            readonly row: Row;
            readonly weight: number;
        }[] = [];
        const tallies = new Map<string, Tally>();

        // rank directly in SQL by weighted FTS relevance, exact key, recency decay, and context boost
        const relevance = parsed.isEmpty ? undefined : this.#score(parsed, trimmed, options);

        // read windows until enough are found, or every match by a condition few objects may meet
        const windows = this.#windows(snapshot, authorization, scope, {
            where,
            relevance,
            types: types ?? [...this.#byKey.values()],
            listing:
                condition === undefined
                    ? undefined
                    : {
                          where: condition,
                          includeArchived: options.includeArchived === true,
                          includeDeleted: options.includeDeleted === true,
                      },
            sort: options.sort ?? "relevance",
            size: windowSize,
        });
        for await (const window of windows) {
            const candidates = window.filter(({ document }) =>
                parsed.matchesPhrases([
                    document.title,
                    document.key,
                    document.subtitle,
                    document.body,
                ]),
            );
            const permitted = await this.#filterPermitted(
                snapshot,
                authorization,
                scope,
                candidates.map(({ document }) => document),
                options.permission,
                condition === undefined ? limit - found.length : candidates.length,
            );
            for (const { document, score } of candidates) {
                // match by the texts it shows the caller, a PRESENT result never through a filter
                const match = permitted.get(document.id);
                const shown = match?.shown;
                const isHidden =
                    (match?.access === "present" && isFiltered) ||
                    (shown !== undefined && !parsed.isEmpty && !parsed.isIn(shown));
                if (match === undefined || isHidden) {
                    continue;
                }

                // count an object it reads by the fields it reads, any other by its type and app
                if (tallies.size < facetLimit) {
                    const { type, packageId } = document;
                    const isRead = match.access === "read";
                    const fields =
                        match.row === undefined
                            ? {}
                            : SearchProjector.facets(match.type, match.row);
                    tallies.set(
                        document.id,
                        isRead
                            ? { ...document, ...fields }
                            : { type, packageId, creator: null, facets: {} },
                    );
                }

                // add the hit, weighed by the texts it shows
                if (match.row !== undefined) {
                    const weight = shown === undefined ? score : (parsed.score(shown) ?? 0);
                    found.push({ document, match, row: match.row, weight });
                }
            }

            // end once enough are found and counted
            if (found.length >= limit && tallies.size >= facetLimit) {
                break;
            }
        }

        // take the best by what each shows, as the index ranks by hidden texts too
        const isRanked = relevance !== undefined && options.sort !== "edited";
        const ranked = isRanked ? found.toSorted((one, other) => other.weight - one.weight) : found;
        const best = ranked.slice(0, limit);

        // cut an excerpt from the documents shown whole
        const hits = best.map(({ document, match, row, weight }): Hit => {
            const excerpt = match.shown === undefined ? excerptOf(document, parsed) : undefined;

            return {
                reference: match.type.reference(document.scope, document.objectId),
                row: JsonValue.object(row),
                relevance: weight,
                ...(excerpt === undefined ? {} : { excerpt }),
            };
        });

        // look for the words in a title or key shown
        const hasTitleMatch =
            !parsed.isEmpty &&
            best.some(({ document, match }) =>
                parsed.isIn(
                    [document.title, document.key].filter(
                        (each) => match.shown?.includes(each) !== false,
                    ),
                ),
            );

        return { hits, hasTitleMatch, tallies };
    }

    /** Read the documents that match in windows, best first, up to a few without a condition. */
    async *#windows(
        snapshot: Snapshot,
        authorization: Authorization,
        scope: string,
        read: WindowOptions,
    ): AsyncGenerator<readonly Candidate[]> {
        // read on after each window's last row without a condition
        const { where, relevance, listing, size } = read;
        const { scheduler } = this.#database.state.environment;
        if (listing === undefined) {
            let after: Row | undefined;
            for (let window = 0; window < MAX_WINDOWS; window++) {
                const { candidates, last } = await this.#page(snapshot, read, after);
                yield candidates;
                if (candidates.length < size) {
                    break;
                }
                after = last;
            }

            return;
        }

        // list the last edited objects that meet the condition
        const { ids, isWhole } = await this.#objects(authorization, scope, read.types, listing);

        // read the documents of those, all of them or the newest
        if (isWhole || relevance === undefined) {
            const candidates = await this.#among(snapshot, read, ids);
            for (let start = 0; start < candidates.length; start += size) {
                yield candidates.slice(start, start + size);
                await scheduler.yield();
            }
        }
        // rank every match of the text once, then read the documents that meet the condition
        else {
            const ranked = await this.#rank(snapshot, where, relevance, read.sort);
            for (let start = 0; start < ranked.length; start += size) {
                const window = ranked.slice(start, start + size);
                const met = await this.#filter(authorization, scope, window, listing);
                const rows = await snapshot.rows(searchDocumentTable, {
                    where: { id: { in: met.map(({ id }) => id) } },
                });
                const documents = new Map(rows.map((row) => [row.id, row]));
                yield met.flatMap(({ id, score }) => {
                    const document = documents.get(id);

                    return document === undefined ? [] : [{ document, score }];
                });
                await scheduler.yield();
            }
        }
    }

    /** Read the documents of some objects that match, best first. */
    async #among(
        snapshot: Snapshot,
        read: WindowOptions,
        ids: readonly string[],
    ): Promise<readonly Candidate[]> {
        // read as many at once as one condition allows
        const found: Candidate[] = [];
        for (let start = 0; start < ids.length; start += SEARCH_LIMIT) {
            const some = { objectId: { in: ids.slice(start, start + SEARCH_LIMIT) } };
            const where = { AND: [read.where, some] };
            const page = { ...read, where, size: SEARCH_LIMIT };
            found.push(...(await this.#page(snapshot, page)).candidates);
        }

        return found.toSorted((one, other) =>
            compare(
                read.relevance === undefined ? "edited" : read.sort,
                { ...one.document, score: one.score },
                { ...other.document, score: other.score },
            ),
        );
    }

    /** List the last edited objects of some types, and whether those are all in one window. */
    async #objects(
        authorization: Authorization,
        scope: string,
        types: readonly ObjectType[],
        listing: Omit<ObjectListing, "limit">,
    ): Promise<{ readonly ids: readonly string[]; readonly isWhole: boolean }> {
        // read one more of each type than a search counts, to know whether these are all
        const { where } = listing;
        const limit = SEARCH_LIMIT + 1;
        const ids: string[] = [];
        for (const type of types.filter((each) => SearchOptions.covers(each, { where }))) {
            ids.push(...(await this.#list(authorization, scope, type, { ...listing, limit })));
        }

        return { ids, isWhole: ids.length <= SEARCH_LIMIT };
    }

    /** Read one window of the documents that match, after a row where one is given. */
    async #page(
        snapshot: Snapshot,
        read: Pick<WindowOptions, "where" | "relevance" | "sort" | "size">,
        after?: Row,
    ): Promise<{ readonly candidates: readonly Candidate[]; readonly last: Row | undefined }> {
        // read the rows in the order of the search
        const { where, relevance, sort, size } = read;
        const rows = await snapshot.ordered<
            typeof searchDocumentTable,
            { readonly relevance?: number }
        >(searchDocumentTable, {
            where,
            // end with the newest object, so a larger limit begins with the same ones
            orderBy:
                relevance === undefined || sort === "edited"
                    ? { updatedAt: "desc", objectId: "desc" }
                    : { relevance: "desc", updatedAt: "desc", objectId: "desc" },
            limit: size,
            ...(after === undefined ? {} : { after }),
            ...(relevance === undefined ? {} : { namespace: { extras: { relevance } } }),
        });
        const candidates = rows.map((row) => ({
            document: Table.record(searchDocumentTable, row),
            score: typeof row["relevance"] === "number" ? row["relevance"] : 0,
        }));

        return { candidates, last: rows.at(-1) };
    }

    /** Rank every document that matches, by its identifiers alone. */
    async #rank(
        snapshot: Snapshot,
        where: Condition<SearchDocument>,
        relevance: Expression,
        sort: SearchSort,
    ): Promise<readonly RankedDocument[]> {
        // score each match
        const { id, packageId, type, objectId, updatedAt } = searchDocumentTable;
        const score = Expression.select(relevance, searchDocumentTable);
        const rows = await snapshot.database
            .select({ id, packageId, type, objectId, updatedAt, score })
            .from(searchDocumentTable)
            .where(Condition.render(where, searchDocumentTable));

        // order them as a window does
        const ranked = rows.map((row) => ({ ...row, score: Number(row.score) }));

        return ranked.toSorted((one, other) => compare(sort, one, other));
    }

    /** Suggest a typo-corrected query that finds something the caller may read. */
    async #correct(
        caller: AccessContext,
        scope: string,
        text: string,
        options: SearchOptions,
        excludeExact = false,
    ): Promise<string | undefined> {
        // look for words in the index
        const fullText = searchDocumentTable[TABLE].fullText;
        const { words } = Search.of(text);
        if (fullText === undefined || words.length === 0) {
            return undefined;
        }
        const isFound = async (candidate: string) => {
            const only = { ...options, limit: 1, facets: false };

            return (await this.#execute(caller, scope, candidate, only)).hits.length > 0;
        };

        // take the nearest word found for each, preserving words with digits such as dates
        const closest = await Promise.all(
            words.map(async (word, index) => {
                if (DIGIT.test(word) || (!excludeExact && (await isFound(word)))) {
                    return word;
                }

                // order equally near words by letters, as counts include hidden documents
                const terms = (await fullText.terms(this.#database, word))
                    .filter(({ term }) => !term.startsWith(word))
                    .map(({ term }) => ({ term, rows: 0 }));
                const isLast = index === words.length - 1;
                for (const near of Search.near(word, terms, isLast).slice(0, MAX_CORRECTIONS)) {
                    if (await isFound(near)) {
                        return near;
                    }
                }

                return excludeExact ? word : undefined;
            }),
        );

        // relax trailing words without digits until something is found
        let kept = closest.filter((word) => word !== undefined);
        while (kept.length > 0) {
            const candidate = kept.join(" ");
            if (candidate === words.join(" ")) {
                return undefined;
            } else if (await isFound(candidate)) {
                return candidate;
            } else if (excludeExact) {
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

    /** Filter documents by a condition, as a list of their type decides. */
    async #filter<Document extends Pick<SearchDocument, "packageId" | "type" | "objectId">>(
        authorization: Authorization,
        scope: string,
        documents: readonly Document[],
        listing: Omit<ObjectListing, "limit">,
    ): Promise<readonly Document[]> {
        // list the objects of each served type that meet it, as many at once as one condition allows
        const byType = Map.groupBy(documents, (each) => SearchIndex.#keyOf(each));
        const met = new Set<string>();
        for (const [key, typed] of byType) {
            const object = this.#byKey.get(key);
            if (object === undefined) {
                continue;
            }
            for (let start = 0; start < typed.length; start += SEARCH_LIMIT) {
                const some = typed.slice(start, start + SEARCH_LIMIT);
                const ids = some.map(({ objectId }) => objectId);
                const listed = await this.#list(authorization, scope, object, {
                    ...listing,
                    where: { AND: [listing.where, { id: { in: ids } }] },
                    limit: ids.length,
                });
                listed.forEach((id) => met.add(id));
            }
        }

        return documents.filter(({ objectId }) => met.has(objectId));
    }

    /** Key a document's type as the index does. */
    static #keyOf({ packageId, type }: Pick<SearchDocument, "packageId" | "type">): string {
        return `${packageId}/${type}`;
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
        snapshot: Snapshot,
        authorization: Authorization,
        scope: string,
        candidates: readonly SearchDocument[],
        named: string | undefined,
        neededRows: number,
    ): Promise<Map<string, PermittedCandidate>> {
        // group candidates by object type
        const byType = new Map<ObjectType, SearchDocument[]>();
        for (const document of candidates) {
            const object = this.#byKey.get(SearchIndex.#keyOf(document));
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
                const isWhole = [...new Set(Object.values(object.guards))].every((guard) =>
                    authorization.access.hasEverywhere(object.permission(guard)),
                );
                if (
                    named === undefined &&
                    isWhole &&
                    authorization.access.hasEverywhere(permission)
                ) {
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
                        for (const row of (await authorization.redact(object, rows)).rows) {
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
                const redacted = await authorization.redact(object, allowed);
                const allowedById = new Map<unknown, { row: Row; hidden: readonly string[] }>(
                    zip(redacted.rows, redacted.hidden).map(([row, hidden]) => [
                        row["id"],
                        { row, hidden },
                    ]),
                );
                for (const document of documents) {
                    const found = allowedById.get(document.objectId);
                    if (found !== undefined) {
                        const shown = SearchIndex.#shown(object, document, found.hidden);
                        permitted.set(document.id, {
                            type: object,
                            row: found.row,
                            access: "read",
                            ...(shown === undefined ? {} : { shown }),
                        });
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
                        const guarded = Object.keys(object.guards);
                        const texts = SearchIndex.#shown(object, document, guarded);
                        const presented = [document.title, document.key, document.subtitle];
                        permitted.set(document.id, {
                            type: object,
                            row: object.table[TABLE].conceal(row, guarded),
                            access: "present",
                            shown: presented.filter((each) => texts?.includes(each) !== false),
                        });
                    }
                }
            }),
        );

        return permitted;
    }

    /** Count some documents by each dimension and value. */
    static #count(documents: Iterable<Tally>): SearchFacets {
        const counts: Record<string, Record<string, number>> = {};
        for (const document of documents) {
            SearchIndex.tally(counts, document);
        }

        return counts;
    }

    /** Count an object's type, app, creator and declared filter values into `counts`. */
    static tally(counts: Record<string, Record<string, number>>, document: Tally): void {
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

/** Compare two documents by the order of a search, the newest object first among equal ones. */
function compare(
    sort: SearchSort,
    one: Pick<RankedDocument, "score" | "updatedAt" | "objectId">,
    other: Pick<RankedDocument, "score" | "updatedAt" | "objectId">,
): number {
    return (
        (sort === "edited" ? 0 : other.score - one.score) ||
        other.updatedAt - one.updatedAt ||
        (one.objectId < other.objectId ? 1 : -1)
    );
}
