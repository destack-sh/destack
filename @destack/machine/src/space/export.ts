import { accessRelationship, principal } from "@destack/access";
import accountPackage from "@destack/account/package";
import { SourceExport } from "@destack/bridge/server";
import { ConnectionCredential } from "@destack/connection/server";
import { connection } from "@destack/connection/object";
import { type ColumnRestore, type Row, TABLE, Table, TableState } from "@destack/db";
import { DatabaseHandle, DatabaseSnapshot, PageWriter, SnapshotPage } from "@destack/db/database";
import { Failure } from "@destack/error";
import { personalKey } from "@destack/event";
import { DatabasePersonalKeyring } from "@destack/event/store";
import { InstallationError } from "@destack/installation/error";
import {
    type Backup,
    build,
    type ExportInstallation,
    GUEST,
    Installation,
    installation,
    installationRevision,
    BackupOmission,
    type TypeCount,
} from "@destack/installation/object";
import { InstallationSource, type ObjectType } from "@destack/object";
import { packageObject } from "@destack/registry/object";
import { PackageId } from "@destack/package";
import { Tarball, TarballEntry } from "@destack/package/archive";
import type { ContentStore } from "@destack/resource";
import { ResourceError } from "@destack/resource/error";
import {
    canonicalize,
    Digest,
    found,
    type Identifier,
    type JsonObject,
    present,
    schema,
} from "@destack/schema";
import { Scope } from "@destack/sync";
import { secret, secretVersion } from "@destack/vault/object";
import { recording } from "../resource/snapshot.ts";
import { AccessField, principalsOf, SpaceDifference } from "./difference.ts";
import {
    ARCHIVE_FORMAT,
    damageOf,
    decompress,
    ExportHeader,
    HEADER_PATH,
    invalid,
    textOf,
} from "./header.ts";
import { BuildRow, InstallationRow, InstallationImport, RevisionRow } from "./installation.ts";
import { presentable, SpaceSnapshot } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** The start of the path of the last entry, the snapshot, before its digest. */
const SNAPSHOT_PATH = "snapshot/";

/** The start of the path of a blob, before its digest. */
const BLOB_PATH = "blob/";

/** The bytes of small blobs an import stores together: 4 MiB, as a snapshot's pages. */
const PACK_BYTES = 4 * 1024 * 1024;

/** How many blobs one read of the store lists, whose digests are 64 KiB. */
const BATCH_BLOBS = 1024;

/** The key that opens a person's values in the history. */
const PersonKey = schema.object({
    /** The person. */
    subject: schema.string(),
    /** The key's identifier. */
    id: schema.uuid(),
    /** When it was made, in Unix milliseconds. */
    createdAt: schema.number().int(),
    /** The bytes, in Base64. */
    key: schema.string(),
});
/** The key that opens a person's values in the history. */
type PersonKey = schema.Infer<typeof PersonKey>;

/** What the last entry says: the snapshot, with its rows and the keys of people in place. */
const ArchiveSnapshot = SpaceSnapshot.omit({ database: true, ancestors: true }).extend({
    /** The digest of the first entry. */
    header: Digest,
    /** The rows of the space's database. */
    rows: DatabaseSnapshot,
    /** The tables of the rows, which a space without their app lacks. */
    tables: schema.array(TableState),
    /** The keys of the people in its history. */
    people: schema.array(PersonKey),
});
/** What the last entry says: the snapshot, with its rows and the keys of people in place. */
type ArchiveSnapshot = schema.Infer<typeof ArchiveSnapshot>;

/** The value of an encrypted column in a file, readable without the key of its space. */
const ReadableValue = schema.object({
    /** How the column encrypts it. */
    encryption: schema.enum(["randomized", "deterministic"]),
    /** The value. */
    value: schema.json(),
});

/** Whom a relationship in a snapshot gives access to, and what to. */
const RelationshipRow = schema.looseObject({
    /** The scope of the subject. */
    subjectScope: schema.string(),
    /** The subject. */
    subjectId: schema.string(),
    /** The type of the subject. */
    subjectType: schema.string(),
    /** The package of the object's type. */
    objectPackageId: schema.string(),
    /** The type of the object. */
    objectType: schema.string(),
    /** The object. */
    objectId: schema.string(),
    /** The relation, null for a role. */
    relation: schema.string().nullable(),
    /** The digest of the link's secret, null for a share without a link. */
    linkDigest: schema.string().nullable(),
});

/** The file of a space: a finished backup with all its content, without secrets. */
export class SpaceExport {
    /** The space whose store has the content. */
    readonly #space: Space;
    /** The keys of the people in its history. */
    readonly #personal: DatabasePersonalKeyring;

