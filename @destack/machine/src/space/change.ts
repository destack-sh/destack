import type { AccessContext } from "@destack/access";
import { type Row, type Table, TABLE } from "@destack/db";
import type { DatabaseSnapshot, RowDifference } from "@destack/db/database";
import type { ObjectDifference } from "@destack/installation/object";
import { SOURCE_LOCALIZATION } from "@destack/locale";
import { type FieldRevision, ObjectAppearance, type ObjectType } from "@destack/object";
import { TrackedHistory } from "@destack/object/server";
import { type JsonObject, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { readable } from "./snapshot.ts";
import type { Space } from "./space.ts";

/**
 * The most objects that a comparison describes.
 *
 * One is about 400 bytes, and 2,000 characters with every text at its most: 2 MB for all.
 */
const MAX_OBJECTS = 1000;

/** The most objects of one type, five screens of rows: past them people read the count. */
const MAX_TYPE_OBJECTS = 100;

/** The most characters of a title or a value, twice those that a row on a wide screen shows. */
const MAX_LENGTH = 200;

/** The most changed fields of an object, those that its row has space for. */
const MAX_FIELDS = 3;

/** A changed object. */
interface ObjectChange<Content> {
    /** What happens to it. */
    readonly kind: ObjectDifference["kind"];
    /** Its row, as the space has it unless it is added. */
    readonly row: Content;
    /** The row that a restore writes over it, absent unless it changes. */
    readonly wanted?: Content;
}

/** Who reads the objects that a comparison describes, and what declares their types. */
interface ObjectChangeReader {
    /** The space. */
    readonly space: Space;
    /** The person. */
    readonly caller: AccessContext;
    /** The snapshot that a restore writes. */
    readonly wanted: DatabaseSnapshot;
    /** Whether the person uploaded the snapshot in a file. */
    readonly isUploader: boolean;
    /** The types that the space serves. */
    readonly types: readonly ObjectType[];
    /** The types of the apps that a file adds. */
    readonly added: readonly ObjectType[];
}

/** The objects changed last of each type, in memory until a comparison answers. */
export class ObjectChangeList {
    /** The objects by the SQL name of the table. */
    readonly #rows = new Map<string, ObjectChange<Row>[]>();
    /** The objects of tables that the space lacks, in JSON form. */
    readonly #encoded = new Map<string, ObjectChange<JsonObject>[]>();
    /** The changed text fields by the identifier of the object, about 100 bytes for each. */
    readonly #texts = new Map<string, Set<string>>();

    /** Add a row that differs. */
    add(table: string, difference: RowDifference): void {
        const { kind, row } = difference;
        if (kind === "changed" && isReturned(difference)) {
            add(this.#rows, table, { kind: "added", row: { ...difference.base, ...row } });
        } else if (kind === "changed") {
            add(this.#rows, table, { kind, row: difference.base, wanted: row });
        } else {
            add(this.#rows, table, { kind: kind === "trashed" ? "deleted" : kind, row });
        }
    }

    /** Add a row of a text, whose object changes with it. */
    addText(table: Table, { row }: RowDifference): void {
        const text = TrackedHistory.textOf(table, row);
        if (text !== undefined) {
            const fields = this.#texts.get(text.id) ?? new Set();
            this.#texts.set(text.id, fields.add(text.field));
        }
    }

    /** Add a row of a table that the space lacks. */
    addEncoded(table: string, change: ObjectChange<JsonObject>): void {
        add(this.#encoded, table, change);
    }

    /** Describe the objects that a person can read, by the SQL name of the table. */
    async describe(reader: ObjectChangeReader): Promise<ReadonlyMap<string, ObjectDifference[]>> {
        // divide the most objects among the types
        const share = Math.floor(MAX_OBJECTS / Math.max(this.#rows.size + this.#encoded.size, 1));
        const limit = Math.min(share, MAX_TYPE_OBJECTS);
        const { space, caller, wanted, isUploader, types, added } = reader;
        const described = new Map<string, ObjectDifference[]>();

        // describe those of the space that the person can read
        const permitted = await readable(space, caller, wanted);
        for (const [name, changes] of this.#rows) {
            const type = typeOf(types, name);
            if (type !== undefined) {
                const { table } = type;
                const listed = latest(changes, limit);
                const rows = await permitted(
                    table,
                    listed.flatMap(({ row, wanted: next }) => [row, next ?? row]),
                );
                const objects = listed
                    .filter(({ row, wanted: next }) => rows.has(row) && rows.has(next ?? row))
                    .map((each) => ({
                        ...differenceOf(type, { ...each, row: table[TABLE].encode(each.row) }),
                        author: authorOf(type, each.row),
                        edit: this.#editOf(type, each),
                    }));
                described.set(name, objects);
            }
        }

        // describe those of the apps that a file adds to who uploaded it
        for (const [name, changes] of isUploader ? this.#encoded : []) {
            const type = typeOf(added, name);
            if (type !== undefined) {
                described.set(
                    name,
                    latest(changes, limit).map((each) => differenceOf(type, each)),
                );
            }
        }

        return described;
    }

    /** Read the fields that a restore changes, as the history of the object writes them. */
    #editOf(type: ObjectType, { row, wanted }: ObjectChange<Row>): ObjectDifference["edit"] {
        // skip an object that is added or deleted
        if (wanted === undefined) {
            return null;
        }

        // compare the values
        const { [TABLE]: table } = type.table;
        const before = table.record(row);
        const after = table.record({ ...row, ...wanted });
        const changed = type.changed(before, after);
        const options = { object: type, before, after, changed };
        const { values } = TrackedHistory.values(type.declared.tracked ?? {}, options);

        // list a field with a long value by its name alone
        const fields = values.flatMap(([name, value]) => {
            const revision = shorten(value);

            return revision === undefined ? [] : [[name, revision] as const];
        });
        const listed = new Set(fields.map(([name]) => name));
        const long = values.flatMap(([name]) => (listed.has(name) ? [] : [name]));
        const texts = [...(this.#texts.get(schema.string().parse(row["id"])) ?? []), ...long];

        // count the fields past the most
        const shown = fields.slice(0, MAX_FIELDS);
        const named = texts.slice(0, MAX_FIELDS - shown.length);

        return {
            edition: type.edition,
            fields: Object.fromEntries(shown),
            texts: named,
            others: fields.length + texts.length - shown.length - named.length,
        };
    }
}

/** Report whether a restore returns an object from the trash. */
export function isReturned(difference: RowDifference): boolean {
    return (
        difference.kind === "changed" &&
        (difference.base["deletedAt"] ?? null) !== null &&
        difference.row["deletedAt"] === null
    );
}

/** Add a change to those of its table, retaining the latest once twice as many are there. */
function add<Content extends Row | JsonObject>(
    tables: Map<string, ObjectChange<Content>[]>,
    table: string,
    change: ObjectChange<Content>,
): void {
    // add it
    const changes = tables.get(table) ?? [];
    changes.push(change);

    // retain the latest
    const isFull = changes.length >= 2 * MAX_TYPE_OBJECTS;
    tables.set(table, isFull ? latest(changes, MAX_TYPE_OBJECTS) : changes);
}

/** List the changes with the latest rows first. */
function latest<Content extends Row | JsonObject>(
    changes: readonly ObjectChange<Content>[],
    limit: number,
): ObjectChange<Content>[] {
    const timeOf = ({ row }: ObjectChange<Content>) => Number(row["updatedAt"]);

    return changes.toSorted((one, other) => timeOf(other) - timeOf(one)).slice(0, limit);
}

/** Read who changed an object last, null for one whose type does not store it. */
function authorOf(type: ObjectType, row: Row): Subject | null {
    const { updatedBy } = type.table[TABLE].record(row);

    return Subject.safeParse(updatedBy).data ?? null;
}

/** Find the type of a table among some types, none for one that the space provisions. */
function typeOf(types: readonly ObjectType[], name: string): ObjectType | undefined {
    return types.find(
        ({ table, provisioned }) => table[TABLE].sqlName === name && provisioned === undefined,
    );
}

/** Cut the texts of a field, absent where it is too long or equal after the cut. */
function shorten({ before, after }: FieldRevision): FieldRevision | undefined {
    // cut both values
    const [former, next] = [before, after].map((value) =>
        typeof value === "string" ? cut(value) : value,
    );
    const revision = { before: former ?? null, after: next ?? null };

    // skip a value without a short form
    const isLong = Object.values(revision).some(
        (value) => typeof value !== "string" && JSON.stringify(value).length > MAX_LENGTH,
    );

    return isLong || revision.before === revision.after ? undefined : revision;
}

/** Cut a text to the most characters. */
function cut(text: string | undefined): string | null {
    return text?.slice(0, MAX_LENGTH).toWellFormed() ?? null;
}

/** Read how a changed object looks, without its author and its fields. */
function differenceOf(
    type: ObjectType,
    { kind, row }: Pick<ObjectChange<JsonObject>, "kind" | "row">,
): ObjectDifference {
    // read its texts and its icon
    const title = ObjectAppearance.titled(type, row, SOURCE_LOCALIZATION);
    const description = ObjectAppearance.description(type, row, SOURCE_LOCALIZATION);
    const own = ObjectAppearance.icon(type, row, SOURCE_LOCALIZATION);

    // replace an image, which only a present object serves
    const { icon: declared } = type.declared;
    const isImage = own !== undefined && "file" in own;
    const fallback = declared === undefined ? undefined : { icon: declared };
    const icon = isImage ? fallback : own;

    return {
        id: schema.string().parse(row["id"]),
        title: cut(title),
        ...(icon === undefined ? {} : { icon }),
        description: cut(description),
        kind,
        author: null,
        updatedAt: schema.number().safeParse(row["updatedAt"]).data ?? null,
        edit: null,
    };
}
