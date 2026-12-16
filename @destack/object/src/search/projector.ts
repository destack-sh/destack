import { type RecordImage, type Row, TABLE, Table } from "@destack/db";
import type { DatabaseConnection, LogCursor, RowChange } from "@destack/db/database";
import type { Clock } from "@destack/environment";
import { JsonValue } from "@destack/schema";
import type { ObjectType } from "../object/object.ts";
import { textChunkTable } from "../text/table.ts";
import { searchDocumentId, searchDocumentTable } from "./table.ts";

/** Maximum indexed body characters kept per document so large pastes do not bloat FTS. */
const MAX_BODY_CHARACTERS = 131_072;

/** Maximum log entries drained in one projection batch. */
const BATCH_LIMIT = 500;

/** Persistent log checkpoint name for the search projector. */
const CHECKPOINT_NAME = "destack:search";

/** How long the search checkpoint retains log entries before expiry (7 days). */
const CHECKPOINT_RETENTION_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;

/** One search document row. */
export type SearchDocument = RecordImage<typeof searchDocumentTable>;

/** One object queued for re-indexing by its type, scope and identifier. */
interface SearchTarget {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's scope. */
    readonly scope: string;
    /** The object's identifier. */
    readonly id: string;
}

/** Projects presentable and searchable objects from the commit log into `search_document`. */
export class SearchProjector {
    /** The database holding the objects and `search_document`. */
    readonly #database: DatabaseConnection;
    /** The clock used for checkpoint retention timestamps. */
    readonly #clock: Pick<Clock, "now">;
    /** Served object types indexed by this projector, keyed by SQL table name. */
    readonly #byTable = new Map<string, ObjectType>();
    /** Served object types indexed by this projector, keyed by `<packageId>/<type>`. */
    readonly #byKey = new Map<string, ObjectType>();
    /** Tables whose log entries trigger re-indexing. */
    #watched: readonly Table[] = [];
    /** Ends the current follow of the watched tables, so a declare restarts it on new ones. */
    #following = new AbortController();
    /** The declared types whose existing rows the next drain projects. */
    #projecting: ObjectType[] = [];
    /** The types no longer indexed, whose documents the next drain deletes. */
    #retiring: ObjectType[] = [];
    /** The last log sequence projected into `search_document`. */
    #sequence = 0;
    /** Whether the persisted checkpoint has been loaded from `__destack_log_checkpoint`. */
    #isInitialized = false;
    /** Shared in-flight catch-up promise so concurrent callers coalesce. */
    #inflight: Promise<void> | undefined;

    /** Create a projector over a database and its served object types. */
    constructor(
        database: DatabaseConnection,
        objects: readonly ObjectType[],
        clock: Pick<Clock, "now">,
    ) {
        this.#database = database;
        this.#clock = clock;
        this.declare(objects);
    }

    /** Index the searchable types a store serves now, following their tables from here on. */
    declare(objects: readonly ObjectType[]): void {
        // index all searchable and presentable object tables, plus text chunks when needed
        const before = new Map(this.#byKey);
        this.#byTable.clear();
        this.#byKey.clear();
        const watched: Table[] = [];
        let hasText = false;
        for (const object of objects) {
            if (!SearchProjector.indexes(object)) {
                continue;
            }
            const packageId = object.policy.definition.packageId;
            this.#byTable.set(object.table[TABLE].sqlName, object);
            this.#byKey.set(`${packageId}/${object.name}`, object);
            watched.push(object.table);
            this.#projecting.push(object);
            if (object.text.length > 0) {
                hasText = true;
            }
        }
        if (hasText) {
            watched.push(textChunkTable);
        }
        this.#watched = watched;
        for (const [key, object] of before) {
            if (!this.#byKey.has(key)) {
                this.#retiring.push(object);
            }
        }

        // restart the follow on the new tables
        this.#following.abort();
        this.#following = new AbortController();
    }

    /** Report whether an object type should be projected into `search_document`. */
    static indexes(object: ObjectType): boolean {
        if (object.storage === "ephemeral" || object.storage === "events") {
            return false;
        }
        if (object.definition.searchable === false) {
            return false;
        }

        return object.search !== undefined || object.definition.presentable !== undefined;
    }

    /** Report whether a search of every type finds an object type's objects: not an extension's. */
    static finds(object: ObjectType): boolean {
        // leave out an extension, which its host finds as its own text
        return SearchProjector.indexes(object) && object.parent?.once !== true;
    }

    /** The tables whose commits can change `search_document`. */
    get watched(): readonly Table[] {
        return this.#watched;
    }

    /** Whether a declare left rows to project or documents to delete. */
    get #isPending(): boolean {
        return this.#projecting.length > 0 || this.#retiring.length > 0;
    }

