import { BucketManifest } from "@destack/bucket/provider";
import { binary, blob, defineTable, integer, json, TABLE, text } from "@destack/db";
import { DatabaseHandle, SnapshotManifest, SnapshotPage } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { type Environment, Pipe } from "@destack/environment";
import { RepositorySnapshot, StorageSnapshot } from "@destack/git/host";
import { bucket, database, gitStorage } from "@destack/installation/object";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { MemoryContentStore } from "@destack/resource";
import { type Digest, present, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Archive } from "./archive.ts";
import { SpaceManifest } from "./manifest.ts";

/** The space of the snapshots. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The moment of the files. */
const CREATED_AT = 1_790_000_000_000;

/** Letters with a text of any characters, a stamp and a scan. */
const letter = defineTable("letter", {
    /** The letter's identifier. */
    id: text("id").primaryKey(),
    /** The letter's text. */
    body: text("body").notNull(),
    /** The bytes of its stamp. */
    stamp: binary("stamp"),
    /** The number of pages. */
    count: integer("count").notNull(),
});

/** Logins with a password, a table without a log. */
const login = defineTable("login", {
    /** The login's identifier. */
    id: text("id").primaryKey(),
    /** The name of the service. */
    service: json("service", schema.object({ name: schema.string() })).notNull(),
    /** The password. */
    password: text("password").sensitive(),
});

/** Collections, of which there are none. */
const collection = defineTable("collection", {
    /** The collection's identifier. */
    id: text("id").primaryKey(),
    /** The picture of its cover. */
    cover: blob("cover"),
});

/** Snapshot a space with some letters and two logins. */
async function openSpace(count: number) {
    const environment = testSimulation().environment("test");
    const source = await TestDatabase.create([letter, login, collection], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => source.close());

    // write letters with the characters that lines of JSON escape
    const letters = Array.from({ length: count }, (_, index) => ({
        id: `letter-${String(index).padStart(6, "0")}`,
        body: `line\nbreak "quote" \u2028 },{ é 🎈 ${index}`,
        stamp: index % 2 === 0 ? new Uint8Array([index % 256, 0, 255]) : null,
        count: index,
    }));
    for (let start = 0; start < letters.length; start += 500) {
        await source.database.insert(letter).values(letters.slice(start, start + 500));
    }
    await source.database.insert(login).values([
        { id: "a", service: { name: "Bank" }, password: "swordfish" },
        { id: "b", service: { name: "Club" }, password: null },
    ]);

    // snapshot them
    const store = new MemoryContentStore(environment.crypto);
    const rows = await DatabaseHandle.snapshot(
        { database: source.database, tables: [letter, login, collection] },
        store,
    );
    const digest = await SpaceManifest.write(store, {
        space: SPACE,
        installations: [],
        database: rows,
        resources: [],
    });

    return { environment, store, digest };
}

/** Read the digests of each table's pages of rows, by the table's name. */
async function rowsOf(store: MemoryContentStore, digest: Digest) {
    const { database: rows } = await SpaceManifest.read(store, digest);
    const { tables } = await SnapshotManifest.read(store, rows);

    return Object.fromEntries(
        Object.entries(tables).map(([name, { pages }]) => [name, pages.map((page) => page.rows)]),
    );
}

/** Read a file's bytes. */
async function bytesOf(file: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await new Response(file).arrayBuffer());
}

test("write and read a space", async () => {
    // write a space and read it into an empty store
    const { environment, store, digest } = await openSpace(3000);
    const file = await bytesOf(await new Archive(store, environment).write(digest, CREATED_AT));
    const target = new MemoryContentStore(environment.crypto);
    const read = await new Archive(target, environment).read(new Blob([file]).stream());

    // find the same pages of every table without a sensitive value
    const [before, after] = [await rowsOf(store, digest), await rowsOf(target, read)];
    const secret = login[TABLE].sqlName;
    expect({ ...after, [secret]: [] }).toEqual({ ...before, [secret]: [] });
    expect(present(after[letter[TABLE].sqlName], "the letters' pages").length).toBeGreaterThan(5);

    // write the same file again
    const again = await new Archive(target, environment).write(read, CREATED_AT);
    const reread = await new Archive(target, environment).read(again);
    expect(reread).toBe(read);
});

/** Pack entries as a file, given by path. */
function packBytes(
    entries: Readonly<Record<string, Uint8Array>>,
    environment: Pick<Environment, "compression">,
) {
    return Tarball.gzip(
        (async function* () {
            for (const [path, contents] of Object.entries(entries)) {
                yield TarballEntry.of(path, contents);
            }
        })(),
        environment.compression,
    );
}

