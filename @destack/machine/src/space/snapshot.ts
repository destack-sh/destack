import { join } from "node:path";
import { type AccessContext, accessRelationship, TableMapping } from "@destack/access";
import type { CatalogueBucketHost } from "@destack/bucket/catalogue";
import { InstallationError } from "@destack/installation/error";
import { type BackupOmission, SpaceSelection, type TypeCount } from "@destack/installation/object";
import {
    and,
    Condition,
    inArray,
    notInArray,
    type OpenCondition,
    type Row,
    type Table,
    TABLE,
} from "@destack/db";
import { eventSegment } from "@destack/event";
import {
    DatabaseSelection,
    type DatabaseSelectionOptions,
    type DatabaseSnapshotOptions,
    DatabaseHandle,
    DatabaseSnapshot,
    Transaction,
    SnapshotPage,
} from "@destack/db/database";
import { type Environment } from "@destack/environment";
import { Failure } from "@destack/error";
import { type ObjectType, presentableTrait, revision } from "@destack/object";
import type { ContentStore } from "@destack/resource";
import { canonicalize, Digest, Format, schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference, Scope } from "@destack/sync";
import { recording } from "../resource/snapshot.ts";
import { SpaceTransfer } from "../transfer/transfer.ts";
import type { Space } from "./space.ts";

/** The format of a space's snapshot, raised when it or its database's snapshot changes. */
export const SNAPSHOT_FORMAT = new Format("@destack/machine", "snapshot", {
    current: 1,
    oldest: 1,
});

/** A space at one moment. */
const snapshotSchema = schema.object({
    /** The format. */
    format: SNAPSHOT_FORMAT.field(),
    /** The space whose identifiers the rows have, another one for the file of another space. */
    space: schema.identifier("space"),
    /** The scopes above the space of a file, its account first, null for a snapshot made here. */
    ancestors: schema.array(schema.string()).nullable(),
    /** The digest of the snapshot of the space's database, with the tables of its apps. */
    database: Digest,
    /** The object type of each table with rows, by the table's SQL name. */
    types: schema.record(schema.string(), ObjectTypeReference),
    /** The space's resources with content beside that database. */
    resources: schema.array(
        schema.object({
            /** The resource, such as a bucket or a further database. */
            resource: ObjectReference,
            /** Its name, unique among the space's resources of its type. */
            name: schema.string().min(1),
            /** The mark of its content, read before the copy. */
            mark: schema.string(),
            /** The digest of its provider's snapshot. */
            snapshot: Digest,
            /** The digest of the list of the blobs that its snapshot has. */
            blobs: Digest,
        }),
    ),
    /** The objects it was cut to, null for the whole space. */
    selection: SpaceSelection.nullable(),
    /** The number of omitted objects, as the person who cut it cannot read them. */
    omitted: schema.number().int().min(0),
});
/** A space at one moment. */
export type SpaceSnapshot = schema.Infer<typeof snapshotSchema>;

/** A stored snapshot. */
export interface StoredSnapshot {
    /** Its digest. */
    readonly digest: Digest;
    /** The blobs to retain, without the files that a build among them retains. */
    readonly blobs: Digest[];
    /** The bytes of all blobs that it needs. */
    readonly size: number;
    /** The blobs that the space lacks, by table, and the events that only its log has, by kind. */
    readonly missing: BackupOmission[];
}

