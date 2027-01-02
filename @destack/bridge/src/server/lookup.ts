import type { Snapshot } from "@destack/db/database";
import type { file } from "@destack/object";
import { canonicalize, type DigestCrypto, Identifier, type Uuid } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { BridgeError } from "../error/error.ts";
import { record, type RecordRow } from "../object/record.ts";
import type { CollectionRecord } from "../declare/collection.ts";
import type { Source } from "../object/source.ts";
import { RecordFile } from "../record/file.ts";
import type { RecordKey } from "../record/record.ts";
import type { SourceDeclaration } from "./declaration.ts";

/** The namespace of the identifiers that derive from records. */
const RECORD_NAMESPACE: Uuid = "5b0c3f5e-7d0a-8a41-9c6e-2f4b1d8e7a90";

/** The links between the records and the objects of a source. */
export class RecordLookup {
    /** The view of the database. */
    readonly #view: Pick<Snapshot, "read">;
    /** The source. */
    readonly #source: Pick<Source, "id" | "scope">;
    /** The declarations of the source. */
    readonly declaration: SourceDeclaration;
    /** The crypto for identifiers. */
    readonly #crypto: DigestCrypto;
    /** The rows by type and key, null for a missing row. */
    readonly #rows = new Map<string, RecordRow | null>();

    /** Look up the records of a source in a view. */
    constructor(
        view: Pick<Snapshot, "read">,
        source: Pick<Source, "id" | "scope">,
        declaration: SourceDeclaration,
        crypto: DigestCrypto,
    ) {
        // store the view and the source
        this.#view = view;
        this.#source = source;
        this.declaration = declaration;
        this.#crypto = crypto;
    }

    /** Read the rows of some records in one query. */
    async load(keys: readonly RecordKey[]): Promise<void> {
        // skip cached rows
        const names = keys.map((key) => [RecordLookup.#name(key), key.key] as const);
        const missing = new Map(names.filter(([name]) => !this.#rows.has(name)));
        if (missing.size === 0) {
            return;
        }

        // read rows by key, as an import gives a source another identifier than its records have
        const { id: sourceId, scope } = this.#source;
        const rows = await this.#view.read(record.table).findMany({
            where: { scope, source: { id: sourceId }, key: { in: [...missing.values()] } },
        });
        const found = new Map(
            rows.map((row) => [RecordLookup.#name({ $type: row.type, key: row.key }), row]),
        );

        // refuse a second type for one key
        const other = [...found].find(([name]) => !missing.has(name) && !this.#rows.has(name));
        if (other !== undefined) {
            throw BridgeError.of(
                "RECORD_INVALID",
                `record '${other[1].key}' is invalid: a record of another type has its key`,
            );
        }

        // cache the rows, with null for each missing row
        for (const name of missing.keys()) {
            this.#rows.set(name, found.get(name) ?? null);
        }
    }

    /** Read the row of a record, absent for a new record. */
    async row(key: RecordKey): Promise<RecordRow | undefined> {
        await this.load([key]);

        return this.#rows.get(RecordLookup.#name(key)) ?? undefined;
    }

    /** Find the row of a record by its key, or by the key given to `create`. */
    async find({ type, key, creation }: CollectionRecord): Promise<RecordRow | undefined> {
        // find it by its key
        const row = await this.row({ $type: type, key });
        if (row !== undefined || creation === null) {
            return row;
        }

        // find the row of an unconfirmed creation
        const made = await this.row({ $type: type, key: creation });

        return made?.values === null ? made : undefined;
    }

    /** Derive the identifier of a new record's row. */
    async id({ $type: type, key }: RecordKey): Promise<RecordRow["id"]> {
        return record.identifier(await this.#derive(record.identity, [this.#source.id, type, key]));
    }

    /** Find the object of a record, or derive its identifier. */
    async object(key: RecordKey): Promise<ObjectReference> {
        // require a listed type
        const { $type: type } = key;
        const mapping = this.declaration.mapping(type);
        if (mapping === undefined) {
            throw BridgeError.of(
                "RECORD_INVALID",
                `record '${key.key}' is invalid: the app does not list its type '${type.name}'`,
            );
        }

        // take the object of the row, or derive one
        const { object } = mapping;
        const row = await this.row(key);
        const id =
            row?.parent.id ??
            (await this.#derive(object.identity, [this.#source.id, type, key.key]));

        return object.reference(this.#source.scope, id);
    }

    /** Find the record of an object, absent while the provider has none. */
    async key(objectId: string): Promise<RecordKey | undefined> {
        const { id: sourceId, scope } = this.#source;
        const row = await this.#view.read(record.table).findFirst({
            where: { scope, source: { id: sourceId }, parent: { id: objectId } },
        });

        return row === undefined || row.values === null || row.goneAt !== null
            ? undefined
            : { $type: row.type, key: row.key };
    }

    /** List the identifiers of the files of an object by the keys at the provider. */
    async files(
        objectId: string,
        keys: readonly string[],
    ): Promise<ReadonlyMap<string, ReturnType<typeof file.identifier>>> {
        // read the record of the object
        const { id: sourceId, scope } = this.#source;
        const row = await this.#view.read(record.table).findFirst({
            where: { scope, source: { id: sourceId }, parent: { id: objectId } },
        });

        // derive each identifier from the key
        const ids =
            row === undefined
                ? []
                : keys.map(
                      async (key) =>
                          [key, await RecordFile.identifier(row.id, key, this.#crypto)] as const,
                  );

        return new Map(await Promise.all(ids));
    }

    /** Report whether an object has an unsent change. */
    async isChanged(objectId: string): Promise<boolean> {
        const { id: sourceId, scope } = this.#source;
        const row = await this.#view.read(record.table).findFirst({
            where: { scope, source: { id: sourceId }, parent: { id: objectId } },
        });

        return row !== undefined && row.changedAt !== null;
    }

    /** Derive a stable record key for an object. */
    async keyFor(objectId: string): Promise<string> {
        const id = await this.#derive(record.identity, [this.#source.id, objectId]);

        return Identifier.uuid(record.identifier(id)).replaceAll("-", "");
    }

    /** Write the type and the key of a record as one text. */
    static #name({ $type: type, key }: RecordKey): string {
        return canonicalize([type, key]);
    }

    /** Derive an identifier from the source and some parts. */
    async #derive(prefix: string, parts: readonly unknown[]): Promise<string> {
        return await Identifier.hash(prefix, RECORD_NAMESPACE, canonicalize(parts), this.#crypto);
    }
}