/** Pack texts as a file, given by path. */
function pack(
    entries: Readonly<Record<string, string>>,
    environment: Pick<Environment, "compression">,
) {
    const encoded: Record<string, Uint8Array> = {};
    for (const [path, contents] of Object.entries(entries)) {
        encoded[path] = new TextEncoder().encode(contents);
    }

    return packBytes(encoded, environment);
}

/** Read a file's entries, by path. */
async function unpackBytes(
    file: ReadableStream<Uint8Array>,
    environment: Pick<Environment, "compression">,
): Promise<Record<string, Uint8Array>> {
    const entries: Record<string, Uint8Array> = {};
    const bytes = Pipe.through(file, environment.compression.decompress("gzip"));
    for await (const entry of Tarball.read(bytes)) {
        entries[entry.path] = await TarballEntry.bytes(entry);
    }

    return entries;
}

/** Read a file's entries as text, by path. */
async function unpack(
    file: ReadableStream<Uint8Array>,
    environment: Pick<Environment, "compression">,
): Promise<Record<string, string>> {
    const entries = await unpackBytes(file, environment);

    return Object.fromEntries(
        Object.entries(entries).map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]),
    );
}

test("leave out sensitive values", async () => {
    // write a space with one letter and a password
    const { environment, store, digest } = await openSpace(1);
    const file = await new Archive(store, environment).write(digest, CREATED_AT);
    const { "space.json": header = "", ...rows } = await unpack(file, environment);

    // list the rows without the password, and what is left out
    const { omitted, space, createdAt, format, tables } = schema
        .looseObject({ tables: schema.record(schema.string(), schema.looseObject({})) })
        .parse(JSON.parse(header));
    const counts = Object.fromEntries(
        Object.entries(tables).map(([name, table]) => [name, table["count"]]),
    );
    expect({ rows, counts, omitted, space, createdAt, format }).toEqual({
        rows: {
            "object/@destack/machine/letter.jsonl":
                '{"body":"line\\nbreak \\"quote\\" \u2028 },{ é 🎈 0","count":0,"id":"letter-000000","stamp":"AAD/"}\n',
            "object/@destack/machine/login.jsonl":
                '{"id":"a","service":{"name":"Bank"}}\n{"id":"b","password":null,"service":{"name":"Club"}}\n',
        },
        counts: {
            [letter[TABLE].sqlName]: 1,
            [login[TABLE].sqlName]: 2,
            [collection[TABLE].sqlName]: 0,
        },
        omitted: [{ table: login[TABLE].sqlName, column: "password", count: 1 }],
        space: SPACE,
        createdAt: CREATED_AT,
        format: "destack.machine.archive/1",
    });
});

test("leave out rows that stay in their space, and the links to them", async () => {
    // store an account with a current key
    const environment = testSimulation().environment("test");
    const key = defineTable("key", { id: text("id").primaryKey() }, { snapshot: "space" });
    const member = defineTable("member", {
        id: text("id").primaryKey(),
        current: text("current").references(() => key.id),
    });
    const tables = [key, member];
    const source = await TestDatabase.create(tables, { environment, isMigrated: true });
    onTestFinished(() => source.close());
    await source.database.insert(key).values([{ id: "first" }, { id: "second" }]);
    await source.database.insert(member).values([
        { id: "a", current: "second" },
        { id: "b", current: null },
    ]);

    // write its file
    const store = new MemoryContentStore(environment.crypto);
    const digest = await SpaceManifest.write(store, {
        space: SPACE,
        installations: [],
        database: await DatabaseHandle.snapshot({ database: source.database, tables }, store),
        resources: [],
    });
    const file = await new Archive(store, environment).write(digest, CREATED_AT);
    const { "space.json": header = "", ...rows } = await unpack(file, environment);

    // list the rows without the link, and what is left out
    const { omitted, tables: listed } = schema
        .looseObject({ tables: schema.record(schema.string(), schema.json()) })
        .parse(JSON.parse(header));
    expect({ rows, omitted, tables: Object.keys(listed) }).toEqual({
        rows: { "object/@destack/machine/member.jsonl": '{"id":"a"}\n{"current":null,"id":"b"}\n' },
        omitted: [
            { table: member[TABLE].sqlName, column: "current", count: 1 },
            { table: key[TABLE].sqlName, count: 2 },
        ],
        tables: [member[TABLE].sqlName],
    });
});

