import type { Snapshot } from "@destack/db/database";
import { canonicalize, type DigestCrypto, Identifier, type Uuid } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { BridgeError } from "../error/error.ts";
import { record, type RecordRow } from "../object/record.ts";
import type { CollectionRecord } from "../declare/collection.ts";
import type { Source } from "../object/source.ts";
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
    /** The rows by identifier, null for a missing row. */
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
        const ids = await Promise.all(
            keys.map(async (key) => [await this.id(key), key.key] as const),
        );
        const missing = new Map(ids.filter(([id]) => !this.#rows.has(id)));
        if (missing.size === 0) {
            return;
        }

        // read rows by key
        const { id: sourceId, scope } = this.#source;
        const rows = await this.#view.read(record.table).findMany({
            where: { scope, source: { id: sourceId }, key: { in: [...missing.values()] } },
        });

        // refuse a second type for one key
        const other = rows.find((row) => !missing.has(row.id) && !this.#rows.has(row.id));
        if (other !== undefined) {
            throw BridgeError.of(
                "RECORD_INVALID",
                `record '${other.key}' is invalid: a record of another type has its key`,
            );
        }

        // cache the rows, with null for each missing row
        for (const id of missing.keys()) {
            this.#rows.set(id, rows.find((row) => row.id === id) ?? null);
        }
    }

    /** Read the row of a record, absent for a new record. */
    async row(key: RecordKey): Promise<RecordRow | undefined> {
        await this.load([key]);

        return this.#rows.get(await this.id(key)) ?? undefined;
    }

    /** Find the row of a provider's record, by its own key or by the key of its creation. */
    async find({ type, key, creation }: CollectionRecord): Promise<RecordRow | undefined> {
        // prefer the row of the record itself
        const row = await this.row({ $type: type, key });
        if (row !== undefined || creation === null) {
            return row;
        }

        // take a row that waits for its record
        const made = await this.row({ $type: type, key: creation });

        return made?.values === null ? made : undefined;
    }

    /** Derive the identifier of a record's row. */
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

    /** Find the record that a new one is in, also one that the provider creates with it. */
    async parentKey(parent: ObjectReference): Promise<RecordKey | undefined> {
        // prefer a record at the provider
        const known = await this.key(parent.id);
        if (known !== undefined) {
            return known;
        }

        // take the key of a record that comes with the first one inside
        const { id: sourceId, scope } = this.#source;
        const row = await this.#view.read(record.table).findFirst({
            where: { scope, source: { id: sourceId }, parent: { id: parent.id } },
        });

        return row === undefined || row.values !== null || !this.isIncluded(parent)
            ? undefined
            : { $type: row.type, key: row.key };
    }

    /** Report whether the provider creates the record of an object with the first one inside. */
    isIncluded(object: ObjectReference): boolean {
        return this.declaration.mappingOf(object)?.isCreatable === false;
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

    /** Derive an identifier from the source and some parts. */
    async #derive(prefix: string, parts: readonly unknown[]): Promise<string> {
        return await Identifier.hash(prefix, RECORD_NAMESPACE, canonicalize(parts), this.#crypto);
    }
}
