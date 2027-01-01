import { principal } from "@destack/access";
import type { BlobUpload } from "@destack/db/database";
import { Chunk, ObjectFile, type ObjectType, TextSpan } from "@destack/object";
import { Markdown } from "@destack/object/markdown";
import type { DeclarationReference } from "@destack/package/declare";
import {
    canonicalize,
    type DigestCrypto,
    type JsonObject,
    JsonValue,
    present,
    schema,
} from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type Row, Table } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import type { Inclusion, MappingDescription } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import { RecordFile } from "../record/file.ts";
import { RecordKey } from "../record/record.ts";
import type { RecordLookup } from "./lookup.ts";

/** The name and the media type of a file with the HTML of a record. */
const HTML_FILE = { name: "index.html", type: "text/html" };

/** The mapping between a record type and an object type. */
export class RecordMapping {
    /** The record type. */
    readonly record: DeclarationReference;
    /** The object type. */
    readonly object: ObjectType;
    /** The format of each field. */
    readonly formats: MappingDescription["fields"];
    /** Whether `create` accepts the record type. */
    readonly isCreatable: boolean;
    /** The field with the source's object, absent where every object has a parent. */
    readonly #root: string | undefined;
    /** The field with the time to send a new object, absent to send it at once. */
    readonly #createAt: string | undefined;
    /** The object that a new one includes, absent for none. */
    readonly #include: Inclusion | undefined;
    /** The fields that the provider can change. */
    readonly #writable: readonly string[];

    /** Map a record type to an object type. */
    constructor(
        description: MappingDescription,
        object: ObjectType,
        {
            writable,
            isCreatable,
        }: { readonly writable: readonly string[]; readonly isCreatable: boolean },
    ) {
        // store both types and their fields
        this.record = description.type;
        this.object = object;
        this.formats = description.fields;
        this.isCreatable = isCreatable;
        this.#root = description.root;
        this.#createAt = description.createAt;
        this.#include = description.include;
        this.#writable = writable;
    }

    /** The names of the fields. */
    get fields(): readonly string[] {
        return Object.keys(this.formats);
    }

    /** Whether new objects have a planned time. */
    get isPlanned(): boolean {
        return this.#createAt !== undefined;
    }

