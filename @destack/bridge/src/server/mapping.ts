import { type ObjectType, TextSpan } from "@destack/object";
import { Markdown } from "@destack/object/markdown";
import type { DeclarationReference } from "@destack/package/declare";
import {
    canonicalize,
    type DigestCrypto,
    Identifier,
    type JsonObject,
    JsonValue,
    present,
    schema,
    type Uuid,
} from "@destack/schema";
import { ObjectReference, type ObjectTypeReference } from "@destack/sync";
import type { Entry } from "../declare/collection.ts";
import type { RecordMapping, SourceDescription } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import { sourceRecord } from "../object/source-record.ts";
import { RecordKey } from "../record/record.ts";

/** The namespace of the identifiers derived for the objects of records. */
const RECORD_NAMESPACE: Uuid = "5b0c3f5e-7d0a-8a41-9c6e-2f4b1d8e7a90";

/** The objects that records fill whose identifiers do not derive from them, by the record's row. */
export type MadeObjects = ReadonlyMap<string, string>;

/** An entry as the object of the source that it fills. */
export interface SourceObject {
    /** The entry. */
    readonly entry: Entry;
    /** The object's type. */
    readonly type: ObjectType;
    /** The object's identifier. */
    readonly id: string;
    /** The identifier of the row that has the record. */
    readonly recordId: string;
    /** The identifier of the object it is in, null for the one the source fills. */
    readonly parentId: string | null;
    /** The objects that must be here first: the one it is in, and the ones its values refer to. */
    readonly requirements: readonly ObjectReference[];
    /** The values of the fields the record fills. */
    readonly values: JsonObject;
}

/** How a source's records become objects, the same in every pass. */
export class SourceMapping {
    /** The source as its app declares it. */
    readonly #description: SourceDescription;
    /** The source, whose identifier the objects' identifiers derive from. */
    readonly #source: Pick<ObjectReference, "id" | "scope">;
    /** Read an object type of the app. */
    readonly #requireType: (reference: ObjectTypeReference) => ObjectType;
    /** The crypto the identifiers derive with. */
    readonly #crypto: DigestCrypto;

    /** Map the records of a source as its app declares it. */
    constructor(options: {
        /** The source as its app declares it. */
        readonly description: SourceDescription;
        /** The source. */
        readonly source: Pick<ObjectReference, "id" | "scope">;
        /** Read an object type of the app. */
        readonly requireType: (reference: ObjectTypeReference) => ObjectType;
        /** The crypto the identifiers derive with. */
        readonly crypto: DigestCrypto;
    }) {
        // set the declaration, the source, the types and the crypto
        this.#description = options.description;
        this.#source = options.source;
        this.#requireType = options.requireType;
        this.#crypto = options.crypto;
    }

    /** Derive the rows of an entry's record, and of the records it is in or refers to. */
    async recordIds(entry: Entry): Promise<string[]> {
        // take the keys of the listed fields alone
        const found = this.#find(entry.record);
        const names = Object.keys(found?.fields ?? {});
        const keys = SourceMapping.#keys(names.map((name) => entry.values[name] ?? null));
        const { record: $record, key, parent } = entry;

        return await Promise.all(
            [{ $record, key }, ...(parent === null ? [] : [parent]), ...keys].map((each) =>
                this.recordId(each),
            ),
        );
    }

    /** Derive the row that has a record. */
    recordId({ $record: record, key }: RecordKey): Promise<string> {
        return this.#identify(sourceRecord.identity, canonicalize(record), key);
    }