    /** Write and read files in a space's store. */
    constructor(space: Space) {
        const { database, machine } = space;
        this.#space = space;
        this.#personal = new DatabasePersonalKeyring(
            database,
            machine.keyring,
            database.state.environment,
        );
    }

    /** Write a finished backup as a compressed file. */
    write(
        backup: Pick<Backup, "id" | "title" | "createdAt" | "copiedAt" | "omitted" | "snapshot">,
    ): ReadableStream<Uint8Array<ArrayBuffer>> {
        const { compression } = this.#space.database.state.environment;

        return Tarball.gzip(this.#entries(backup), compression);
    }

    /** Store the content of a file, and list its snapshot and blobs as a backup has them. */
    async read(file: AsyncIterable<Uint8Array>): Promise<{
        readonly header: ExportHeader;
        readonly digest: Digest;
        readonly blobs: Digest[];
    }> {
        try {
            return await this.#read(file);
        } catch (cause) {
            throw damageOf(cause);
        }
    }

    /** Store the content of a file whose entries are whole. */
    async #read(file: AsyncIterable<Uint8Array>): ReturnType<SpaceExport["read"]> {
        // read the header first
        const { compression, crypto } = this.#space.database.state.environment;
        await using entries = Tarball.read(decompress(file, compression));
        const header = await ExportHeader.read(entries);

        // store the blobs, many small ones together
        const { store, blobs } = recording(this.#space.blobs);
        const gathered = new Map<Digest, Uint8Array<ArrayBuffer>>();
        let size = 0;
        const flush = async () => {
            await store.fetch([...gathered.keys()], {
                batch: async function* (digests) {
                    for (const digest of digests) {
                        const bytes = found(gathered, digest);
                        yield { digest, size: bytes.byteLength, body: new Blob([bytes]).stream() };
                    }
                },
            });
            gathered.clear();
            size = 0;
        };
        let last: TarballEntry | undefined;
        for (let next = await entries.next(); next.done !== true; next = await entries.next()) {
            // end at the snapshot
            const entry = next.value;
            if (entry.path.startsWith(SNAPSHOT_PATH)) {
                last = entry;
                break;
            }

            // store a large blob alone
            const digest = digestOf(entry.path);
            if (entry.size > PACK_BYTES) {
                await store.write(entry.body, digest).catch((cause: unknown) => {
                    throw ResourceError.is(cause, "DIGEST_INVALID")
                        ? invalid(
                              `file is invalid: '${entry.path}' has other content than its digest`,
                              { cause },
                          )
                        : cause;
                });
                continue;
            }

            // gather a small one, refusing other bytes than its digest has
            const bytes = await TarballEntry.bytes(entry);
            if ((await Digest.of(bytes, crypto)) !== digest) {
                throw invalid(`file is invalid: '${entry.path}' has other content than its digest`);
            }
            gathered.set(digest, bytes);
            size += bytes.byteLength;
            if (size >= PACK_BYTES) {
                await flush();
            }
        }
        await flush();
        if (last === undefined) {
            throw invalid(`file is invalid: ends without '${SNAPSHOT_PATH}'`);
        }

        // read the snapshot
        const text = await textOf(last);
        if (last.path !== `${SNAPSHOT_PATH}${await Digest.of(text, crypto)}`) {
            throw invalid(`file is invalid: '${last.path}' has other content than its digest`);
        }
        const {
            header: described,
            rows,
            tables,
            people,
            ...snapshot
        } = ArchiveSnapshot.parse(JSON.parse(text));
        if (described !== (await Digest.json(header, crypto))) {
            throw invalid(`file is invalid: '${HEADER_PATH}' has other content than its digest`);
        }

        // require every blob of the rows
        const listed = Object.values(rows.tables).flat();
        const missing = await this.#space.blobs.missing(listed.map(({ blob }) => blob));
        if (missing.length > 0) {
            throw invalid(`file is invalid: lacks '${BLOB_PATH}${String(missing[0])}'`);
        }

        // write the rows with values encrypted for this space
        const { blobs: own } = this.#space;
        const objects = await this.#objects(snapshot.types);
        const declared = new Map(objects.map(({ table }) => [table[TABLE].sqlName, table]));
        const states = tables.map((state) => [state.table.name, Table.describe(state)] as const);
        const archive = { tables: new Map(states), declared, space: header.space };
        const read = await this.#encryptPages(rows, archive, own);

        // refuse other content than its header, which a person confirms, but for Destack's own types
        const content = await this.#contentOf({ ...snapshot, space: header.space }, rows);
        const { builtins } = this.#space.machine.distribution;
        const [shown, actual] = [header, content].map(
            ({ contents, installations, people: named }) =>
                new Set(
                    [
                        ...contents.filter(({ packageId }) => !builtins.has(packageId)),
                        ...installations,
                        ...named,
                    ].map((each) => canonicalize(each)),
                ),
        );
        if (shown?.symmetricDifference(actual ?? new Set()).size !== 0) {
            throw invalid(`file is invalid: '${HEADER_PATH}' differs from its content`);
        }

        // seal the keys of people
        const keys = { [personalKey[TABLE].sqlName]: await this.#seal(people, own) };
        const written = {
            ...rows,
            tables: { ...read.tables, ...keys },
            editions: {
                ...read.editions,
                [personalKey[TABLE].sqlName]: personalKey[TABLE].edition,
            },
        };
        const digest = await SpaceSnapshot.write(store, {
            ...snapshot,
            space: header.space,
            ancestors: header.ancestors,
            database: await DatabaseSnapshot.write(store, written),
        });

        // list the blobs, with the pages of the space in place of those of the file
        const pages = Object.values(written.tables).flat();
        const replaced = new Set(listed.map(({ blob }) => blob));
        const others = blobs.difference(replaced);

        return {
            header,
            digest,
            blobs: [...new Set([...others, ...pages.map(({ blob }) => blob)])],
        };
    }

    /** Write the rows of a file with values encrypted for this space, and without other access. */
    async #encryptPages(
        snapshot: DatabaseSnapshot,
        file: {
            readonly tables: ReadonlyMap<string, Table>;
            readonly declared: ReadonlyMap<string, Table>;
            readonly space: string;
        },
        store: Pick<ContentStore, "fetch">,
    ): Promise<Pick<DatabaseSnapshot, "tables" | "editions">> {
        // describe the tables as the space does, and those that it lacks as the file does
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const own = await DatabaseHandle.states(database);
        const described = new Map([
            ...file.tables,
            ...own.map((state) => [state.table.name, Table.describe(state)] as const),
        ]);
        const writer = new PageWriter(store, environment);
        const written: DatabaseSnapshot["tables"] = {};
        const editions = { ...snapshot.editions };
        const installed = await this.#installed(snapshot);
        const sources = await this.#sources(snapshot);
        for (const [name, pages] of Object.entries(snapshot.tables)) {
            // refuse a table that no file has
            const table = described.get(name);
            if (table === undefined || !isArchived(table)) {
                throw invalid(`file is invalid: has an unexpected table '${name}'`);
            }

            // leave the pages of a table that a file has as it is
            if (!isConverted(table) && !InstallationImport.has(table)) {
                written[name] = pages;
                continue;
            }

            // write the rows of the others
            const encrypt = (row: JsonObject) => this.#encrypt(table, row);
            const installable = file.declared.get(name) ?? table;
            const read = async function* () {
                for await (const encoded of DatabaseSnapshot.encoded(
                    blobs,
                    snapshot,
                    table,
                    environment,
                )) {
                    yield encoded
                        .filter((row) => !isShare(table, row, file.space))
                        .map((row) => (SourceExport.has(table) ? sources.row(table, row) : row))
                        .filter((row) => row !== undefined)
                        .map((row) => Table.decode(table, encrypt(row)))
                        .map((row) => installed.row(installable, row))
                        .filter((row) => row !== undefined);
                }
            };
            written[name] = [];
            for await (const page of SnapshotPage.split(table, read())) {
                written[name].push(await writer.write(page));
            }
            editions[name] = table[TABLE].edition;
        }
        await writer.flush();

        return { tables: written, editions };
    }

    /** Find the sources that a file has. */
    async #sources(snapshot: DatabaseSnapshot): Promise<SourceExport> {
        // read the sources
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const pages = DatabaseSnapshot.encoded(blobs, snapshot, SourceExport.table, environment);
        const rows = (await Array.fromAsync(pages)).flat();

        return new SourceExport(rows, environment.clock.now());
    }

    /** Find how the space imports the installations of a file. */
    async #installed(snapshot: DatabaseSnapshot): Promise<InstallationImport> {
        // read the rows
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const rowsOf = async <Named>(table: Table, parse: (row: JsonObject) => Named) => {
            const pages = DatabaseSnapshot.encoded(blobs, snapshot, table, environment);

            return (await Array.fromAsync(pages)).flat().map((row) => parse(row));
        };
        const [rows, revisions, builds, access] = await Promise.all([
            rowsOf(installation.table, (row) => InstallationRow.parse(row)),
            rowsOf(installationRevision.table, (row) => RevisionRow.parse(row)),
            rowsOf(build.table, (row) => BuildRow.parse(row)),
            rowsOf(accessRelationship, (row) => row),
        ]);

        // find the code and the trust of each installation
        const byId = new Map(builds.map((each) => [each.id, each]));
        const ran = new Map(revisions.map(({ id, buildId }) => [id, byId.get(buildId)]));
        const releases = await this.#releases(
            rows.map((row) => {
                const { id, packageId, currentId, deployedId } = row;
                const last = ran.get(currentId ?? deployedId ?? "");

                return {
                    id,
                    packageId,
                    last,
                    source: InstallationImport.source(row.source, last, byId),
                };
            }),
        );

        // record the builds of releases again, but for those that it installs as builds
        const retained = new Set<string | undefined>(
            [...releases.values()].map(({ source }) =>
                source.kind === "build" ? source.build : undefined,
            ),
        );
        const recorded = builds.filter(
            ({ id, source }) => source.kind === "release" && !retained.has(id),
        );

        return new InstallationImport({
            installations: releases,
            builds: new Set(recorded.map(({ id }) => id)),
            secrets: new Set(
                access
                    .filter(({ subjectType }) => subjectType === principal.installation.name)
                    .filter(({ objectType }) => objectType === secret.name)
                    .filter(({ relation }) => relation === "custodian")
                    .map(({ objectId }) => objectId),
            ),
        });
    }

    /** Find the release of each installation, or the build that ran where nobody has it. */
    async #releases(
        installations: readonly {
            readonly id: string;
            readonly packageId: PackageId;
            readonly last: BuildRow | undefined;
            readonly source: InstallationSource;
        }[],
    ): Promise<InstallationImport["installations"]> {
        // read the accredited publishers once, as soon as a release needs them
        const { machine } = this.#space;
        let reading: Promise<ReadonlySet<Identifier<"account">>> | undefined;
        const accredited = () => (reading ??= this.#accredited());

        // decide each one by its own source, as an install does
        const decide = async ({
            packageId,
            last,
            source,
        }: (typeof installations)[number]): Promise<Pick<Installation, "source" | "trust">> => {
            // isolate a build
            if (source.kind === "build" || source.kind === "checkout") {
                return { source, trust: "untrusted" };
            }
            // trust what this machine ships
            else if (source.kind === "distribution") {
                if (machine.distribution.release(packageId) !== undefined) {
                    return { source, trust: "trusted" };
                }
            }
            // trust a release by its publisher
            else {
                const trust = await this.#releaseTrust(packageId, source, accredited);
                if (trust !== undefined) {
                    return { source, trust };
                }
            }

            // isolate the build that ran where the machine has its image
            const image = last?.image ?? null;
            const isLoadable = image !== null && (await this.#space.isLoadable(image));

            return {
                source:
                    last !== undefined && isLoadable ? { kind: "build", build: last.id } : source,
                trust: "untrusted",
            };
        };

        // decide all at once
        const decided = installations.map(async (each) => [each.id, await decide(each)] as const);

        return new Map(await Promise.all(decided));
    }

    /** Read the publishers that Destack accredits. */
    async #accredited(): Promise<ReadonlySet<Identifier<"account">>> {
        const accounts = (await this.#space.machine.session()).client(accountPackage);
        const listed = await accounts.accreditation.findMany({});

        return new Set(listed.map(({ account }) => account.id));
    }

    /** Find the trust of a release by its publisher, absent where no registry has it. */
    async #releaseTrust(
        packageId: PackageId,
        source: Extract<InstallationSource, { kind: "release" | "channel" }>,
        accredited: () => Promise<ReadonlySet<Identifier<"account">>>,
    ): Promise<Installation["trust"] | undefined> {
        const { machine } = this.#space;
        try {
            // find the release
            if ((await machine.cache.release(packageId, source)) === undefined) {
                return undefined;
            }

            // compare its publisher with the space's account and the accredited ones
            const publisher = await machine.directory.owner(packageObject, packageId);
            const owner = await this.#space.account();

            return Installation.trust(
                present(publisher, `the publisher of '${packageId}'`),
                owner,
                await accredited(),
            );
        } catch (cause) {
            // refuse a registry that does not answer
            if (Failure.isTransient(Failure.of(cause))) {
                const message = `registry is unavailable: cannot read '${packageId}'`;
                throw InstallationError.of("REGISTRY_UNAVAILABLE", message, { cause });
            }
            throw cause;
        }
    }

    /** Encrypt the values that an app restores, refusing one that is not readable. */
    #encrypt(table: Table, row: JsonObject): JsonObject {
        // encrypt each value
        const { cipher } = this.#space.database.state;
        const written = { ...row };
        for (const [property, name, restore] of encryptedOf(table)) {
            // leave out a value that the app does not restore
            if (restore === "none") {
                delete written[property];
                continue;
            }
            const value = row[property];
            if (value === null || value === undefined) {
                continue;
            }
            const { data: readable } = ReadableValue.safeParse(value);
            if (readable === undefined) {
                throw unencrypted(table, name);
            }
            const key = present(cipher, "the key of the database");
            written[property] = key.encrypt(readable.value, name, readable.encryption);
        }

        return written;
    }

    /** Write a row for a file with the readable values that its app restores. */
    #decrypt(table: Table, row: JsonObject): JsonObject {
        // decrypt each value
        const { cipher } = this.#space.database.state;
        const written = { ...row };
        for (const [property, name, restore] of encryptedOf(table)) {
            // leave out a value that the file lacks
            if (restore === "none") {
                delete written[property];
                continue;
            }
            const text = schema.string().nullish().parse(row[property]);
            if (text !== null && text !== undefined) {
                const key = present(cipher, "the key of the database");
                written[property] = {
                    encryption: key.encryption(text),
                    value: schema.json().parse(key.decrypt(text, name)),
                };
            }
        }

        return written;
    }

    /** Refuse a row of a file with a readable value that its app declares encrypted. */
    static requireEncrypted({ database }: Space, table: Table, row: Row): void {
        for (const [property, name] of encryptedOf(table)) {
            const text = row[property];
            if (text === null || text === undefined) {
                continue;
            }
            try {
                present(database.state.cipher, "the key of the database").decrypt(
                    schema.string().parse(text),
                    name,
                );
            } catch (cause) {
                throw unencrypted(table, name, { cause });
            }
        }
    }

    /** List the entries of a finished backup. */
    async *#entries(backup: Parameters<SpaceExport["write"]>[0]): AsyncGenerator<TarballEntry> {
        // read the snapshot
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const digest = present(backup.snapshot, `the snapshot of '${backup.id}'`);
        const {
            database: rows,
            ancestors: source,
            ...snapshot
        } = await SpaceSnapshot.read(blobs, digest);
        const stored = await DatabaseSnapshot.read(blobs, rows);
        const listed = await SpaceSnapshot.blobs(this.#space, digest);
        const { position, tables } = stored;
        const states = await DatabaseHandle.states(database);
        const applied = new Map(states.map((state) => [state.table.name, Table.describe(state)]));
        const ancestors = source ?? (await this.#ancestors());

        // describe the file
        const header: ExportHeader = {
            format: ARCHIVE_FORMAT.tag,
            space: snapshot.space,
            ancestors,
            title: backup.title,
            createdAt: backup.copiedAt ?? backup.createdAt,
            size: await blobs.size(listed),
            ...(await this.#contentOf(snapshot, {
                ...stored,
                tables: Object.fromEntries(
                    Object.entries(tables).filter(([name]) => {
                        const table = applied.get(name);

                        return table !== undefined && isArchived(table);
                    }),
                ),
            })),
            omitted: [
                ...(await this.#omitted(stored)),
                ...(await this.#withheld(snapshot, stored, applied)),
                ...(await this.#shared(snapshot, ancestors, stored)),
                ...(await this.#purged(snapshot, stored, applied)),
                ...backup.omitted.filter(({ kind }) => kind === "file"),
            ],
        };
        const encoder = new TextEncoder();
        const described = `${JSON.stringify(header, undefined, 2)}\n`;
        yield TarballEntry.of(HEADER_PATH, encoder.encode(described));

        // write the pages with encrypted values and access anew
        const written: DatabaseSnapshot["tables"] = {};
        const editions = { ...stored.editions };
        const replaced = new Set<Digest>([digest, rows]);
        const sources = await this.#sources(stored);
        for (const [name, pages] of Object.entries(tables)) {
            // leave out a table that belongs to the space alone
            const table = applied.get(name);
            if (table === undefined || !isArchived(table)) {
                pages.forEach(({ blob }) => replaced.add(blob));
                continue;
            }
            if (!isConverted(table)) {
                written[name] = pages;
                continue;
            }
            written[name] = [];
            editions[name] = table[TABLE].edition;
            pages.forEach(({ blob }) => replaced.add(blob));
            for await (const encoded of DatabaseSnapshot.encoded(
                blobs,
                stored,
                table,
                environment,
            )) {
                const changed = encoded
                    .filter((row) => !isShare(table, row, snapshot.space))
                    .map((row) => (SourceExport.has(table) ? sources.row(table, row) : row))
                    .filter((row) => row !== undefined)
                    .map((row) => this.#decrypt(table, row));
                if (changed.length > 0) {
                    const text = canonicalize(changed);
                    const copy = await SnapshotPage.compress({ text }, environment);
                    written[name].push(copy.page);
                    yield TarballEntry.of(`${BLOB_PATH}${copy.page.blob}`, copy.bytes);
                }
            }
        }

        // write the other blobs as they are
        const others = listed.filter((each) => !replaced.has(each));
        for (let start = 0; start < others.length; start += BATCH_BLOBS) {
            const batch = blobs.batch(others.slice(start, start + BATCH_BLOBS));
            for await (const { digest: each, size, body } of batch) {
                yield { path: `${BLOB_PATH}${each}`, size, body };
            }
        }

        // end with the snapshot
        const content = {
            header: await Digest.json(header, environment.crypto),
            ...snapshot,
            rows: { position, tables: written, editions },
            tables: states.filter(({ table }) => Object.hasOwn(written, table.name)),
            people: await this.#people(stored),
        } satisfies ArchiveSnapshot;
        const last = encoder.encode(JSON.stringify(content));
        const path = `${SNAPSHOT_PATH}${await Digest.of(last, environment.crypto)}`;
        yield TarballEntry.of(path, last);
    }

    /** List what a person sees of the rows of a file: the objects, the apps, and who is named. */
    async #contentOf(
        { space, types }: Pick<SpaceSnapshot, "space" | "types">,
        rows: DatabaseSnapshot,
    ): Promise<Pick<ExportHeader, "contents" | "installations" | "people">> {
        // read the apps first without those every space has, as they and the space are no people
        const { blobs, database, machine } = this.#space;
        const { environment } = database.state;
        const { builtins } = machine.distribution;
        const installations: ExportInstallation[] = [];
        const own = new Set<string>([space]);
        for await (const page of DatabaseSnapshot.encoded(
            blobs,
            rows,
            installation.table,
            environment,
        )) {
            for (const row of page) {
                own.add(schema.string().parse(row["id"]));
                const isBuiltin = builtins.has(PackageId.parse(row["packageId"]));
                const listed = SpaceDifference.installation(row);
                installations.push(
                    ...listed.filter(({ code }) => !isBuiltin || code !== "destack"),
                );
            }
        }

        // read a table that this engine declares at its edition, and another one as it was written
        const read = async function* (name: string, table: Table | undefined) {
            if (table !== undefined) {
                yield* DatabaseSnapshot.encoded(blobs, rows, table, environment);

                return;
            }
            for (const page of rows.tables[name] ?? []) {
                yield await SnapshotPage.encoded(blobs, page, environment);
            }
        };

        // count the objects of each type, and an object once for each that has access by a field
        const objects = await this.#objects(types);
        const contents: TypeCount[] = [];
        const people = new Map<string, number>();
        for (const [name, type] of Object.entries(types)) {
            const served = builtins.has(type.packageId)
                ? objects.find(({ table }) => table[TABLE].sqlName === name)
                : undefined;
            const isRelationship = name === accessRelationship[TABLE].sqlName;
            const fields = served === undefined ? undefined : AccessField.of(served);
            let count = 0;
            for await (const page of read(name, served?.table)) {
                for (const row of page) {
                    count += (row["deletedAt"] ?? null) === null ? 1 : 0;
                    const named = fields?.map((each) => each.principal(row));
                    for (const id of new Set(isRelationship ? [] : (named ?? principalsOf(row)))) {
                        if (id !== undefined && !own.has(id)) {
                            people.set(id, (people.get(id) ?? 0) + 1);
                        }
                    }
                }
            }
            if (count > 0) {
                contents.push({ ...type, count });
            }
        }

        return {
            contents: presentable(contents, objects, this.#space),
            installations: installations.toSorted((one, other) =>
                one.name.localeCompare(other.name, "en"),
            ),
            people: [...people].map(([id, count]) => ({ id, count })),
        };
    }

    /** List the types that the space serves, and those of each builtin that it lacks. */
    async #objects(types: SpaceSnapshot["types"]): Promise<readonly ObjectType[]> {
        // find the builtins with rows whose types the space does not serve
        const { machine } = this.#space;
        const { objects } = await this.#space.store();
        const packages = new Set<string>(objects.map((each) => each.package.id));
        const lacking = new Set(
            Object.values(types)
                .map(({ packageId }) => packageId)
                .filter((packageId) => !packages.has(packageId)),
        );

        // read the types from the builds that the machine ships
        const servers = await Promise.all(
            [...machine.distribution.builtins]
                .filter(([packageId]) => lacking.has(packageId))
                .map(async ([, { image }]) => await machine.cache.server(image)),
        );

        return [
            ...objects,
            ...servers.flatMap((server) =>
                server === undefined ? [] : Object.values(server.package.objects),
            ),
        ];
    }

    /** List the scopes above the space, its account first. */
    async #ancestors(): Promise<string[]> {
        const { database, id } = this.#space;
        const [row] = await Scope.read(database.snapshot(), [id]);

        return [...present(row, `the scope '${id}'`).ancestors];
    }

    /** List the connections and secrets whose values a file lacks. */
    async #omitted(snapshot: DatabaseSnapshot): Promise<BackupOmission[]> {
        // read the secrets with a value
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const read = async (table: Table): Promise<Row[]> => {
            const { ciphertext } = table[TABLE];
            const rows = DatabaseSnapshot.rows(blobs, snapshot, ciphertext, environment);

            return (await Array.fromAsync(rows)).flat();
        };
        const versions = await read(secretVersion.table);
        const valued = new Set(
            versions.filter((row) => row["content"] !== null).map((row) => row["parentId"]),
        );

        // list the connections, then the secrets that no connection has
        const connections = (await read(connection.table)).map(({ id, title }) => ({
            kind: "connection" as const,
            count: 1,
            id: schema.string().parse(id),
            title: schema.string().parse(title ?? id),
        }));
        const connected = new Set<unknown>(
            connections.map(({ id }) => ConnectionCredential.secret(id)),
        );
        const secrets = (await read(secret.table))
            .filter(({ id, deletedAt }) => valued.has(id) && deletedAt === null)
            .filter(({ id }) => !connected.has(id))
            .map(({ id, name }) => ({
                kind: "secret" as const,
                count: 1,
                id: schema.string().parse(id),
                title: schema.string().parse(name),
            }));

        // list the sources that the file lacks
        const sources = (await read(SourceExport.table))
            .filter((row) => !SourceExport.isIncluded(SourceExport.table[TABLE].encode(row)))
            .map(({ id, title }) => ({
                kind: "connection" as const,
                count: 1,
                id: schema.string().parse(id),
                title: schema.string().parse(title ?? id),
            }));

        return [
            ...connections.filter(({ id }) => valued.has(ConnectionCredential.secret(id))),
            ...sources,
            ...secrets,
        ];
    }

    /** List the sensitive fields whose values a file lacks, refusing one that needs a value. */
    async #withheld(
        { types }: Pick<SpaceSnapshot, "types">,
        rows: DatabaseSnapshot,
        applied: ReadonlyMap<string, Table>,
    ): Promise<BackupOmission[]> {
        // find the tables with such fields
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const omissions: BackupOmission[] = [];
        for (const [name, table] of applied) {
            const isListed = isArchived(table) && !isAccess(table);
            const encrypted = isListed ? encryptedOf(table) : [];
            const fields = encrypted.filter(([, , restore]) => restore === "none");
            if (fields.length === 0) {
                continue;
            }

            // count the values of each a page at a time, without those of objects in the trash
            const object = types[name]?.type ?? name;
            const needed = fields.find(
                ([property]) => table[TABLE].columns[property]?.definition.nullable === false,
            );
            const counts = new Map<string, number>();
            for await (const page of DatabaseSnapshot.encoded(blobs, rows, table, environment)) {
                if (needed !== undefined && page.length > 0) {
                    throw InstallationError.of(
                        "DEFINITION_INVALID",
                        `field '${needed[0]}' of object '${object}' is invalid: requires a value, which a file lacks without restore 'all'`,
                    );
                }
                const live = page.filter((row) => (row["deletedAt"] ?? null) === null);
                for (const [property] of fields) {
                    const count = live.filter((row) => (row[property] ?? null) !== null).length;
                    counts.set(property, (counts.get(property) ?? 0) + count);
                }
            }

            // list the fields with values
            for (const [property, count] of counts) {
                if (count > 0) {
                    const title = `${object} ${property}`;
                    omissions.push({ kind: "secret", id: `${name}/${property}`, title, count });
                }
            }
        }

        return omissions;
    }

    /** List the apps whose tables the space no longer has, with their objects. */
    async #purged(
        { types }: Pick<SpaceSnapshot, "types">,
        rows: DatabaseSnapshot,
        applied: ReadonlyMap<string, Table>,
    ): Promise<BackupOmission[]> {
        // find the tables of each app
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const absent = Object.entries(types).filter(([name]) => !applied.has(name));
        const tables = Map.groupBy(absent, ([, { packageId }]) => packageId);

        // count the objects of each installed one
        const read = DatabaseSnapshot.rows(blobs, rows, installation.table, environment);
        const installed = (await Array.fromAsync(read)).flat();
        const omissions: BackupOmission[] = [];
        for (const { id, name, packageId } of installed) {
            const purged = tables.get(PackageId.parse(packageId)) ?? [];
            const counts = await Promise.all(
                purged.map(([table]) => DatabaseSnapshot.count(blobs, rows, environment, table)),
            );
            if (purged.length > 0) {
                omissions.push({
                    kind: "installation",
                    id: schema.string().parse(id),
                    title: schema.string().parse(name),
                    count: counts.reduce((total, each) => total + each, 0),
                });
            }
        }

        return omissions;
    }

    /** List the members of the space, and the objects that people or links have access to. */
    async #shared(
        { space, types }: Pick<SpaceSnapshot, "space" | "types">,
        ancestors: readonly string[],
        rows: DatabaseSnapshot,
    ): Promise<BackupOmission[]> {
        // group the access by object, without what the space and its own person have
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const applied = new Map(
            (await DatabaseHandle.applied(database)).map((table) => [table[TABLE].sqlName, table]),
        );
        const read = async (table: Table): Promise<JsonObject[]> => {
            const encoded = DatabaseSnapshot.encoded(blobs, rows, table, environment);

            return (await Array.fromAsync(encoded)).flat();
        };
        const access = await read(accessRelationship);
        const own = new Set([space, ...ancestors]);
        const shares = access
            .filter((row) => isShare(accessRelationship, row, space))
            .map((row) => RelationshipRow.parse(row))
            .filter((row) => !own.has(row.objectId))
            .filter((row) => row.linkDigest !== null || !own.has(row.subjectId))
            .filter(({ relation }) => relation !== GUEST);
        const members = new Set(
            access
                .filter((row) => isShare(accessRelationship, row, space))
                .map((row) => RelationshipRow.parse(row))
                .filter((row) => row.objectId === space && !own.has(row.subjectId))
                .map((row) => row.linkDigest ?? row.subjectId),
        );
        const shared: BackupOmission[] =
            members.size === 0
                ? []
                : [{ kind: "member", id: space, title: space, count: members.size }];
        for (const [name, type] of Object.entries(types)) {
            // find the title of each object
            const ofType = shares.filter(
                (row) => row.objectType === type.type && row.objectPackageId === type.packageId,
            );
            const objects = Map.groupBy(ofType, (row) => row.objectId);
            const table = applied.get(name);
            for (const row of objects.size === 0 || table === undefined ? [] : await read(table)) {
                const object = schema.string().parse(row["id"]);
                const granted = objects.get(object);
                if (granted !== undefined) {
                    const title = [row["title"], row["name"]].find(
                        (each) => typeof each === "string",
                    );
                    const subjects = granted.map((each) => each.linkDigest ?? each.subjectId);
                    shared.push({
                        kind: "share",
                        id: object,
                        title: schema.string().parse(title ?? object),
                        count: new Set(subjects).size,
                    });
                }
            }
        }

        return shared;
    }

    /** Read the keys of people. */
    async #people(rows: DatabaseSnapshot): Promise<PersonKey[]> {
        // read the keys
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const people: PersonKey[] = [];
        for await (const page of DatabaseSnapshot.rows(blobs, rows, personalKey, environment)) {
            for (const row of page) {
                const stored = Table.completeRow(personalKey, row);
                const { subject, id, createdAt } = stored;
                const key = (await this.#personal.unseal(stored)).toBase64();
                people.push({ subject, id, createdAt, key });
            }
        }

        return people;
    }

    /** Store the keys of people in a page, sealed for this machine. */
    async #seal(
        people: readonly PersonKey[],
        store: Pick<ContentStore, "fetch">,
    ): Promise<SnapshotPage[]> {
        // write no page for a history without people
        if (people.length === 0) {
            return [];
        }

        // seal each key
        const sealed: JsonObject[] = [];
        for (const { subject, id, createdAt, key } of people) {
            const bytes = await this.#personal.seal(subject, id, Uint8Array.fromBase64(key));
            sealed.push(personalKey[TABLE].encode({ subject, id, sealed: bytes, createdAt }));
        }

        // write them together
        const writer = new PageWriter(store, this.#space.database.state.environment);
        const page = await writer.write({ text: canonicalize(sealed) });
        await writer.flush();

        return [page];
    }
}