    /** Read the planned time of a new object. */
    plannedAt(object: Row): number | null {
        return this.#createAt === undefined
            ? null
            : schema.number().nullable().parse(object[this.#createAt]);
    }

    /** Place a new object below the parent, or below the source's object. */
    place(rootId: string, parent: ObjectReference | undefined): JsonObject {
        const root = this.#root === undefined ? {} : { [this.#root]: { id: rootId } };
        const parentId = parent?.id ?? (this.#root === undefined ? rootId : undefined);

        return { ...root, ...(parentId === undefined ? {} : { parent: { id: parentId } }) };
    }

    /** Read the source's object from the root field, absent without the field. */
    rootIdOf(object: Row): string | undefined {
        return this.#root === undefined ? undefined : ObjectReference.parse(object[this.#root]).id;
    }

    /** Read the object that a new one includes, null for a missing one and absent for none. */
    included(object: Row): ObjectReference | null | undefined {
        return this.#include === undefined || object[this.#include.when] !== true
            ? undefined
            : ObjectReference.nullable().parse(object[this.#include.field]);
    }

    /** List the files of an object that the HTML shows. */
    shown(values: JsonObject): readonly RecordFile[] {
        return this.fields
            .filter((name) => this.formats[name] === "files")
            .flatMap((name) => schema.array(RecordFile).parse(values[name] ?? []))
            .filter(({ contentId }) => contentId !== undefined);
    }

    /** Pick the values of the fields, without missing ones. */
    pick(values: JsonObject): JsonObject {
        return Object.fromEntries(
            Object.entries(values).filter(([name]) => this.fields.includes(name)),
        );
    }

    /** Measure some values in bytes, HTML included. */
    size(values: JsonObject): number {
        const { length } = new TextEncoder().encode(canonicalize(values));
        const files = this.fields
            .filter((name) => this.formats[name] === "html" && (values[name] ?? null) !== null)
            .map((name) => ObjectFile.parse(values[name]).size);

        return files.reduce((sum, size) => sum + size, length);
    }

    /** Read the values with the same format in the object and the record. */
    sameValues(values: JsonObject): JsonObject {
        return Object.fromEntries(
            Object.entries(values).filter(([name]) => this.formats[name] === "same"),
        );
    }

    /** List the fields that people can change on both sides. */
    writable(fields: readonly string[] | null): readonly string[] {
        return this.fields.filter(
            (name) => this.#writable.includes(name) && (fields?.includes(name) ?? true),
        );
    }

    /** Make files of the HTML of a record, with the blobs to put before the record is stored. */
    async files(
        values: JsonObject,
        store: Parameters<typeof ObjectFile.text>[2],
        crypto: DigestCrypto,
    ): Promise<{ readonly values: JsonObject; readonly uploads: readonly BlobUpload[] }> {
        // make a file of each text
        const made: Record<string, JsonValue> = {};
        const uploads: BlobUpload[] = [];
        for (const [name, value] of Object.entries(values)) {
            if (this.formats[name] === "html" && typeof value === "string") {
                const written = await ObjectFile.text(value, HTML_FILE, store, crypto);
                made[name] = JsonValue.of(written.file);
                uploads.push(...written.uploads);
            }
        }

        return { values: { ...values, ...made }, uploads };
    }

    /** Read the HTML files of some values as texts. */
    async texts(
        values: JsonObject,
        blobs: Parameters<typeof ObjectFile.read>[1],
    ): Promise<JsonObject> {
        const read: Record<string, JsonValue> = {};
        for (const [name, value] of Object.entries(values)) {
            if (this.formats[name] === "html" && value !== null) {
                const chunks = ObjectFile.read(ObjectFile.parse(value), blobs);
                const bytes = await Array.fromAsync(chunks, (chunk) => new Uint8Array(chunk));
                read[name] = await new Blob(bytes).text();
            }
        }

        return { ...values, ...read };
    }

    /** Convert the values of a record to values of its object. */
    async objectValues(values: JsonObject, lookup: RecordLookup): Promise<JsonObject> {
        return await this.#translate(values, async (name, value) =>
            this.formats[name] === "markdown"
                ? this.#text(name, value)
                : await replace(value, async (each) => {
                      const key = RecordKey.safeParse(each);

                      return key.success ? await lookup.object(key.data) : undefined;
                  }),
        );
    }

    /** Convert the values of an object to values of its record. */
    async recordValues(values: JsonObject, lookup: RecordLookup): Promise<JsonObject> {
        return await this.#translate(values, async (name, value) =>
            this.formats[name] === "markdown"
                ? this.#markdown(name, value)
                : await replace(value, async (each) => {
                      // replace an object reference by a record key
                      const reference = referenceOf(each);
                      if (reference === undefined) {
                          return undefined;
                      }
                      const key = await lookup.key(reference.id);
                      if (key === undefined) {
                          throw BridgeError.of(
                              "RECORD_INVALID",
                              `value is invalid: refers to a ${reference.type} that the provider does not have`,
                          );
                      }

                      return key;
                  }),
        );
    }

    /** List the records that some values refer to. */
    async keys(values: JsonObject): Promise<readonly RecordKey[]> {
        const keys: RecordKey[] = [];
        await replace(pick(values, this.fields), async (each) => {
            const key = RecordKey.safeParse(each);
            if (key.success) {
                keys.push(key.data);
            }

            return key.success ? null : undefined;
        });

        return keys;
    }

    /** List the identifiers of the objects that some values refer to. */
    async objects(values: JsonObject): Promise<readonly string[]> {
        const ids: string[] = [];
        await replace(pick(values, this.fields), async (each) => {
            const reference = referenceOf(each);
            if (reference !== undefined) {
                ids.push(reference.id);
            }

            return reference === undefined ? undefined : null;
        });

        return ids;
    }

    /** Report whether two values of a field are equal. */
    isEqual(name: string, one: JsonValue | undefined, other: JsonValue | undefined): boolean {
        const read = (value: JsonValue) =>
            this.object.text.includes(name) ? this.#markdown(name, value) : canonicalize(value);

        return read(one ?? null) === read(other ?? null);
    }

    /** Convert the value of each field. */
    async #translate(
        values: JsonObject,
        read: (name: string, value: JsonValue) => Promise<JsonValue>,
    ): Promise<JsonObject> {
        const translated: Record<string, JsonValue> = {};
        for (const name of this.fields) {
            const value = values[name];
            if (value !== undefined) {
                translated[name] = await read(name, value);
            }
        }

        return translated;
    }

    /** Read a Markdown string as a text field. */
    #text(name: string, value: JsonValue): JsonValue {
        if (typeof value !== "string") {
            throw BridgeError.of(
                "RECORD_INVALID",
                `text of '${name}' is invalid: must be Markdown`,
            );
        }

        return JsonValue.of(this.#format(name).flatten(Markdown.parse(value)));
    }

    /** Write a text field as a stable Markdown string. */
    #markdown(name: string, value: JsonValue): string {
        const spans = schema.array(TextSpan).parse(value ?? []);

        return Markdown.stringify(this.#format(name).nest(spans));
    }

    /** Read the format of a text field. */
    #format(name: string): NonNullable<ObjectType["fields"][string]["textSchema"]> {
        return present(this.object.fields[name]?.textSchema, `the text of '${name}'`);
    }
}

/** Read a value as a reference to an object other than a contact. */
function referenceOf(value: JsonValue): ObjectReference | undefined {
    const { data } = ObjectReference.safeParse(value);

    return data === undefined || principal.contact.is(data) ? undefined : data;
}

/** Read the values of an object with its texts. */
export async function readValues(view: Snapshot, type: ObjectType, row: Row): Promise<JsonObject> {
    // read the texts from their own table
    const scope = schema.string().parse(row["scope"]);
    const id = schema.string().parse(row["id"]);
    const texts = await Chunk.texts(view, type, scope, id, []);

    return JsonValue.object(JsonValue.of({ ...Table.json(type.table, row), ...texts }));
}

/** Pick values by name, null for a missing value. */
export function pick(values: JsonObject, names: readonly string[]): JsonObject {
    return Object.fromEntries(names.map((name) => [name, values[name] ?? null]));
}

/** Replace nested values by a function. */
async function replace(
    value: JsonValue,
    other: (value: JsonValue) => Promise<JsonValue | undefined>,
): Promise<JsonValue> {
    const replaced = await other(value);
    if (replaced !== undefined) {
        return replaced;
    } else if (JsonValue.isArray(value)) {
        return await Promise.all(value.map((each) => replace(each, other)));
    } else if (JsonValue.isObject(value)) {
        const parts = JsonValue.entries(value).map(
            async ([name, each]) => [name, await replace(each, other)] as const,
        );

        return Object.fromEntries(await Promise.all(parts));
    } else {
        return value;
    }
}