test("refuse a damaged file", async () => {
    // write a space
    const { environment, store, digest } = await openSpace(200);
    const file = await bytesOf(await new Archive(store, environment).write(digest, CREATED_AT));
    const entries = await unpack(new Blob([file]).stream(), environment);
    const { "space.json": header = "", ...rows } = entries;

    // change a byte in the middle
    const changed = file.slice();
    const middle = Math.floor(file.byteLength / 2);
    changed[middle] = present(changed[middle], "the middle byte") ^ 1;

    // read files with a fault each
    const [first, second] = ["a", "b"].map(
        (id) => `${JSON.stringify({ id, body: "", count: 1 })}\n`,
    );
    const letters = "object/@destack/machine/letter.jsonl";
    const read = (stream: ReadableStream<Uint8Array>) =>
        refusal(new Archive(new MemoryContentStore(environment.crypto), environment).read(stream));
    expect({
        cut: await read(new Blob([file.subarray(0, middle)]).stream()),
        changed: await read(new Blob([changed]).stream()),
        text: await read(new Blob(["a letter"]).stream()),
        headless: await read(pack(rows, environment)),
        unexpected: await read(pack({ ...entries, "object/other.jsonl": "{}\n" }, environment)),
        line: await read(pack({ "space.json": header, [letters]: "{}\nletter\n" }, environment)),
        missing: await read(pack({ "space.json": header }, environment)),
        fewer: await read(pack({ "space.json": header, [letters]: `${first}` }, environment)),
        order: await read(
            pack({ "space.json": header, [letters]: `${second}${first}` }, environment),
        ),
        twice: await read(
            pack({ "space.json": header, [letters]: `${first}${first}` }, environment),
        ),
        end: await read(pack({ "space.json": header, [letters]: '{"id":"a"' }, environment)),
    }).toEqual({
        cut: ["BAD_REQUEST", "ARCHIVE_INVALID", "file is invalid: is cut or damaged"],
        changed: ["BAD_REQUEST", "ARCHIVE_INVALID", "file is invalid: is cut or damaged"],
        text: ["BAD_REQUEST", "ARCHIVE_INVALID", "file is invalid: is cut or damaged"],
        headless: [
            "BAD_REQUEST",
            "ARCHIVE_INVALID",
            "file is invalid: starts without 'space.json'",
        ],
        unexpected: [
            "BAD_REQUEST",
            "ARCHIVE_INVALID",
            "file is invalid: has an unexpected entry 'object/other.jsonl'",
        ],
        line: [
            "BAD_REQUEST",
            "ARCHIVE_INVALID",
            `file is invalid: line 2 of '${letters}' is no row`,
        ],
        missing: ["BAD_REQUEST", "ARCHIVE_INVALID", `file is invalid: lacks '${letters}'`],
        fewer: [
            "BAD_REQUEST",
            "ARCHIVE_INVALID",
            `file is invalid: '${letters}' has 1 of 200 rows`,
        ],
        order: [
            "BAD_REQUEST",
            "ARCHIVE_INVALID",
            `file is invalid: line 2 of '${letters}' is out of order at the key ["a"]`,
        ],
        twice: [
            "BAD_REQUEST",
            "ARCHIVE_INVALID",
            `file is invalid: line 2 of '${letters}' repeats the key ["a"]`,
        ],
        end: ["BAD_REQUEST", "ARCHIVE_INVALID", `file is invalid: '${letters}' ends within line 1`],
    });
});

/** Snapshot a space with a picture, a further database, a bucket and a repository. */
async function openResources() {
    // write a collection with a cover, and a login in a further database
    const environment = testSimulation().environment("test");
    const store = new MemoryContentStore(environment.crypto);
    const [cover, file, packed] = await Promise.all(
        ["cover", "file", "pack"].map((name) => store.write(new Blob([name]).stream())),
    );
    const source = await TestDatabase.create([login, collection], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => source.close());
    await source.database
        .insert(collection)
        .values({ id: "travel", cover: present(cover, "cover") });
    await source.database
        .insert(login)
        .values({ id: "a", service: { name: "Bank" }, password: "swordfish" });
    const snapshot = (table: typeof login | typeof collection) =>
        DatabaseHandle.snapshot({ database: source.database, tables: [table] }, store);
    const [rows, further] = [await snapshot(collection), await snapshot(login)];

    // take the same rows as a bucket's catalogue, and a repository with a pack
    const files = await BucketManifest.write(store, {
        catalogue: further,
        blobs: [present(file, "file")],
    });
    const repository = await RepositorySnapshot.write(store, {
        head: "refs/heads/main",
        references: {},
        packs: [{ name: "pack-1", blob: present(packed, "pack") }],
    });
    const repositories = await StorageSnapshot.write(store, { notes: repository });
    const resources = [
        {
            resource: database.reference(SPACE, database.generateId(environment)),
            name: "further",
            snapshot: further,
        },
        {
            resource: bucket.reference(SPACE, bucket.generateId(environment)),
            name: "files",
            snapshot: files,
        },
        {
            resource: gitStorage.reference(SPACE, gitStorage.generateId(environment)),
            name: "repositories",
            snapshot: repositories,
        },
    ];
    const digest = await SpaceManifest.write(store, {
        space: SPACE,
        installations: [],
        database: rows,
        resources,
    });

    return { environment, store, digest };
}