    /** The durable checkpoint cursor over the watched tables. */
    get #cursor(): LogCursor {
        return { name: CHECKPOINT_NAME, tables: this.#watched };
    }

    /** Drain any unprojected log changes into `search_document`, coalescing concurrent calls. */
    async catchUp(): Promise<void> {
        if (this.#watched.length === 0 && !this.#isPending) {
            return;
        }
        // skip all SQL when in-memory commit state already confirms we are at the log head
        const known = this.#database.state.commits.position;
        const isCurrent = known !== undefined && known.sequence <= this.#sequence;
        if (this.#isInitialized && isCurrent && !this.#isPending) {
            return;
        }
        if (this.#inflight !== undefined) {
            await this.#inflight;
            // re-check once after the previous pass in case new writes or types landed while it ran
            if (this.#inflight === undefined && !this.#isPending) {
                const refreshed = this.#database.state.commits.position;
                if (refreshed !== undefined && refreshed.sequence <= this.#sequence) {
                    return;
                }
                const head = await this.#database.log.position();
                if (head.sequence <= this.#sequence) {
                    return;
                }
            }
        }
        const pass = this.#drain().finally(() => {
            if (this.#inflight === pass) {
                this.#inflight = undefined;
            }
        });
        this.#inflight = pass;
        await pass;
    }

    /** Follow watched table commits continuously until aborted, keeping `search_document` warm. */
    async run(signal: AbortSignal): Promise<void> {
        // follow the watched tables, again after each declare, until aborted
        while (!signal.aborted) {
            const following = AbortSignal.any([signal, this.#following.signal]);
            try {
                await this.#follow(following);

                return;
            } catch (error) {
                // end cleanly on abort, and follow again after a declare
                if (!following.aborted || error !== following.reason) {
                    throw error;
                }
            }
        }
    }

    /** Catch up, then project each new page of the watched tables until the signal aborts. */
    async #follow(signal: AbortSignal): Promise<void> {
        // catch up, then wait for a declare while no table is watched
        await this.catchUp();
        if (this.#watched.length === 0) {
            await new Promise((resolve) => {
                signal.addEventListener("abort", resolve, { once: true });
            });
            throw signal.reason;
        }

        // project each batch of new log pages
        for await (const page of this.#database.log.follow(
            { after: this.#sequence, tables: this.#watched, limit: BATCH_LIMIT },
            signal,
        )) {
            if (page.sequence > this.#sequence) {
                await this.catchUp();
            }
        }
    }

    /** Project every existing row of a type, in bounded pages, writing only changed documents. */
    async #backfill(object: ObjectType): Promise<void> {
        let after: Row | undefined;
        do {
            // read the next page of rows by identifier
            const rows: Row[] = await this.#database.snapshot().ordered(object.table, {
                where: {},
                orderBy: { id: "asc" },
                limit: BATCH_LIMIT,
                ...(after === undefined ? {} : { after }),
            });
            after = rows.length < BATCH_LIMIT ? undefined : rows.at(-1);

            // materialize and commit the page's documents
            const targets = new Map<string, SearchTarget>();
            for (const row of rows) {
                this.#collect(object.table[TABLE].sqlName, row, targets);
            }
            const changes = await this.#materialize([...targets.values()]);
            if (changes.length > 0) {
                await this.#database.commit(async (transaction) => {
                    await transaction.write(...changes);
                });
            }
        } while (after !== undefined);
    }

    /** Delete every document of a type no longer indexed, in bounded pages. */
    async #retire(object: ObjectType): Promise<void> {
        // read the type's documents page by page until a short page
        const where = { packageId: object.policy.definition.packageId, type: object.name };
        let isLast = false;
        while (!isLast) {
            const documents = await this.#database
                .snapshot()
                .read(searchDocumentTable)
                .findMany({ where, limit: BATCH_LIMIT });
            isLast = documents.length < BATCH_LIMIT;

            // delete the page
            const changes: RowChange[] = documents.map((before) => ({
                table: searchDocumentTable,
                before,
                after: null,
            }));
            if (changes.length > 0) {
                await this.#database.commit(async (transaction) => {
                    await transaction.write(...changes);
                });
            }
        }
    }

    /** Drain all pending changes up to the current log head. */
    async #drain(): Promise<void> {
        // restore the durable checkpoint once on first run
        if (!this.#isInitialized) {
            const saved = await this.#database.log.checkpoint(this.#cursor.name);
            if (saved !== undefined && saved > this.#sequence) {
                this.#sequence = saved;
            }
            this.#isInitialized = true;
        }

        // project each declared type's rows, which the log may no longer cover
        // NOTE #Performance: each declare re-reads every row of its searchable types, writing only changes
        for (const object of this.#projecting.splice(0)) {
            await this.#backfill(object);
        }

        // delete the documents of each type no longer indexed
        for (const object of this.#retiring.splice(0)) {
            await this.#retire(object);
        }

        // skip log reads without watched tables, or at the log head
        const head = await this.#database.log.position();
        if (this.#watched.length === 0 || head.sequence <= this.#sequence) {
            return;
        }

        // drain log entries in bounded pages, materializing and checkpointing each batch
        let cursor = this.#sequence;
        while (cursor < head.sequence) {
            const page = await this.#database.log.read({
                after: cursor,
                tables: this.#watched,
                limit: BATCH_LIMIT,
            });
            const targets = new Map<string, SearchTarget>();
            for (const change of page.changes) {
                const row = change.operation === "delete" ? change.before : change.after;
                this.#collect(change.table[TABLE].sqlName, row, targets);
            }
            const nextCursor =
                page.sequence <= cursor
                    ? head.sequence
                    : page.isLast
                      ? Math.max(page.sequence, head.sequence)
                      : page.sequence;

            // materialize and commit this bounded batch, then advance the durable checkpoint
            if (targets.size > 0) {
                const changes = await this.#materialize([...targets.values()]);
                if (changes.length > 0) {
                    await this.#database.commit(async (transaction) => {
                        await transaction.write(...changes);
                    });
                }
            }
            cursor = nextCursor;
            this.#sequence = cursor;
            await this.#database.log.advance(
                this.#cursor,
                cursor,
                this.#clock.now() + CHECKPOINT_RETENTION_MILLISECONDS,
            );
            if (page.isLast || page.sequence <= cursor - page.changes.length) {
                if (cursor >= head.sequence) {
                    break;
                }
            }
        }
    }

    /** Collect the touched object identity from one logged row change. */
    #collect(
        tableName: string,
        row: Row | null | undefined,
        targets: Map<string, SearchTarget>,
    ): void {
        if (row === null || row === undefined) {
            return;
        }

        // map a text_chunk change back to its owning object
        if (tableName === textChunkTable[TABLE].sqlName) {
            const packageId = row["parentPackageId"];
            const type = row["parentType"];
            const id = row["parentId"];
            const scope = row["scope"];
            if (
                typeof packageId !== "string" ||
                typeof type !== "string" ||
                typeof id !== "string" ||
                typeof scope !== "string"
            ) {
                return;
            }
            const object = this.#byKey.get(`${packageId}/${type}`);
            if (object !== undefined) {
                targets.set(searchDocumentId(packageId, type, id), { object, scope, id });
            }

            return;
        }

        // map an object table change directly to its object
        const object = this.#byTable.get(tableName);
        if (object === undefined) {
            return;
        }
        const id = row["id"];
        const scope = row["scope"];
        const packageId = object.policy.definition.packageId;
        if (typeof id === "string" && typeof scope === "string") {
            targets.set(searchDocumentId(packageId, object.name, id), {
                object,
                scope,
                id,
            });
        }
    }

    /** Build the `search_document` upserts and deletes for a deduplicated batch of objects. */
    async #materialize(targets: readonly SearchTarget[]): Promise<RowChange[]> {
        // read existing search documents for the batch in one query
        const snapshot = this.#database.snapshot();
        const documentIds = targets.map(({ object, id }) =>
            searchDocumentId(object.policy.definition.packageId, object.name, id),
        );
        const existingRows = await snapshot
            .read(searchDocumentTable)
            .findMany({ where: { id: { in: documentIds } } });
        const existingById = new Map(existingRows.map((row) => [row.id, row]));

        // group targets by (object type, scope) to eliminate N+1 object and text_chunk reads
        const groups = new Map<
            string,
            { readonly object: ObjectType; readonly scope: string; readonly ids: string[] }
        >();
        for (const target of targets) {
            const key = `${target.object.policy.definition.packageId}/${target.object.name}/${target.scope}`;
            const existing = groups.get(key);
            if (existing !== undefined) {
                existing.ids.push(target.id);
            } else {
                groups.set(key, { object: target.object, scope: target.scope, ids: [target.id] });
            }
        }

        // batch-load current rows and text chunks per group, then build row changes
        const changes: RowChange[] = [];
        for (const { object, scope, ids } of groups.values()) {
            const packageId = object.policy.definition.packageId;
            const rows = await snapshot.ordered(object.table, {
                where: { scope, id: { in: ids } },
                orderBy: { id: "asc" },
                limit: ids.length,
            });
            const rowById = new Map<string, Row>();
            for (const row of rows) {
                const rowId = row["id"];
                if (typeof rowId === "string") {
                    rowById.set(rowId, row);
                }
            }

            // load all text chunks for present text-bearing objects in one query
            const chunksByParent = new Map<string, RecordImage<typeof textChunkTable>[]>();
            if (object.text.length > 0 && rowById.size > 0) {
                const chunks = await snapshot.read(textChunkTable).findMany({
                    where: {
                        scope,
                        parent: {
                            in: [...rowById.keys()].map((id) => ({
                                packageId,
                                type: object.name,
                                scope,
                                id,
                            })),
                        },
                    },
                    orderBy: { position: "asc" },
                });
                for (const chunk of chunks) {
                    const list = chunksByParent.get(chunk.parent.id) ?? [];
                    list.push(chunk);
                    chunksByParent.set(chunk.parent.id, list);
                }
            }

            // compute upserts and deletes for every target in this group
            for (const id of ids) {
                const documentId = searchDocumentId(packageId, object.name, id);
                const before = existingById.get(documentId) ?? null;
                const current = rowById.get(id);
                if (current === undefined) {
                    if (before !== null) {
                        changes.push({ table: searchDocumentTable, before, after: null });
                    }
                    continue;
                }
                const after = buildDocument(
                    object,
                    scope,
                    id,
                    current,
                    chunksByParent.get(id) ?? [],
                );
                if (before === null || !sameDocument(before, after)) {
                    changes.push({ table: searchDocumentTable, before, after });
                }
            }
        }

        return changes;
    }
}

