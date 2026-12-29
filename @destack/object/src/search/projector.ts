import {
    type ChangePage,
    DatabaseError,
    inArray,
    type RecordImage,
    type Row,
    TABLE,
    Table,
} from "@destack/db";
import type { DatabaseConnection, LogCursor } from "@destack/db/database";
import { PackageId } from "@destack/package";
import { canonicalize, type JsonObject, JsonValue, schema } from "@destack/schema";
import type { ObjectType } from "../object/object.ts";
import { TextNode, type TextInlineNode } from "../sequence/element.ts";
import { textChunkTable } from "../text/table.ts";
import { searchDocumentId, searchDocumentTable } from "./table.ts";

/** Maximum indexed body characters kept per document so large pastes do not bloat FTS. */
const MAX_BODY_CHARACTERS = 131_072;

/** Maximum log entries drained in one projection batch. */
const BATCH_LIMIT = 500;

/** Quiet window before background search projection flushes a burst of writes. */
const COALESCE_MILLISECONDS = 250;

/** Persistent log checkpoint name for the search projector. */
const CHECKPOINT_NAME = "destack:search";

/** Version of the search document projection rules, bumped when document extraction changes. */
const PROJECTION_VERSION = 1;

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
    /** The latest row image on the log page, null once deleted, absent to load. */
    readonly row?: Row | null;
}

/** What the checkpoint records of an indexed type. */
const TypeCheckpoint = schema.object({
    /** The fingerprint of the search definition its documents were written with. */
    fingerprint: schema.string(),
    /** The log sequence its documents reached. */
    sequence: schema.number(),
});

/** What the checkpoint records of an indexed type. */
type TypeCheckpoint = schema.Infer<typeof TypeCheckpoint>;

/** The searchable types a projector follows, with their tables. */
class SearchTypes {
    /** The types by SQL table name. */
    readonly byTable: ReadonlyMap<string, ObjectType>;
    /** The types by `<packageId>/<type>`. */
    readonly byKey: ReadonlyMap<string, ObjectType>;
    /** The tables whose log entries change their documents. */
    readonly watched: readonly Table[];

    /** Take the searchable ones of some types. */
    constructor(objects: readonly ObjectType[]) {
        // key the searchable types
        const types = objects.filter((object) => object.isSearchable);
        this.byTable = new Map(types.map((object) => [object.table[TABLE].sqlName, object]));
        this.byKey = new Map(types.map((object) => [SearchTypes.key(object), object]));

        // watch the text chunks where a type has text
        const hasText = types.some((object) => object.text.length > 0);
        this.watched = [
            ...types.map((object) => object.table),
            ...(hasText ? [textChunkTable] : []),
        ];
    }

    /** Key a type by its package and name. */
    static key(object: ObjectType): string {
        return `${object.policy.definition.packageId}/${object.name}`;
    }
}

/** Projects presentable and searchable objects from the commit log into `search_document`. */
export class SearchProjector {
    /** Read an object's creator and declared filter values, as its document counts them. */
    static facets(
        object: ObjectType,
        row: Readonly<Record<string, unknown>>,
    ): Pick<SearchDocument, "creator" | "facets"> {
        // read the creator by its first present field
        const creator =
            referenceIdOf(row["createdBy"]) ??
            referenceIdOf(row["createdById"]) ??
            referenceIdOf(row["owner"]) ??
            referenceIdOf(row["ownerId"]);

        // read each declared filter field, a reference by its identifier
        const facets: Record<string, JsonValue> = {};
        for (const name of object.search?.filter ?? []) {
            const value = row[name];
            if (value !== undefined && value !== null) {
                facets[name] = referenceIdOf(value) ?? JsonValue.of(value);
            }
        }

        return { creator, facets };
    }