/** Report whether a file has the rows of a table. */
export function isArchived(table: Table): boolean {
    return !["none", "owned"].includes(table[TABLE].restore) || SourceExport.has(table);
}

/** Report whether a file has other rows of a table than its space. */
function isConverted(table: Table): boolean {
    return isAccess(table) || SourceExport.has(table) || encryptedOf(table).length > 0;
}

/** Report whether a row gives people access, or anyone with a link, and no app or object. */
function isShare(table: Table, row: JsonObject, space: string): boolean {
    if (!isAccess(table)) {
        return false;
    }
    const { linkDigest, subjectId, subjectScope, subjectType } = RelationshipRow.parse(row);
    const isOwn = subjectType === principal.space.name && subjectId === space;

    return linkDigest !== null || (subjectScope !== space && !isOwn);
}

/** Report whether a table has the access to objects. */
function isAccess(table: Table): boolean {
    return table[TABLE].sqlName === accessRelationship[TABLE].sqlName;
}

/** List the encrypted columns by property, with the name of each and which values a file has. */
function encryptedOf(table: Table): (readonly [string, string, ColumnRestore])[] {
    return table[TABLE].entries
        .filter(([, { definition }]) => definition.classification === "sensitive")
        .map(([property, { definition }]) => [
            property,
            definition.name,
            definition.restore ?? "none",
        ]);
}

/** Refuse a value of a file that is readable where its app declares it encrypted. */
function unencrypted(table: Table, name: string, options?: ErrorOptions) {
    return invalid(
        `file is invalid: '${name}' of '${table[TABLE].sqlName}' is not encrypted`,
        options,
    );
}

/** Read the digest in the path of a blob, refusing any other entry. */
function digestOf(path: string): Digest {
    const digest = path.startsWith(BLOB_PATH)
        ? Digest.safeParse(path.slice(BLOB_PATH.length)).data
        : undefined;
    if (digest === undefined) {
        throw invalid(`file is invalid: has an unexpected entry '${path}'`);
    }

    return digest;
}