test("write and read a space's resources", async () => {
    // write a space and read it into an empty store
    const { environment, store, digest } = await openResources();
    const file = await bytesOf(await new Archive(store, environment).write(digest, CREATED_AT));
    const target = new MemoryContentStore(environment.crypto);
    const read = await new Archive(target, environment).read(new Blob([file]).stream());

    // find the rows and the repository as they were, and the rows with a password as another snapshot
    const [before, after] = [
        await SpaceManifest.read(store, digest),
        await SpaceManifest.read(target, read),
    ];
    const isSame = after.resources.map(
        ({ snapshot }, index) => snapshot === before.resources[index]?.snapshot,
    );
    expect({ database: after.database, isSame }).toEqual({
        database: before.database,
        isSame: [false, false, true],
    });

    // read the content of every kind
    const contents: Record<string, string> = {};
    for await (const each of SpaceManifest.blobs(target, read, environment)) {
        contents[each] = await new Blob(
            await Array.fromAsync(target.read(each), (chunk) => new Uint8Array(chunk)),
        ).text();
    }
    const texts = Object.values(contents);
    expect(["cover", "file", "pack"].filter((name) => !texts.includes(name))).toEqual([]);

    // find the logins without the password in the database and the catalogue
    const further = present(after.resources[0], "the further database").snapshot;
    const { catalogue } = await BucketManifest.read(
        target,
        present(after.resources[1], "the bucket").snapshot,
    );
    const { tables } = await SnapshotManifest.read(target, further);
    const [page] = present(tables[login[TABLE].sqlName], "the logins").pages;
    const logins = await SnapshotPage.encoded(target, present(page, "a page"), environment);
    const { "space.json": header = "", ...files } = await unpack(
        new Blob([file]).stream(),
        environment,
    );
    const { omitted } = schema.looseObject({}).parse(JSON.parse(header));

    // leave the snapshots and the pages with the password out of the file
    const [secret] = before.resources;
    const original = present(secret, "the database with the password").snapshot;
    const secrets = [
        original,
        ...SnapshotManifest.pages(await SnapshotManifest.read(store, original)),
        present(before.resources[1], "the bucket with the password").snapshot,
    ];
    const leaked = secrets.filter((each) => files[`blob/${each}`] !== undefined);
    expect({ secrets: secrets.length, leaked }).toEqual({ secrets: 3, leaked: [] });
    expect({ catalogue, logins, omitted }).toEqual({
        catalogue: further,
        logins: [{ id: "a", service: { name: "Bank" } }],
        omitted: [{ table: login[TABLE].sqlName, column: "password", count: 2 }],
    });
});

test("refuse a file with damaged or missing content", async () => {
    // write a space and find the path of its picture
    const { environment, store, digest } = await openResources();
    const file = await new Archive(store, environment).write(digest, CREATED_AT);
    const entries = await unpackBytes(file, environment);
    const cover = present(
        Object.keys(entries).find((path) => new TextDecoder().decode(entries[path]) === "cover"),
        "the path of the cover",
    );
    const { [cover]: _cover, ...rest } = entries;

    // read files with a fault each
    const read = (contents: Readonly<Record<string, Uint8Array>>) =>
        refusal(
            new Archive(new MemoryContentStore(environment.crypto), environment).read(
                packBytes(contents, environment),
            ),
        );
    expect({
        other: await read({ ...entries, [cover]: new TextEncoder().encode("other") }),
        missing: await read(rest),
        unnamed: await read({ ...entries, "blob/cover": new Uint8Array(0) }),
    }).toEqual({
        other: [
            "BAD_REQUEST",
            "ARCHIVE_INVALID",
            `file is invalid: '${cover}' has other content than its digest`,
        ],
        missing: ["BAD_REQUEST", "ARCHIVE_INVALID", `file is invalid: lacks '${cover}'`],
        unnamed: [
            "BAD_REQUEST",
            "ARCHIVE_INVALID",
            "file is invalid: has an unexpected entry 'blob/cover'",
        ],
    });
});
