import { Row, Table } from "@destack/db";
import type { Snapshot, Transaction } from "@destack/db/database";
import { Chunk, type ObjectType } from "@destack/object";
import { Manager } from "@destack/access";
import type { ObjectStore } from "@destack/object/server";
import type { DeclarationReference } from "@destack/package/declare";
import {
    canonicalize,
    Duration,
    type JsonObject,
    JsonValue,
    present,
    schema,
} from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { COLLECTION_KIND, CollectionDescription, type Entry } from "../declare/collection.ts";
import { SOURCE_KIND, SourceDescription } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import type { SourceRecord } from "../object/source-record.ts";
import type { Source } from "../object/source.ts";
import { SourceMapping } from "./mapping.ts";
import { unavailable } from "./problem.ts";

/** A source with what its app and its bridge declare, as the space runs them. */
export class FollowedSource {
    /** How the app maps the records. */
    readonly mapping: SourceMapping;
    /** What the bridge's collection can do. */
    readonly methods: CollectionDescription["methods"];
    /** The milliseconds between two listings, absent where the bridge declares none. */
    readonly interval: number | undefined;
    /** The space's store. */
    readonly #store: ObjectStore;
    /** The source's identifier. */
    readonly #id: string;

    /** Take what both declare. */
    private constructor(
        store: ObjectStore,
        id: string,
        mapping: SourceMapping,
        { methods, interval }: CollectionDescription,
    ) {
        // read the time between two listings once
        this.#store = store;
        this.#id = id;
        this.mapping = mapping;
        this.methods = methods;
        this.interval = interval === null ? undefined : Duration.milliseconds(interval);
    }

    /** Read what the running releases of the app and the bridge declare. */
    static async open(store: ObjectStore, row: Source): Promise<FollowedSource> {
        // read the release that each package has here
        const { definition, collection, scope, id } = row;
        const release = present(store.release, "the releases of the store");

        // find a declaration in a package that the space runs
        const find = async (kind: string, { packageId, name }: DeclarationReference) => {
            // look into its manifest
            const build = await release(store.database.snapshot(), scope, packageId);
            const found = (await build?.declarations())?.find(
                (each) => each.kind === kind && each.name === name,
            );
            if (found === undefined) {
                throw unavailable("Uninstalled");
            }

            return found.description;
        };
        const declared = CollectionDescription.parse(await find(COLLECTION_KIND.name, collection));

        // map to the types of the app whose object the source fills
        const mapping = new SourceMapping({
            description: SourceDescription.parse(await find(SOURCE_KIND.name, definition)),
            source: { id, scope },
            requireType: (reference) => {
                if (reference.packageId !== row.parent.packageId) {
                    throw BridgeError.of(
                        "ENTRY_INVALID",
                        `type ${reference.type} is invalid: must be of the parent's package`,
                    );
                }

                return store.requireType(reference);
            },
            crypto: store.environment.crypto,
        });

        return new FollowedSource(store, id, mapping, declared);
    }

    /** List the fields that people change on an entry, as the provider changes them too. */
    fields({ record, fields }: Pick<Entry, "record" | "fields">): readonly string[] {
        const changed = this.methods.update?.fields ?? [];

        return this.mapping
            .fields(record)
            .filter((name) => changed.includes(name) && (fields?.includes(name) ?? true));
    }

    /** List the fields that people may change on an object, as its manager leaves them. */
    writable(type: ObjectType, row: Row): readonly string[] {
        const record = this.mapping.recordOf(type);

        return record === undefined
            ? []
            : this.fields({ record, fields: null }).filter((field) =>
                  type.isChangeable(row, { field }),
              );
    }

    /** Report whether the source manages the object of a row, which else is the space's own. */
    manages(type: ObjectType, row: Row): boolean {
        if (!type.isDeclarable()) {
            return false;
        }
        const columns = Table.record(type.table, row);

        return Manager.isManaged(columns) && Manager.read(columns)?.object?.id === this.#id;
    }