/** Build a `search_document` row from an object row and its ordered text chunks. */
function buildDocument(
    object: ObjectType,
    scope: string,
    objectId: string,
    row: Row,
    chunks: readonly RecordImage<typeof textChunkTable>[],
): SearchDocument {
    // extract presentation fields (title, subtitle, icon, color)
    const presentable =
        typeof object.definition.presentable === "object"
            ? object.definition.presentable
            : undefined;
    const titleField =
        presentable?.title ?? (Object.hasOwn(object.fields, "title") ? "title" : "name");
    const subtitleField = presentable?.subtitle;
    const titleSegments: string[] = [];
    const keyText = textOf(row["key"]);
    const titleText = readFieldText(object, row, chunks, titleField);
    if (titleText !== "") {
        titleSegments.push(titleText);
    }
    if (keyText !== "" && keyText !== titleText) {
        titleSegments.push(keyText);
    }
    const title = titleSegments.join(" ");

    // extract subtitle and labels for weight B
    const subtitleSegments: string[] = [];
    if (subtitleField !== undefined) {
        const subtitleText = readFieldText(object, row, chunks, subtitleField);
        if (subtitleText !== "") {
            subtitleSegments.push(subtitleText);
        }
    }
    const labelsText = textOf(row["labels"]);
    if (labelsText !== "") {
        subtitleSegments.push(labelsText);
    }
    const subtitle = subtitleSegments.join(" ");

    // collect remaining searchable fields and text chunks into weight C body
    const bodySections: string[] = [];
    const seenFields = new Set<string>([titleField]);
    if (subtitleField !== undefined) {
        seenFields.add(subtitleField);
    }
    const searchedFields = object.search?.text ?? object.text;
    for (const fieldName of searchedFields) {
        if (seenFields.has(fieldName)) {
            continue;
        }
        seenFields.add(fieldName);
        const valueText = readFieldText(object, row, chunks, fieldName);
        if (valueText !== "") {
            bodySections.push(valueText);
        }
    }
    const rawBody = bodySections.join("\n");
    const body =
        rawBody.length > MAX_BODY_CHARACTERS ? rawBody.slice(0, MAX_BODY_CHARACTERS) : rawBody;

    // extract creator, immediate parent, facets, and lifecycle timestamps
    const creator =
        referenceIdOf(row["createdBy"]) ??
        referenceIdOf(row["createdById"]) ??
        referenceIdOf(row["owner"]) ??
        referenceIdOf(row["ownerId"]);
    const parent = referenceIdOf(row["parentId"]) ?? referenceIdOf(row["parent"]);
    const facets: Record<string, JsonValue> = {};
    for (const facetField of ["status", "priority", "labels"]) {
        const value = row[facetField];
        if (value !== undefined && value !== null) {
            facets[facetField] = JsonValue.of(value);
        }
    }
    const updatedAt =
        typeof row["updatedAt"] === "number"
            ? row["updatedAt"]
            : typeof row["createdAt"] === "number"
              ? row["createdAt"]
              : 0;
    const archivedAt = typeof row["archivedAt"] === "number" ? row["archivedAt"] : null;
    const deletedAt = typeof row["deletedAt"] === "number" ? row["deletedAt"] : null;
    const packageId = object.policy.definition.packageId;

    return Table.complete(searchDocumentTable, {
        id: searchDocumentId(packageId, object.name, objectId),
        scope,
        packageId,
        type: object.name,
        objectId,
        title,
        subtitle,
        body,
        creator,
        parent,
        facets,
        updatedAt,
        archivedAt,
        deletedAt,
    });
}