/** The blobs of a space, with new ones in a temporary directory. */
export class TemporaryBlobs
    implements Pick<ContentStore, "read" | "write" | "fetch">, AsyncDisposable
{
    /** The blobs of the space. */
    readonly #blobs: Space["blobs"];
    /** The directory with a file for each new blob. */
    readonly #directory: string;
    /** The files, and the hashes of the new blobs. */
    readonly #environment: Environment<"files">;
    /** The digests of the new blobs. */
    readonly #digests = new Set<Digest>();

    /** Add new blobs in a directory to those of a space. */
    private constructor(
        blobs: Space["blobs"],
        directory: string,
        environment: Environment<"files">,
    ) {
        this.#blobs = blobs;
        this.#directory = directory;
        this.#environment = environment;
    }

    /** Create the temporary directory. */
    static async open({ blobs, machine }: Space): Promise<TemporaryBlobs> {
        const { environment } = machine;
        const directory = await environment.files.makeTemporaryDirectory("destack-blobs-");

        return new TemporaryBlobs(blobs, directory, environment);
    }

    /** Read a blob from the directory, else from the space. */
    async *read(digest: Digest): AsyncIterable<Uint8Array> {
        if (this.#digests.has(digest)) {
            yield await this.#environment.files.readFile(join(this.#directory, digest));
        } else {
            yield* this.#blobs.read(digest);
        }
    }

    /** Prepare to read some blobs, finding those of the space at once. */
    async reader(digests: readonly Digest[]): Promise<Pick<ContentStore, "read">> {
        const reader = await this.#blobs.reader(
            digests.filter((digest) => !this.#digests.has(digest)),
        );

        return {
            read: (digest) => (this.#digests.has(digest) ? this.read(digest) : reader.read(digest)),
        };
    }

    /** Write a blob into the directory. */
    async write(body: AsyncIterable<Uint8Array>): Promise<Digest> {
        // read the bytes
        const chunks = await Array.fromAsync(body, (chunk) => new Uint8Array(chunk));
        const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
        const digest = await Digest.of(bytes, this.#environment.crypto);

        // write each blob once
        if (!this.#digests.has(digest)) {
            await this.#environment.files.writeFile(join(this.#directory, digest), bytes);
            this.#digests.add(digest);
        }

        return digest;
    }

    /** Copy the blobs that the directory lacks from another store. */
    async fetch(digests: readonly Digest[], source: Pick<ContentStore, "batch">): Promise<void> {
        const missing = digests.filter((digest) => !this.#digests.has(digest));
        for await (const entry of missing.length === 0 ? [] : source.batch(missing)) {
            await this.write(entry.body);
        }
    }

    /** Remove the directory. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#environment.files.remove(this.#directory, { recursive: true, force: true });
    }
}

/** What a snapshot copies. */
export interface SpaceSnapshotOptions {
    /** The buckets, absent for those of the open space. */
    readonly buckets?: CatalogueBucketHost;
}

/** Copy the rows of a space and the scopes below it into a store. */
async function rowsOf(
    space: Space,
    store: Pick<ContentStore, "write" | "fetch">,
    options: Pick<DatabaseSnapshotOptions, "rewrite" | "base">,
): Promise<Digest> {
    // read the space's subtree and applied tables
    const { database } = space;
    const scopes = await Scope.subtree(database.snapshot(), space.id);
    const tables = await DatabaseHandle.applied(database);

    // list the event kinds a restore leaves out
    const excluded = space.events.kinds
        .filter((kind) => kind.table[TABLE].restore === "none")
        .map((kind) => kind.key);

    return await DatabaseHandle.snapshot({ database, tables }, store, {
        where: (table) => {
            // copy every row of a table without scopes, such as the files of builds
            const { columns, sqlName } = table[TABLE];
            if (columns["scope"] === undefined) {
                return undefined;
            }

            // skip the segments of kinds a restore leaves out
            const isScoped = inArray(columns["scope"], scopes);

            return sqlName === eventSegment[TABLE].sqlName
                ? and(isScoped, notInArray(eventSegment.kind, excluded))
                : isScoped;
        },
        ...options,
    });
}

/** A space at one moment. */
export const SpaceSnapshot = Object.assign(snapshotSchema, {
    /** Read the condition of each table with selected objects, refusing a type without a table. */
    conditions(
        types: SpaceSnapshot["types"],
        tables: readonly Table[],
        selection: SpaceSelection,
    ): Map<string, OpenCondition> {
        const applied = new Set(tables.map((table) => table[TABLE].sqlName));

        return new Map(
            selection.map(({ where = {}, ...type }) => {
                // find the table of the type
                const key = ObjectTypeReference.key(type);
                const found = Object.entries(types).find(
                    ([name, each]) => ObjectTypeReference.key(each) === key && applied.has(name),
                );
                if (found === undefined) {
                    throw InstallationError.of(
                        "RESTORE_BLOCKED",
                        `cannot restore objects of '${key}': its app is not installed`,
                    );
                }

                return [found[0], where];
            }),
        );
    },

    /** Store a snapshot under its digest. */
    write(store: Pick<ContentStore, "write">, snapshot: SpaceSnapshot): Promise<Digest> {
        return store.write(new Blob([canonicalize(snapshot)]).stream());
    },

    /** Read a snapshot from a store, refusing one of another format. */
    async read(store: Pick<ContentStore, "read">, digest: Digest): Promise<SpaceSnapshot> {
        const snapshot = await SpaceSnapshot.find(store, digest);
        if (snapshot === undefined) {
            throw InstallationError.of(
                "BACKUP_UNSUPPORTED",
                `snapshot '${digest}' is not supported: not of format '${SNAPSHOT_FORMAT.tag}'`,
            );
        }

        return snapshot;
    },

    /** Read a snapshot from a store, absent for one of another format. */
    async find(
        store: Pick<ContentStore, "read">,
        digest: Digest,
    ): Promise<SpaceSnapshot | undefined> {
        // read the format before the rest
        const chunks = await Array.fromAsync(store.read(digest), (chunk) => new Uint8Array(chunk));
        const parsed: unknown = JSON.parse(await new Blob(chunks).text());
        const { format } = schema
            .looseObject({ format: schema.unknown().exactOptional() })
            .parse(parsed);

        return SNAPSHOT_FORMAT.compare(format) === "readable"
            ? snapshotSchema.parse(parsed)
            : undefined;
    },

    /** Copy the rows of a space alone into a store, without the pages that a backup in it has. */
    async database(
        space: Space,
        store: Pick<ContentStore, "read" | "write" | "fetch">,
        { database }: Pick<SpaceSnapshot, "database">,
    ): Promise<Digest> {
        // copy the rows that changed since the backup
        const base = await DatabaseSnapshot.read(store, database);
        const rows = await rowsOf(space, store, { base });
        const types = typesOf(await space.tables());

        return await SpaceSnapshot.write(store, {
            format: SNAPSHOT_FORMAT.tag,
            space: space.id,
            ancestors: null,
            database: rows,
            types,
            resources: [],
            selection: null,
            omitted: 0,
        });
    },

    /** Copy a space into its blobs: its database at one moment, then each resource at its own. */
    async create(space: Space, { buckets }: SpaceSnapshotOptions = {}): Promise<StoredSnapshot> {
        // write the events that only the log has, listing them when their storage refuses them
        const { database } = space;
        const backlog: BackupOmission[] = [];
        try {
            await space.events.flush();
        } catch (error) {
            if (Failure.isTransient(Failure.of(error))) {
                throw error;
            }
            database.state.scope.captureException(error);
            const counts = await space.events.backlog();
            for (const [kind, count] of [...counts].filter(([, each]) => each > 0)) {
                backlog.push({ kind: "event", id: kind, title: kind, count });
            }
        }

        // copy the rows of the space and the scopes below it, and list the blobs they reference
        const { store, blobs } = recording(space.blobs);
        const retained = new RetainedBlobs();
        const rows = await rowsOf(space, store, {
            rewrite: async (table, row) => {
                retained.add(table, row);

                return row;
            },
        });

        // copy the content of its resources
        const resources: SpaceSnapshot["resources"] = [];
        for (const { reference, name, record, states, snapshotter } of await space.resources(
            buckets,
        )) {
            const mark = await snapshotter.mark(record, states);
            const content = recording(space.blobs);
            const snapshot = await snapshotter.snapshot(record, states, content.store);
            const listed = canonicalize([...content.blobs].toSorted());
            const list = await store.write(new Blob([listed]).stream());
            content.blobs.forEach((each) => blobs.add(each));
            resources.push({ resource: reference, name, mark, snapshot, blobs: list });
        }
        const types = typesOf(await space.tables());
        const digest = await SpaceSnapshot.write(store, {
            format: SNAPSHOT_FORMAT.tag,
            space: space.id,
            ancestors: null,
            database: rows,
            types,
            resources,
            selection: null,
            omitted: 0,
        });

        // list the blobs, and count the missing ones
        const { stored, missing } = await retained.find(space, types);
        const used = stored.filter((each) => retained.isUsed(each));

        return {
            digest,
            blobs: [...blobs.union(new Set(used))],
            size: await space.blobs.size([...blobs.union(new Set(stored))]),
            missing: [...backlog, ...missing],
        };
    },

    /** List every blob that a snapshot needs and the space has. */
    async blobs(space: Space, digest: Digest): Promise<Digest[]> {
        // list the pages, and the content of the resources
        const snapshot = await SpaceSnapshot.read(space.blobs, digest);
        const rows = await DatabaseSnapshot.read(space.blobs, snapshot.database);
        const tables = DatabaseHandle.copied(await DatabaseHandle.applied(space.database));
        const pages = Object.values(rows.tables).flatMap((each) => each.map(({ blob }) => blob));
        const contents = await contentOf(space, snapshot.resources);

        // add the blobs of the rows
        const retained = await retainedOf(space, rows, tables);
        const { stored } = await retained.find(space, snapshot.types);

        return [...new Set([digest, snapshot.database, ...pages, ...contents, ...stored])];
    },

    /** Cut a snapshot to selected objects, without those that a person cannot read. */
    async select(
        space: Space,
        digest: Digest,
        caller: AccessContext,
        selection: SpaceSelection | null = null,
    ): Promise<StoredSnapshot> {
        // select the rows of the apps that the space has
        const { database } = space;
        const { store, blobs } = recording(space.blobs);
        const snapshot = await SpaceSnapshot.read(space.blobs, digest);
        const rows = await DatabaseSnapshot.read(space.blobs, snapshot.database);
        const tables = DatabaseHandle.copied(await DatabaseHandle.applied(database));
        const selected = await DatabaseSelection.of(database, tables, {
            snapshot: rows,
            store: space.blobs,
            permitted: await readable(space, caller, rows),
            ...(selection === null
                ? {}
                : { roots: SpaceSnapshot.conditions(snapshot.types, tables, selection) }),
        });
        const written = await selected.write(store);
        const applied = new Set(tables.map((table) => table[TABLE].sqlName));
        const known = Object.entries(written.tables).filter(([name]) => applied.has(name));
        const cut = { ...written, tables: Object.fromEntries(known) };

        // list the blobs of the rows
        const retained = await retainedOf(space, cut, tables);
        const { stored: found, missing } = await retained.find(space, snapshot.types);

        // list the pages, and the content of the resources of a whole space
        const pages = Object.values(cut.tables).flatMap((each) => each.map(({ blob }) => blob));
        const resources = selection === null ? snapshot.resources : [];
        const contents = await contentOf(space, resources);

        // store the cut
        const omitted = [...selected.omitted.values()].reduce((total, each) => total + each, 0);
        const stored = await SpaceSnapshot.write(store, {
            ...snapshot,
            database: await DatabaseSnapshot.write(store, cut),
            resources,
            selection,
            omitted,
        });
        const all = [...new Set([...blobs, ...pages, ...contents, ...found])];

        return { digest: stored, blobs: all, size: await space.blobs.size(all), missing };
    },

    /** Count the objects of each type outside the trash, with the counts of another snapshot. */
    async contents(
        { blobs, database }: Space,
        digest: Digest,
        before?: { readonly snapshot: Digest; readonly contents: readonly TypeCount[] },
    ): Promise<TypeCount[]> {
        // read the pages of both
        const { environment } = database.state;
        const { types, database: rows } = await SpaceSnapshot.read(blobs, digest);
        const { tables } = await DatabaseSnapshot.read(blobs, rows);
        const base =
            before === undefined
                ? undefined
                : await DatabaseSnapshot.read(
                      blobs,
                      (await SpaceSnapshot.read(blobs, before.snapshot)).database,
                  );
        const known = new Map(
            before?.contents.map((each) => [ObjectTypeReference.key(each), each.count]),
        );
        const count = async (pages: readonly SnapshotPage[]) => {
            let total = 0;
            for (const page of pages) {
                const encoded = await SnapshotPage.encoded(blobs, page, environment);
                total += encoded.filter((row) => (row["deletedAt"] ?? null) === null).length;
            }

            return total;
        };

        // count the pages that one side alone has, or all where those are fewer
        const contents: TypeCount[] = [];
        for (const [name, type] of Object.entries(types)) {
            const pages = tables[name] ?? [];
            const start = known.get(ObjectTypeReference.key(type));
            const former = start === undefined ? [] : (base?.tables[name] ?? []);
            const present = new Set(pages.map(({ blob }) => blob));
            const past = new Set(former.map(({ blob }) => blob));
            const added = pages.filter(({ blob }) => !past.has(blob));
            const removed = former.filter(({ blob }) => !present.has(blob));
            const isIncremental =
                start !== undefined && added.length + removed.length < pages.length;
            const total = isIncremental
                ? start + (await count(added)) - (await count(removed))
                : await count(pages);
            if (total > 0) {
                contents.push({ ...type, count: total });
            }
        }

        return contents;
    },

    /** Report whether the resources of a space changed since a snapshot, by their marks alone. */
    async isStale(space: Space, digest: Digest): Promise<boolean> {
        // compare the mark of each resource
        const { resources } = await SpaceSnapshot.read(space.blobs, digest);
        const marks = new Map(resources.map(({ resource, mark }) => [resource.id, mark]));
        for (const { reference, record, states, snapshotter } of await space.resources()) {
            if (marks.get(reference.id) !== (await snapshotter.mark(record, states))) {
                return true;
            }
        }

        return false;
    },
});

/** Decide which rows of a snapshot a person can read, by the present access and that before. */
export async function readable(
    space: Space,
    caller: AccessContext,
    rows: DatabaseSnapshot,
): Promise<NonNullable<DatabaseSelectionOptions["permitted"]>> {
    // resolve the person in the space and the scopes below it
    const { blobs, database, id: scope } = space;
    const { environment } = database.state;
    const objects = await space.store();
    const authorization = await objects.authorize(Transaction.reading(database), scope, caller);
    const scopes = await Scope.subtree(database.snapshot(), scope);
    const below = await authorization.descend(
        scope,
        scopes.filter((each) => each !== scope),
    );
    const types = new Map(objects.objects.map((type) => [type.table[TABLE].sqlName, type]));

    // read who had access to each object
    const relationships = new Map<unknown, Row[]>();
    for await (const page of DatabaseSnapshot.rows(blobs, rows, accessRelationship, environment)) {
        for (const row of page) {
            const others = relationships.get(row["objectId"]) ?? [];
            others.push(row);
            relationships.set(row["objectId"], others);
        }
    }

    // decide on the rows of a type, those of a gone object by the access it had
    const permittedOf = async (
        type: ObjectType,
        listed: readonly Row[],
        present: ReadonlySet<unknown>,
    ): Promise<ReadonlySet<Row>> => {
        // permit none of a type that nobody reads
        const { authorizer, snapshot } = authorization;
        const mapping = authorizer.schema.mapping(type.typeReference);
        if (mapping === undefined || !Object.hasOwn(type.policy.definition.permissions, "read")) {
            return new Set();
        }
        const placed = listed.filter((row) => {
            const own = TableMapping.scope(mapping, row);

            return own === scope || below.has(own);
        });
        const before = placed.flatMap((row) =>
            present.has(row["id"]) ? [] : (relationships.get(row["id"]) ?? []),
        );
        const { permitted } = await authorization.checkRows(
            type.policy.permission("read"),
            scope,
            placed,
            snapshot.with(new Map([[accessRelationship, before]])),
            below,
        );

        return new Set(placed.filter((_row, index) => permitted.has(index)));
    };

    return async (table, listed) => {
        // permit the rows of no object, and the resources of the space, which only apps read
        const type = types.get(table[TABLE].sqlName);
        if (type === undefined || type.provisioned !== undefined) {
            return new Set(listed);
        }

        // require access to the row of the snapshot, and to the present one
        const current = await database.get(type.table, listed);
        const present = new Set<unknown>(current.map((row) => row["id"]));
        const before = await permittedOf(type, listed, present);
        const now = await permittedOf(type, current, present);
        const permitted = new Set<unknown>([...now].map((row) => row["id"]));

        return new Set(
            [...before].filter((row) => !present.has(row["id"]) || permitted.has(row["id"])),
        );
    };
}

/** Select the counts of the types that people see: those of apps, and the builtin ones shown. */
export function presentable<Count extends ObjectTypeReference>(
    counts: readonly Count[],
    objects: readonly ObjectType[],
    { machine }: Pick<Space, "machine">,
): Count[] {
    const { builtins } = machine.distribution;
    const unseen = new Set(
        objects
            .filter((each) => builtins.has(each.package.id))
            // leave out the history, which belongs to its objects
            .filter((each) => !each.has(presentableTrait) || each.same(revision))
            .map((each) => ObjectTypeReference.key(each.typeReference)),
    );

    return counts.filter((each) => !unseen.has(ObjectTypeReference.key(each)));
}

/** List the object types of some tables, by the SQL name of the table. */
function typesOf(tables: readonly Table[]): SpaceSnapshot["types"] {
    return Object.fromEntries(
        tables.flatMap(({ [TABLE]: { sqlName, restore, tags } }) =>
            tags === undefined || !["all", "missing"].includes(restore)
                ? []
                : [
                      [
                          sqlName,
                          ObjectTypeReference.parse({
                              packageId: tags.where["parentPackageId"],
                              type: tags.where["parentType"],
                          }),
                      ],
                  ],
        ),
    );
}

/** List the blobs of the content of a snapshot's resources. */
async function contentOf(
    { blobs }: Space,
    resources: SpaceSnapshot["resources"],
): Promise<Digest[]> {
    const lists = await Promise.all(
        resources.map(async (each) => [
            each.blobs,
            ...(await blobs.readJson(each.blobs, schema.array(Digest))),
        ]),
    );

    return lists.flat();
}

/** Read the blobs that the rows of a snapshot retain. */
async function retainedOf(
    { blobs, database }: Space,
    snapshot: DatabaseSnapshot,
    tables: readonly Table[],
): Promise<RetainedBlobs> {
    // read the tables with blobs alone
    const retained = new RetainedBlobs();
    const { environment } = database.state;
    for (const table of tables) {
        const hasBlobs = table[TABLE].entries.some(([, { definition }]) => definition.blob);
        const isCopied = snapshot.tables[table[TABLE].sqlName] !== undefined;
        const read =
            hasBlobs && isCopied ? DatabaseSnapshot.rows(blobs, snapshot, table, environment) : [];
        for await (const page of read) {
            page.forEach((row) => {
                retained.add(table, row);
            });
        }
    }

    return retained;
}

/** A file that a row retains, of one or more blobs. */
interface RetainedFile {
    /** The SQL name of the row's table. */
    readonly table: string;
}

/** The blobs that rows retain, without those of rows that are deleted with an unused blob. */
class RetainedBlobs {
    /** The blobs that rows retain for themselves, each with the first file that has it. */
    readonly #used = new Map<Digest, RetainedFile>();
    /** The blobs that rows retain while the blob they are deleted with is used, by that blob. */
    readonly #dependent = new Map<Digest, [Digest, RetainedFile][]>();

    /** Add the blobs of a row. */
    add(table: Table, row: Row): void {
        // read the blobs of each column whose condition holds
        const { sqlName } = table[TABLE];
        const retained = table[TABLE].entries.flatMap(([property, column]) => {
            // skip a column that retains none
            const { blob } = column.definition;
            if (blob === undefined || blob.onDelete === "cascade") {
                return [];
            }

            // decide its condition
            const isRetained =
                blob.while === undefined ||
                Condition.matches(blob.while, table, table[TABLE].encode(row), (name) => {
                    throw new TypeError(
                        `column '${property}' is invalid: has placeholder '${name}'`,
                    );
                });
            if (!isRetained) {
                return [];
            }

            // read the parts of one file, or a file from each blob
            const file = { table: sqlName };
            const isFile = blob.path !== undefined;

            return column
                .digests(row[property])
                .map((digest): [Digest, RetainedFile] => [
                    digest,
                    isFile ? file : { table: sqlName },
                ]);
        });

        // retain them for the row, or for the blob that it is deleted with
        const [owner] = cascadingBlobs(table, row);
        if (owner === undefined) {
            retained.forEach((each) => addBlob(this.#used, each));
        } else if (retained.length > 0) {
            const others = this.#dependent.get(owner) ?? [];
            others.push(...retained);
            this.#dependent.set(owner, others);
        }
    }

    /** Report whether a row retains a blob, false for one that only another blob needs. */
    isUsed(digest: Digest): boolean {
        return this.#used.has(digest);
    }

    /** Find them in a space, and count the files with missing ones by table. */
    async find(
        space: Space,
        types: SpaceSnapshot["types"],
    ): Promise<{ readonly stored: Digest[]; readonly missing: BackupOmission[] }> {
        // find them, normally all stored
        const listed = this.#list();
        const absent = new Set(await space.blobs.missing([...listed.keys()]));
        if (absent.size === 0) {
            return { stored: [...listed.keys()], missing: [] };
        }

        // leave out the images of the machine and of releases, which a registry has
        const { layer } = space.machine.builds;
        const released = await SpaceTransfer.images(space.database.snapshot(), space.id, {
            isReleased: true,
        });
        const isLost = (digest: Digest) =>
            absent.has(digest) && !released.has(digest) && layer.object(digest) === undefined;

        // count each file once
        const files = new Set(
            [...listed].flatMap(([digest, file]) => (isLost(digest) ? [file] : [])),
        );
        const missing = [...Map.groupBy(files, ({ table }) => table)].map(([name, { length }]) => ({
            kind: "file" as const,
            id: name,
            title: types[name]?.type ?? name,
            count: length,
        }));

        return { stored: [...listed.keys()].filter((digest) => !absent.has(digest)), missing };
    }

    /** List them with their files, from the used ones to those that they need. */
    #list(): ReadonlyMap<Digest, RetainedFile> {
        // visit each blob once, as a map goes on with what is added to it
        const listed = new Map(this.#used);
        for (const digest of listed.keys()) {
            this.#dependent.get(digest)?.forEach((each) => addBlob(listed, each));
        }

        return listed;
    }
}

/** Add a blob with its file, unless another file has it. */
function addBlob(blobs: Map<Digest, RetainedFile>, [digest, file]: [Digest, RetainedFile]): void {
    if (!blobs.has(digest)) {
        blobs.set(digest, file);
    }
}

/** List the blobs that a row is deleted with. */
export function cascadingBlobs(table: Table, row: Row): Digest[] {
    return table[TABLE].entries.flatMap(([property, column]) =>
        column.definition.blob?.onDelete === "cascade" ? column.digests(row[property]) : [],
    );
}