    /** Derive the key of an entry for an object that was made here, the same at each try. */
    async keyFor(id: string): Promise<string> {
        const derived = await Identifier.hash(
            sourceRecord.identity,
            RECORD_NAMESPACE,
            canonicalize([this.#source.id, id]),
            this.#crypto,
        );

        return Identifier.uuid(sourceRecord.identifier(derived)).replaceAll("-", "");
    }

    /** Find the record that fills a type, absent for a type the source does not fill. */
    recordOf(type: ObjectType): DeclarationReference | undefined {
        return this.#description.inside.find(({ object }) => type.isTypeOf(object))?.record;
    }

    /** List the fields that a record fills. */
    fields(record: DeclarationReference): readonly string[] {
        return Object.keys(this.#find(record)?.fields ?? {});
    }

    /** Map an entry to the object it fills, absent for a record the app does not list. */
    async map(entry: Entry, made: MadeObjects): Promise<SourceObject | undefined> {
        // find what the record fills
        const found = this.#find(entry.record);
        if (found === undefined) {
            return undefined;
        }
        const type = this.#requireType(found.object);

        // derive the object, the one it is in and the row that has the record
        const { key, parent } = entry;
        const above = parent === null ? null : await this.#reference(parent, made);
        const referred = await Promise.all(
            SourceMapping.#keys(
                Object.keys(found.fields).map((name) => entry.values[name] ?? null),
            ).map((each) => this.#reference(each, made)),
        );
        const own = await this.#reference({ $record: entry.record, key }, made);

        return {
            entry,
            type,
            id: own.id,
            recordId: await this.recordId({ $record: entry.record, key }),
            parentId: above?.id ?? null,
            requirements: [...(above === null ? [] : [above]), ...referred],
            values: await this.objectValues(entry.record, entry.values, made),
        };
    }

    /** Read the values that a record gives the fields it fills, leaving out what it lacks. */
    async objectValues(
        record: DeclarationReference,
        values: JsonObject,
        made: MadeObjects,
    ): Promise<JsonObject> {
        // read nothing of a record the app does not list
        const found = this.#find(record);
        if (found === undefined) {
            return {};
        }
        const type = this.#requireType(found.object);

        // read each listed field in its format
        const read: Record<string, JsonValue> = {};
        for (const [name, format] of Object.entries(found.fields)) {
            const value = values[name];
            if (value !== undefined) {
                read[name] =
                    format === "markdown"
                        ? SourceMapping.#text(type, name, value)
                        : await this.#resolve(value, made);
            }
        }

        return read;
    }

    /** Read the values that some fields of an object give its record. */
    async recordValues(
        record: DeclarationReference,
        values: JsonObject,
        keyOf: (id: string) => Promise<string | undefined>,
    ): Promise<JsonObject> {
        // write each field in its format, leaving out what the source does not list
        const found = present(this.#find(record), `what '${record.name}' fills`);
        const type = this.#requireType(found.object);
        const written: Record<string, JsonValue> = {};
        for (const [name, value] of Object.entries(values)) {
            const format = found.fields[name];
            if (format !== undefined && value !== undefined) {
                written[name] =
                    format === "markdown"
                        ? SourceMapping.markdown(type, name, value)
                        : await this.#record(value, keyOf);
            }
        }

        return written;
    }

    /** Write a text of an object as Markdown, the same for the same content. */
    static markdown(type: ObjectType, name: string, text: JsonValue): string {
        const format = present(type.fields[name]?.textSchema, `the text of '${name}'`);

        return Markdown.stringify(format.nest(schema.array(TextSpan).parse(text ?? [])));
    }

    /** Refer to records where a value refers to objects of the source. */
    async #record(
        value: JsonValue,
        keyOf: (id: string) => Promise<string | undefined>,
    ): Promise<JsonValue> {
        // refer to the record that fills the object, refusing an object without one
        const reference = ObjectReference.safeParse(value);
        if (reference.success) {
            const { packageId, type, id } = reference.data;
            const found = this.#description.inside.find(
                ({ object }) => object.packageId === packageId && object.type === type,
            );
            const key = await keyOf(id);
            if (found === undefined || key === undefined) {
                throw BridgeError.of(
                    "ENTRY_INVALID",
                    `value is invalid: refers to a ${type} that the provider does not have`,
                );
            }

            return { $record: found.record, key };
        }
        // look into a list
        else if (JsonValue.isArray(value)) {
            return await Promise.all(value.map((each) => this.#record(each, keyOf)));
        }
        // look into an object
        else if (JsonValue.isObject(value)) {
            const entries = JsonValue.entries(value).map(
                async ([name, each]) => [name, await this.#record(each, keyOf)] as const,
            );

            return Object.fromEntries(await Promise.all(entries));
        }
        // take a plain value
        else {
            return value;
        }
    }

    /** Find what a record fills in the followed object, absent for one the app does not list. */
    #find(record: DeclarationReference): RecordMapping | undefined {
        const asked = canonicalize(record);

        return this.#description.inside.find((each) => canonicalize(each.record) === asked);
    }

    /** Read Markdown as the text of a field. */
    static #text(type: ObjectType, name: string, value: JsonValue): JsonValue {
        if (typeof value !== "string") {
            throw BridgeError.of("ENTRY_INVALID", `text of '${name}' is invalid: must be Markdown`);
        }

        const text = present(type.fields[name]?.textSchema, `the text of '${name}'`);

        return JsonValue.of(text.flatten(Markdown.parse(value)));
    }

    /** Refer to objects where a value refers to records. */
    async #resolve(value: JsonValue, made: MadeObjects): Promise<JsonValue> {
        // refer to the object that a record fills
        const reference = RecordKey.safeParse(value);
        if (reference.success) {
            return await this.#reference(reference.data, made);
        }
        // look into a list
        else if (JsonValue.isArray(value)) {
            return await Promise.all(value.map((each) => this.#resolve(each, made)));
        }
        // look into an object
        else if (JsonValue.isObject(value)) {
            const entries = JsonValue.entries(value).map(
                async ([name, each]) => [name, await this.#resolve(each, made)] as const,
            );

            return Object.fromEntries(await Promise.all(entries));
        }
        // take a plain value
        else {
            return value;
        }
    }

    /** List the records that a value refers to. */
    static #keys(value: JsonValue): readonly RecordKey[] {
        const reference = RecordKey.safeParse(value);
        if (reference.success) {
            return [reference.data];
        } else if (JsonValue.isArray(value)) {
            return value.flatMap((each) => SourceMapping.#keys(each));
        } else if (JsonValue.isObject(value)) {
            return JsonValue.values(value).flatMap((each) => SourceMapping.#keys(each));
        } else {
            return [];
        }
    }

    /** Find the object that a record fills: one that was made here, else the derived one. */
    async #reference(
        { $record: record, key }: RecordKey,
        made: MadeObjects,
    ): Promise<ObjectReference> {
        // require a record the app lists
        const found = this.#find(record);
        if (found === undefined) {
            throw BridgeError.of(
                "ENTRY_INVALID",
                `entry '${key}' is invalid: the app does not list its record '${record.name}'`,
            );
        }

        // derive the identifier from the record
        const type = this.#requireType(found.object);
        const id =
            made.get(await this.recordId({ $record: record, key })) ??
            (await this.#identify(type.identity, canonicalize(record), key));

        return type.reference(this.#source.scope, id);
    }

    /** Derive an identifier from the source and a record's key. */
    #identify(prefix: string, record: string, key: string): Promise<string> {
        return Identifier.hash(
            prefix,
            RECORD_NAMESPACE,
            canonicalize([this.#source.id, record, key]),
            this.#crypto,
        );
    }
}
