import { InstallationId } from "@destack/access";
import { account, organization, user } from "@destack/account/object";
import { BucketManifest } from "@destack/bucket/provider";
import { StorageSnapshot } from "@destack/git/host";
import { bucket, database, gitStorage } from "@destack/installation/object";
import { Order, type Row, Table, TABLE } from "@destack/db";
import { SnapshotManifest, SnapshotPage } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { eventSegment, personKey } from "@destack/event";
import type { ContentStore } from "@destack/resource";
import { canonicalize, type Digest, Identifier, present, schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import type { SpaceManifest } from "./manifest.ts";

/** A UUID's canonical text anywhere in a text (RFC 9562 4). */
const UUID_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[78][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gu;

/** The types whose identifiers stay, though a home shares the UUID of its account. */
const PEOPLE = [user, account, organization].map((type) => `${type.identity}-`);

/** The rows sorted at once: identifiers of one millisecond and counter lie within a page. */
const SORTED_ROWS = 1024;

/** The tables whose rows stay in their space: its events, and the keys of the people in them. */
const EVENT_TABLES: ReadonlySet<string> = new Set([
    eventSegment[TABLE].sqlName,
    personKey[TABLE].sqlName,
]);

/** The space that takes a snapshot of another, with what it has before. */
export interface IdentifierTarget {
    /** The space. */
    readonly space: Identifier<"space">;
    /** Its resources by the identifiers of the snapshot's. */
    readonly resources: ReadonlyMap<string, string>;
    /** The identifiers of the rows its installations declare, by `declarationKey`. */
    readonly declared: ReadonlyMap<string, string>;
}

/** Key a row by its table and its declaration, absent for one that a person or object made. */
export function declarationKey(
    table: string,
    row: Row,
    installationId?: string,
): string | undefined {
    const { managerInstallationId, managerPackageId, managerName, managerObject } = row;

    return typeof managerInstallationId === "string" && (managerObject ?? null) === null
        ? canonicalize([
              table,
              installationId ?? managerInstallationId,
              schema.string().parse(managerPackageId),
              schema.string().parse(managerName),
          ])
        : undefined;
}

/** The random bits another space changes in a UUID, apart from bytes 11 to 13. */
interface UuidMask {
    /** The bits of bytes 8 and 9 below the variant. */
    readonly high: number;
    /** The bits of byte 10. */
    readonly middle: number;
    /** The bits of bytes 14 and 15. */
    readonly low: number;
}

/**
 * The identifiers that the objects of a space's snapshot have in another space.
 *
 * A million rows take about 100 MB, as the UUID of each stays in memory.
 */
export class IdentifierMap {
    /** The UUIDs of the snapshot's rows. */
    readonly #rows: ReadonlySet<string>;
    /** The UUIDs of the space, its installations and its resources, each with the other space's. */
    readonly #places: ReadonlyMap<string, string>;
    /** The bits that differ in the UUID of a row. */
    readonly #mask: UuidMask;
    /** The store with the snapshot. */
    readonly #store: Pick<ContentStore, "read" | "write">;
    /** The compression and digests. */
    readonly #environment: Pick<Environment, "compression" | "crypto">;

    /** Map the UUIDs of some rows and places. */
    private constructor(
        rows: ReadonlySet<string>,
        places: ReadonlyMap<string, string>,
        mask: UuidMask,
        store: Pick<ContentStore, "read" | "write">,
        environment: Pick<Environment, "compression" | "crypto">,
    ) {
        // store what the identifiers map to, and what the snapshots are read with
        this.#rows = rows;
        this.#places = places;
        this.#mask = mask;
        this.#store = store;
        this.#environment = environment;
    }

    /** Read the identifiers of a space's snapshot for another space. */
    static async read(
        store: Pick<ContentStore, "read" | "write">,
        manifest: SpaceManifest,
        { space, resources, declared }: IdentifierTarget,
        environment: Pick<Environment, "compression" | "crypto">,
    ): Promise<IdentifierMap> {
        // match the space, its installations by name and its resources
        const { crypto } = environment;
        const places = new Map([[Identifier.uuid(manifest.space), Identifier.uuid(space)]]);
        const installed = new Map<string, string>();
        for (const { id, name } of manifest.installations) {
            const other = await InstallationId.of({ id: space }, name, crypto);
            installed.set(id, other);
            places.set(Identifier.uuid(id), Identifier.uuid(other));
        }
        for (const [from, to] of resources) {
            places.set(uuidOf(from), uuidOf(to));
        }

        // read the identifier of each row with one
        const rows = new Set<string>();
        for (const digest of [manifest.database, ...databasesOf(manifest)]) {
            const { tables } = await SnapshotManifest.read(store, digest);
            for (const [name, { state, pages }] of Object.entries(tables)) {
                const table = Table.describe(state);
                const { key } = table[TABLE];
                if (key.length !== 1 || key[0] !== "id") {
                    continue;
                }
                for (const page of pages) {
                    for (const row of await SnapshotPage.encoded(store, page, environment)) {
                        const [uuid] = schema.string().parse(row["id"]).match(UUID_TEXT) ?? [];
                        if (uuid === undefined) {
                            continue;
                        }

                        // match a declared row with the one the other space declares
                        rows.add(uuid);
                        const manager = row["managerInstallationId"];
                        const declaration = declarationKey(
                            name,
                            Table.decode(table, row),
                            typeof manager === "string" ? installed.get(manager) : undefined,
                        );
                        const other =
                            declaration === undefined ? undefined : declared.get(declaration);
                        if (other !== undefined) {
                            places.set(uuid, uuidOf(other));
                        }
                    }
                }
            }
        }

        // draw the bits that differ from both spaces, the same at each restore
        const pair = new TextEncoder().encode(canonicalize([manifest.space, space]));
        const drawn = new DataView(await crypto.digest("SHA-256", pair));
        const mask = {
            high: drawn.getUint16(0) & 0x3fff,
            middle: drawn.getUint8(2),
            low: drawn.getUint16(3) | 1,
        };

        return new IdentifierMap(rows, places, mask, store, environment);
    }

    /** Store a resource's snapshot with the identifiers of the other space in rows and names. */
    async resource({ resource, snapshot }: SpaceManifest["resources"][number]): Promise<Digest> {
        const type = ObjectTypeReference.key(resource);
        // map the rows of a database
        if (type === ObjectTypeReference.key(database.typeReference)) {
            return this.database(snapshot);
        }
        // map the keys of a bucket's files
        else if (type === ObjectTypeReference.key(bucket.typeReference)) {
            const { catalogue, blobs } = await BucketManifest.read(this.#store, snapshot);

            return BucketManifest.write(this.#store, {
                catalogue: await this.database(catalogue),
                blobs,
            });
        }
        // map the names of repositories
        else if (type === ObjectTypeReference.key(gitStorage.typeReference)) {
            const repositories = Object.entries(await StorageSnapshot.read(this.#store, snapshot));

            return StorageSnapshot.write(
                this.#store,
                Object.fromEntries(repositories.map(([name, each]) => [this.text(name), each])),
            );
        }
        // refuse a resource of a type without snapshots
        else {
            throw new TypeError(
                `cannot map the names of '${resource.id}': its type has no snapshots`,
            );
        }
    }

    /** Store a database's snapshot with the identifiers of the other space, without events. */
    async database(digest: Digest): Promise<Digest> {
        // map each table
        const { position, tables } = await SnapshotManifest.read(this.#store, digest);
        const mapped: SnapshotManifest["tables"] = {};
        for (const [name, { manager, state, pages }] of Object.entries(tables)) {
            // leave out the events
            if (EVENT_TABLES.has(name)) {
                continue;
            }

            // write the rows in pages of their own
            const table = Table.describe(state);
            const written: SnapshotPage[] = [];
            for await (const page of SnapshotPage.split(table, this.#sorted(table, pages))) {
                written.push(await SnapshotPage.write(this.#store, page, this.#environment));
            }
            mapped[name] = { manager, state, pages: written };
        }

        return SnapshotManifest.write(this.#store, { position, tables: mapped });
    }

    /** Read a table's rows with their new identifiers, in the order of their keys. */
    async *#sorted(table: Table, pages: readonly SnapshotPage[]): AsyncGenerator<Row[]> {
        // sort by the key, with the rows that wait for the next page
        const compare = Order.comparator(Order.complete([], table), table);
        let pending: Row[] = [];
        let last: Row | undefined;
        for (const page of pages) {
            // sort the page's rows among those that wait
            const encoded = await SnapshotPage.encoded(this.#store, page, this.#environment);
            const text = this.text(JSON.stringify(encoded));
            const rows = schema.array(schema.jsonObject()).parse(JSON.parse(text));
            pending.push(...rows.map((row) => Table.decode(table, row)));
            pending.sort(compare);

            // pass on all but the last ones, which a row of the next page may precede
            const ready = pending.slice(0, -SORTED_ROWS);
            const [first] = ready;
            if (first !== undefined && last !== undefined && compare(last, first) > 0) {
                throw new RangeError(
                    `cannot sort table '${table[TABLE].sqlName}': its identifiers are too close`,
                );
            }
            pending = pending.slice(-SORTED_ROWS);
            last = ready.at(-1) ?? last;
            yield ready;
        }
        yield pending;
    }

    /** Replace each identifier in a text. */
    text(text: string): string {
        return text.replaceAll(UUID_TEXT, (uuid, offset: number) => {
            // leave a person or an account as they are
            if (PEOPLE.some((prefix) => text.startsWith(prefix, offset - prefix.length))) {
                return uuid;
            }
            const place = this.#places.get(uuid);

            return place ?? (this.#rows.has(uuid) ? this.#changed(uuid) : uuid);
        });
    }

    /** Change a row's UUID, with its time, counter, version, variant and bytes 11 to 13. */
    #changed(uuid: string): string {
        const { high, middle, low } = this.#mask;
        const changed = (start: number, end: number, bits: number) =>
            (Number.parseInt(uuid.slice(start, end), 16) ^ bits)
                .toString(16)
                .padStart(end - start, "0");

        return [
            uuid.slice(0, 19),
            changed(19, 23, high),
            uuid.slice(23, 24),
            changed(24, 26, middle),
            uuid.slice(26, 32),
            changed(32, 36, low),
        ].join("");
    }
}

/** List the snapshots of a space's further databases. */
function databasesOf({ resources }: SpaceManifest): Digest[] {
    const type = ObjectTypeReference.key(database.typeReference);

    return resources.flatMap(({ resource, snapshot }) =>
        ObjectTypeReference.key(resource) === type ? [snapshot] : [],
    );
}

/** Read the UUID a resource's identifier ends with. */
function uuidOf(id: string): string {
    const [uuid] = id.match(UUID_TEXT) ?? [];

    return present(uuid, `the uuid of '${id}'`);
}