    /** Find what the provider does not have of an object yet, absent where both are equal. */
    async change(view: Snapshot, record: SourceRecord): Promise<ObjectChange | undefined> {
        // leave one that is no longer there, or that the provider had and the space took over
        const { mapping, methods } = this;
        const type = this.#store.requireType(record.parent);
        const row = await readRow(view, type, record.parent.id);
        const isThere = record.values !== null && record.goneAt === null;
        if (row === undefined || (record.values !== null && !this.manages(type, row))) {
            return undefined;
        }

        // remove one that somebody deleted by itself, never one that went along with another
        if (isTrashed(row)) {
            return isThere && !isTrashedWithParent(row) && methods.remove !== undefined
                ? { method: "remove", values: null }
                : undefined;
        }

        // create one that is new, or that a person took back from the trash
        const current = await objectValues({ view: () => view }, type, row, record.scope);
        if (record.values === null || record.goneAt !== null) {
            return methods.create !== undefined
                ? {
                      method: "create",
                      values: pick(current, mapping.fields(record.record)),
                      parentId: parentIdOf(row),
                  }
                : undefined;
        }

        // change the fields that differ
        const known = await mapping.objectValues(record.record, record.values, new Map());
        const names = this.writable(type, row).filter(
            (name) => !isEqual(type, name, current[name], known[name]),
        );

        return names.length === 0 ? undefined : { method: "update", values: pick(current, names) };
    }
}

/** What the provider does not have of an object yet. */
export type ObjectChange =
    | {
          /** Remove its entry. */
          readonly method: "remove";
          /** It has no values. */
          readonly values: null;
      }
    | {
          /** Create its entry. */
          readonly method: "create";
          /** The object's values. */
          readonly values: JsonObject;
          /** The object that it is in. */
          readonly parentId: string;
      }
    | {
          /** Change its entry. */
          readonly method: "update";
          /** The values that differ. */
          readonly values: JsonObject;
      };

/** Read an object's row, one in the trash too. */
export async function readRow(
    view: Snapshot,
    type: ObjectType,
    id: string,
): Promise<Row | undefined> {
    const row = await view.read(type.table).findFirst({ where: { id } });

    return row === undefined ? undefined : Row.parse(row);
}

/** Read the values of an object with its texts, which its row does not have. */
export async function objectValues(
    transaction: Pick<Transaction, "view">,
    type: ObjectType,
    row: Row,
    scope: string,
): Promise<JsonObject> {
    const id = schema.string().parse(row["id"]);
    const texts = await Chunk.texts(transaction.view(), type, scope, id, []);

    return JsonValue.object(JsonValue.of({ ...Table.json(type.table, row), ...texts }));
}

/** Report whether two values of a field are the same, a text by what it says. */
export function isEqual(
    type: ObjectType,
    name: string,
    one: JsonValue | undefined,
    other: JsonValue | undefined,
): boolean {
    return type.text.includes(name)
        ? SourceMapping.markdown(type, name, one ?? null) ===
              SourceMapping.markdown(type, name, other ?? null)
        : canonicalize(one ?? null) === canonicalize(other ?? null);
}

/** Pick some values by their names, a missing one as null. */
export function pick(values: JsonObject, names: readonly string[]): JsonObject {
    return Object.fromEntries(names.map((name) => [name, values[name] ?? null]));
}

/** Report whether something manages the object of a row. */
export function isManaged(row: Row): boolean {
    return (row["managerInstallationId"] ?? null) !== null;
}

/** Report whether a row went to the trash with the object that it is in. */
export function isTrashedWithParent(row: Row): boolean {
    return row["isTrashedWithParent"] === true;
}

/** Report whether a row is in the trash. */
export function isTrashed(row: Row): boolean {
    return row["deletedAt"] !== null && row["deletedAt"] !== undefined;
}

/** Read the identifier of the object that a row is in. */
export function parentIdOf(row: Row): string {
    return ObjectReference.parse(row["parent"]).id;
}