/** Extract a canonical identifier from a string or object reference value. */
function referenceIdOf(value: unknown): string | null {
    if (typeof value === "string" && value !== "") {
        return value;
    }
    if (typeof value === "object" && value !== null && "id" in value) {
        const id = value.id;
        if (typeof id === "string" && id !== "") {
            return id;
        }
    }

    return null;
}

/** Read searchable plain text for one field from either text chunks or the object row. */
function readFieldText(
    object: ObjectType,
    row: Row,
    chunks: readonly RecordImage<typeof textChunkTable>[],
    fieldName: string,
): string {
    if (object.text.includes(fieldName)) {
        return chunks
            .filter((chunk) => chunk.field === fieldName)
            .map((chunk) => chunk.text)
            .join("");
    }

    return textOf(row[fieldName]);
}

/** Extract searchable plain text from a row column value. */
function textOf(value: unknown): string {
    if (typeof value === "string") {
        return value;
    } else if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    } else if (Array.isArray(value)) {
        return value
            .map((item) => textOf(item))
            .filter((segment) => segment !== "")
            .join(" ");
    } else if (typeof value === "object" && value !== null) {
        return Object.values(value)
            .map((item) => textOf(item))
            .filter((segment) => segment !== "")
            .join(" ");
    }

    return "";
}

/** Report whether two search documents have identical indexed columns. */
function sameDocument(left: SearchDocument, right: SearchDocument): boolean {
    return (
        left.title === right.title &&
        left.subtitle === right.subtitle &&
        left.body === right.body &&
        left.creator === right.creator &&
        left.parent === right.parent &&
        left.updatedAt === right.updatedAt &&
        left.archivedAt === right.archivedAt &&
        left.deletedAt === right.deletedAt &&
        JsonValue.equals(left.facets, right.facets)
    );
}