    /** The database holding the objects and `search_document`. */
    readonly #database: DatabaseConnection;
    /** Report whether a package's types return once an installation of it serves. */
    readonly #isMissing: (packageId: PackageId) => boolean;
    /** The types declared last. */
    #types: SearchTypes;
    /** The types last checked against the checkpoint. */
    #checked: SearchTypes | undefined;
    /** Ends the current follow of the watched tables, so a declare restarts it on new ones. */
    #following = new AbortController();
    /** What the checkpoint records of each indexed type, by `<packageId>/<type>`. */
    readonly #indexed = new Map<string, TypeCheckpoint>();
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
        isMissing: (packageId: PackageId) => boolean,
    ) {
        this.#database = database;
        this.#isMissing = isMissing;
        this.#types = new SearchTypes(objects);
    }

    /** Index the searchable types a store serves now, following their tables from here on. */
    declare(objects: readonly ObjectType[]): void {
        this.#types = new SearchTypes(objects);

        // restart the follow on the new tables
        this.#following.abort();
        this.#following = new AbortController();
    }

    /** The tables whose commits can change `search_document`. */
    get watched(): readonly Table[] {
        return this.#types.watched;
    }

    /** Whether a declare left types to check against the checkpoint. */
    get #isPending(): boolean {
        return this.#checked !== this.#types;
    }

    /** Drain any unprojected log changes into `search_document`, coalescing concurrent calls. */
    async catchUp(): Promise<void> {
        if (this.#types.watched.length === 0 && !this.#isPending) {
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
        if (this.#types.watched.length === 0) {
            await new Promise((resolve) => {
                signal.addEventListener("abort", resolve, { once: true });
            });
            throw signal.reason;
        }

        // wait for watched table commits, coalesce bursts over a short window, then catch up in one batch
        while (!signal.aborted) {
            const generation = this.#database.state.commits.generation;
            const known = this.#database.state.commits.position;
            if (known === undefined || known.sequence <= this.#sequence) {
                await this.#database.log.waitUntil(() => Promise.resolve(true), signal, {
                    generation,
                    tables: this.#types.watched,
                });
            }
            await this.#database.state.clock.sleep(COALESCE_MILLISECONDS, signal);
            await this.catchUp();
        }
    }

    /** Project every existing row of a type, in bounded pages, writing only changed documents. */
    async #backfill(object: ObjectType): Promise<void> {
        const types = new SearchTypes([object]);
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

            // materialize and commit the page's changed documents
            const targets = new Map<string, SearchTarget>();
            for (const row of rows) {
                SearchProjector.#collect(
                    types,
                    object.table[TABLE].sqlName,
                    "update",
                    row,
                    targets,
                );
            }
            const { upserts, deleted } = await this.#materialize([...targets.values()], true);
            if (upserts.length > 0 || deleted.length > 0) {
                await this.#database.transaction((transaction) =>
                    SearchProjector.#write(transaction, upserts, deleted),
                );
            }
        } while (after !== undefined);
    }

    /** Delete every document of a type no longer indexed, in bounded pages. */
    async #retire(packageId: PackageId, type: string): Promise<void> {
        // read the type's documents page by page until a short page
        const where = { packageId, type };
        let isLast = false;
        while (!isLast) {
            const documents = await this.#database
                .snapshot()
                .read(searchDocumentTable)
                .findMany({ where, limit: BATCH_LIMIT });
            isLast = documents.length < BATCH_LIMIT;

            // delete the page
            const deleted = documents.map((document) => document.id);
            if (deleted.length > 0) {
                await this.#database.transaction((transaction) =>
                    SearchProjector.#write(transaction, [], deleted),
                );
            }
        }
    }

    /** Restore the checkpoint and what it records of each type. */
    async #restore(): Promise<void> {
        const saved = await this.#database.log.checkpointState(CHECKPOINT_NAME);
        this.#sequence = Math.max(this.#sequence, saved?.sequence ?? 0);
        for (const [key, value] of Object.entries(saved?.state ?? {})) {
            const indexed = TypeCheckpoint.safeParse(value);
            if (indexed.success) {
                this.#indexed.set(key, indexed.data);
            }
        }
    }

    /** Save the checkpoint at a sequence, which the followed types reached. */
    async #save(database: DatabaseConnection, types: SearchTypes, sequence: number): Promise<void> {
        const state: JsonObject = Object.fromEntries(
            [...this.#indexed].map(([key, indexed]) => [
                key,
                types.byKey.has(key) ? { ...indexed, sequence } : { ...indexed },
            ]),
        );
        const cursor: LogCursor = { name: CHECKPOINT_NAME, tables: types.watched };
        await database.log.advance(cursor, sequence, 0, state);
    }

    /** Record the sequence the followed types reached. */
    #reach(types: SearchTypes, sequence: number): void {
        this.#sequence = sequence;
        for (const key of types.byKey.keys()) {
            const indexed = this.#indexed.get(key);
            if (indexed !== undefined) {
                this.#indexed.set(key, { ...indexed, sequence });
            }
        }
    }

    /** Drain all pending changes up to the current log head. */
    async #drain(): Promise<void> {
        // restore the durable checkpoint once on first run
        if (!this.#isInitialized) {
            await this.#restore();
            this.#isInitialized = true;
        }

        // read the log head before backfilling so newly indexed types start from a consistent sequence
        const types = this.#types;
        const head = await this.#database.log.position();

        // check the declared types against the checkpoint
        let isChanged = false;
        if (this.#checked !== types) {
            isChanged = await this.#check(types, head.sequence);
            this.#checked = types;
        }

        // project the log up to the head, saving the checkpoint with each page
        if (types.watched.length > 0) {
            for await (const { page, through } of this.#pages(
                types,
                this.#sequence,
                head.sequence,
            )) {
                // save a page's changes with their documents
                if (page !== undefined && page.changes.length > 0) {
                    await this.#projectPage(types, page, (database) =>
                        this.#save(database, types, through),
                    );
                    isChanged = false;
                }
                // save the checkpoint of types indexed whole at the end
                else if (page === undefined) {
                    isChanged = true;
                }
                this.#reach(types, through);
            }
        }

        // save the checkpoint when types changed
        if (isChanged) {
            await this.#save(this.#database, types, this.#sequence);
        }
    }

    /** Index the types new to the checkpoint or behind it, and retire the removed ones. */
    async #check(types: SearchTypes, head: number): Promise<boolean> {
        // start an empty index at the log head
        const isEmpty = this.#indexed.size === 0 && this.#sequence === 0;
        const sequence = isEmpty ? head : this.#sequence;
        const late = new Map<number, ObjectType[]>();
        let isChanged = false;
        for (const [key, object] of types.byKey) {
            // index a new or changed type whole
            const fingerprint = searchFingerprint(object);
            const indexed = this.#indexed.get(key);
            if (indexed?.fingerprint !== fingerprint) {
                await this.#backfill(object);
                this.#indexed.set(key, { fingerprint, sequence });
                isChanged = true;
            }
            // collect a type that was absent by the sequence it reached
            else if (indexed.sequence < sequence) {
                late.set(indexed.sequence, [...(late.get(indexed.sequence) ?? []), object]);
            }
        }

        // project what the absent types missed
        for (const [after, objects] of late) {
            const missed = new SearchTypes(objects);
            for await (const { page } of this.#pages(missed, after, sequence)) {
                if (page !== undefined) {
                    await this.#projectPage(missed, page);
                }
            }
            isChanged = true;
        }

        // retire the other types unless their package is missing
        for (const key of [...this.#indexed.keys()].filter((each) => !types.byKey.has(each))) {
            const slash = key.indexOf("/");
            const packageId = PackageId.parse(key.slice(0, slash));
            if (!this.#isMissing(packageId)) {
                await this.#retire(packageId, key.slice(slash + 1));
                this.#indexed.delete(key);
                isChanged = true;
            }
        }
        this.#reach(types, sequence);

        return isChanged;
    }

    /** Read types' log in pages, else index them whole once it is compacted. */
    async *#pages(
        types: SearchTypes,
        after: number,
        head: number,
    ): AsyncGenerator<{ readonly page: ChangePage | undefined; readonly through: number }> {
        let cursor = after;
        while (cursor < head) {
            // read the next page
            let page: ChangePage;
            try {
                page = await this.#database.log.read({
                    after: cursor,
                    tables: types.watched,
                    limit: BATCH_LIMIT,
                });
            } catch (error) {
                if (!DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                    throw error;
                }

                // index the types whole
                for (const object of types.byKey.values()) {
                    await this.#backfill(object);
                }
                yield { page: undefined, through: head };

                return;
            }

            // reach the head with the last page
            const isLast = page.isLast || page.sequence <= cursor;
            cursor = isLast ? Math.max(page.sequence, head) : page.sequence;
            yield { page, through: cursor };
        }
    }

    /** Project one log page into `search_document`, saving the checkpoint in one transaction. */
    async #projectPage(
        types: SearchTypes,
        page: ChangePage,
        save: (database: DatabaseConnection) => Promise<void> = async () => {},
    ): Promise<void> {
        // collect the touched objects
        const targets = new Map<string, SearchTarget>();
        for (const change of page.changes) {
            const row = change.operation === "delete" ? change.before : change.after;
            SearchProjector.#collect(
                types,
                change.table[TABLE].sqlName,
                change.operation,
                row,
                targets,
            );
        }

        // write the documents of all but the last batch, as a page ends with its transaction
        const objects = [...targets.values()];
        while (objects.length > BATCH_LIMIT) {
            const batch = await this.#materialize(objects.splice(0, BATCH_LIMIT), false);
            await this.#database.transaction((transaction) =>
                SearchProjector.#write(transaction, batch.upserts, batch.deleted),
            );
        }

        // write the last ones with the checkpoint
        const { upserts, deleted } = await this.#materialize(objects, false);
        if (upserts.length > 0 || deleted.length > 0) {
            await this.#database.transaction(async (transaction) => {
                await SearchProjector.#write(transaction, upserts, deleted);
                await save(transaction);
            });
        }
        // save the checkpoint alone when no document changed
        else {
            await save(this.#database);
        }
    }

    /** Apply upserts and deletes to `search_document`. */
    static async #write(
        transaction: DatabaseConnection,
        upserts: readonly SearchDocument[],
        deleted: readonly string[],
    ): Promise<void> {
        if (upserts.length > 0) {
            await transaction.upsert(searchDocumentTable, upserts);
        }
        if (deleted.length > 0) {
            await transaction
                .delete(searchDocumentTable)
                .where(inArray(searchDocumentTable.id, deleted));
        }
    }

    /** Collect the touched object identity from one logged row change. */
    static #collect(
        types: SearchTypes,
        tableName: string,
        operation: "insert" | "update" | "delete",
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
            const object = types.byKey.get(`${packageId}/${type}`);
            if (object !== undefined) {
                const documentId = searchDocumentId(packageId, type, id);
                if (!targets.has(documentId)) {
                    targets.set(documentId, { object, scope, id });
                }
            }

            return;
        }

        // map an object table change to its object
        const object = types.byTable.get(tableName);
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
                row: operation === "delete" ? null : row,
            });
        }
    }

    /** Build `search_document` upserts and deletes from log row images. */
    async #materialize(
        targets: readonly SearchTarget[],
        isDiffed: boolean,
    ): Promise<{ readonly upserts: SearchDocument[]; readonly deleted: string[] }> {
        // read existing documents for a backfill
        const snapshot = this.#database.snapshot();
        const existingById = isDiffed
            ? new Map(
                  (
                      await snapshot.read(searchDocumentTable).findMany({
                          where: {
                              id: {
                                  in: targets.map(({ object, id }) =>
                                      searchDocumentId(
                                          object.policy.definition.packageId,
                                          object.name,
                                          id,
                                      ),
                                  ),
                              },
                          },
                      })
                  ).map((row) => [row.id, row]),
              )
            : undefined;

        // group targets by type and scope
        const groups = new Map<
            string,
            { readonly object: ObjectType; readonly scope: string; readonly items: SearchTarget[] }
        >();
        for (const target of targets) {
            const key = `${target.object.policy.definition.packageId}/${target.object.name}/${target.scope}`;
            const existing = groups.get(key);
            if (existing !== undefined) {
                existing.items.push(target);
            } else {
                groups.set(key, { object: target.object, scope: target.scope, items: [target] });
            }
        }

        // build documents from log rows
        const upserts: SearchDocument[] = [];
        const deleted: string[] = [];
        for (const { object, scope, items } of groups.values()) {
            const packageId = object.policy.definition.packageId;
            const rowById = new Map<string, Row | null>();
            const missingIds: string[] = [];
            for (const item of items) {
                if (item.row !== undefined) {
                    rowById.set(item.id, item.row);
                } else {
                    missingIds.push(item.id);
                }
            }
            if (missingIds.length > 0) {
                const rows = await snapshot.ordered(object.table, {
                    where: { scope, id: { in: missingIds } },
                    orderBy: { id: "asc" },
                    limit: missingIds.length,
                });
                for (const row of rows) {
                    const rowId = row["id"];
                    if (typeof rowId === "string") {
                        rowById.set(rowId, row);
                    }
                }
            }

            // load text chunks only for present text-bearing objects
            const presentIds = items
                .filter((item) => {
                    const row = rowById.get(item.id);

                    return row !== undefined && row !== null;
                })
                .map((item) => item.id);
            const chunksByParent = new Map<string, RecordImage<typeof textChunkTable>[]>();
            if (object.text.length > 0 && presentIds.length > 0) {
                const chunks = await snapshot.read(textChunkTable).findMany({
                    where: {
                        scope,
                        parent: { packageId, type: object.name, id: { in: presentIds } },
                    },
                    orderBy: { position: "asc" },
                });
                for (const chunk of chunks) {
                    const list = chunksByParent.get(chunk.parent.id) ?? [];
                    list.push(chunk);
                    chunksByParent.set(chunk.parent.id, list);
                }
            }

            // emit upserts and deletes
            for (const item of items) {
                const documentId = searchDocumentId(packageId, object.name, item.id);
                const before = existingById?.get(documentId) ?? null;
                const current = rowById.get(item.id);
                // drop the document of a gone object or a template
                if (
                    current === undefined ||
                    current === null ||
                    object.lifecycle.isTemplate(current)
                ) {
                    if (!isDiffed || before !== null) {
                        deleted.push(documentId);
                    }
                }
                // write the document of a present object
                else {
                    const after = buildDocument(
                        object,
                        scope,
                        item.id,
                        current,
                        chunksByParent.get(item.id) ?? [],
                    );
                    if (!isDiffed || before === null || !sameDocument(before, after)) {
                        upserts.push(after);
                    }
                }
            }
        }

        return { upserts, deleted };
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
    // read the title by the type's presentation, none for a type titled by its identifier
    const { title: titleField, subtitle: subtitleField } = object.presentation;
    const key = keyOf(object, row);
    const title =
        titleField === undefined ? "" : readFieldText(object, row, chunks, titleField).text;

    // extract subtitle and labels for weight B
    const subtitleSegments: string[] = [];
    if (subtitleField !== undefined) {
        const subtitleText = readFieldText(object, row, chunks, subtitleField).text;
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
    const nodes: TextInlineNode[] = [];
    const seenFields = new Set([titleField, subtitleField]);
    const searchedFields = object.search?.text ?? object.text;
    for (const fieldName of searchedFields) {
        if (seenFields.has(fieldName)) {
            continue;
        }
        seenFields.add(fieldName);
        const value = readFieldText(object, row, chunks, fieldName);
        if (value.text !== "") {
            bodySections.push(value.text);
            nodes.push(...value.nodes);
        }
    }
    const rawBody = bodySections.join("\n");
    const body =
        rawBody.length > MAX_BODY_CHARACTERS ? rawBody.slice(0, MAX_BODY_CHARACTERS) : rawBody;

    // read the creator, parent, facets and lifecycle times
    const { creator, facets } = SearchProjector.facets(object, row);
    const parent = referenceIdOf(row["parentId"]) ?? referenceIdOf(row["parent"]);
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
        key,
        title,
        subtitle,
        body,
        nodes,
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
): { readonly text: string; readonly nodes: readonly TextInlineNode[] } {
    // read a plain field's value
    if (!object.text.includes(fieldName)) {
        return { text: textOf(row[fieldName]), nodes: [] };
    }

    // read a long text's runs as lines
    const runs = chunks.filter((chunk) => chunk.field === fieldName).flatMap((chunk) => chunk.runs);
    let text = "";
    const nodes: TextInlineNode[] = [];
    for (const run of runs) {
        // read live characters
        if ("text" in run) {
            text += typeof run.text === "string" ? TextNode.escape(run.text) : "";
        }
        // read a block node as a line break
        else if (TextNode.isBlock(run.node)) {
            text += TextNode.line(run.node);
        }
        // read an inline node as U+FFFC, and collect it
        else {
            text += TextNode.line(run.node);
            nodes.push(run.node);
        }
    }

    return { text, nodes };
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

/** Extract an object's human identifier key from Numbered or `key`. */
function keyOf(object: ObjectType, row: Row): string {
    // prefer a stored numbered identifier such as TASK-14
    const identifier = textOf(row["identifier"]);
    if (identifier !== "") {
        return identifier;
    }

    // compose a numbered key from prefix or defaultKey when stored identifier is absent
    const number = row["number"];
    if (typeof number === "number") {
        if (object.numbering?.prefix !== undefined) {
            return `${object.numbering.prefix}${number}`;
        }
        if (object.numbering?.defaultKey !== undefined) {
            return `${object.numbering.defaultKey}-${number}`;
        }
    }

    return textOf(row["key"]);
}

/** Compute a stable fingerprint of an object type's search-indexed definition. */
function searchFingerprint(object: ObjectType): string {
    return canonicalize({
        version: PROJECTION_VERSION,
        table: object.table[TABLE].sqlName,
        presentation: {
            title: object.presentation.title ?? null,
            subtitle: object.presentation.subtitle ?? null,
        },
        search: object.search
            ? {
                  text: object.search.text ?? null,
                  filter: object.search.filter ?? null,
              }
            : null,
        text: object.text,
        numbering: object.numbering?.defaultKey ?? null,
    });
}

/** Report whether two search documents have identical indexed columns. */
function sameDocument(left: SearchDocument, right: SearchDocument): boolean {
    return (
        left.key === right.key &&
        left.title === right.title &&
        left.subtitle === right.subtitle &&
        left.body === right.body &&
        JsonValue.equals(left.nodes, right.nodes) &&
        left.creator === right.creator &&
        left.parent === right.parent &&
        left.updatedAt === right.updatedAt &&
        left.archivedAt === right.archivedAt &&
        left.deletedAt === right.deletedAt &&
        JsonValue.equals(left.facets, right.facets)
    );
}
