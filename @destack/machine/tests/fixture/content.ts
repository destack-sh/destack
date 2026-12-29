import { principal } from "@destack/access";
import { Table, TABLE } from "@destack/db";
import { DatabaseHandle, DatabaseSnapshot, SnapshotPage } from "@destack/db/database";
import { GitStorage } from "@destack/git/host";
import * as accountObject from "@destack/account/object";
import * as object from "@destack/installation/object";
import { DirectorySnapshot } from "@destack/resource";
import { canonicalize, Identifier, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { join } from "node:path";
import { JOURNAL_PACKAGE } from "./journal.ts";
import { CONNECTION, FORGE, FORGE_HOME_OPTIONS, VAULT } from "../../src/test/home.ts";
import { ids, TestSpace } from "../../src/test/index.ts";
import { TestPackage } from "../../src/test/package.ts";
import type { TestSpaceOptions } from "../../src/test/space.ts";
import { SpaceSnapshot } from "../../src/space/snapshot.ts";

/** The options of a space that serves the journal beside the forge. */
const JOURNAL_OPTIONS: TestSpaceOptions = {
    ...FORGE_HOME_OPTIONS,
    ...TestPackage.options([VAULT, CONNECTION, FORGE, JOURNAL_PACKAGE]),
};

/** The account's home that serves the journal, whose copies have the same identifiers. */
const JOURNAL_FIXTURE = TestSpace.fixture(JOURNAL_OPTIONS, {
    name: "journal",
    value: schema.null(),
    spaces: [{ id: accountObject.Account.home(ids.account), account: ids.account, name: "space" }],
    write: async () => null,
});

/** The bucket and the Git storage of the account's home. */
const PROVIDED = {
    files: schema.identifier("bucket").parse("bucket-01996ab0-0000-7000-8000-0000000000e1"),
    repositories: schema.identifier("git").parse("git-01996ab0-0000-7000-8000-0000000000e2"),
};

/** Open a space with an empty bucket and an empty Git storage. */
export async function openSpace() {
    const { space } = await TestSpace.copy(JOURNAL_FIXTURE, JOURNAL_OPTIONS);

    return await provide(space, PROVIDED);
}

/** Open the home of another person beside a space, with the same resources. */
export async function openHome(fixture: TestSpace, email: string) {
    const person = await fixture.universe.signIn(email);

    return await provide(await fixture.home(person.account, person), {
        files: Identifier.create("bucket", fixture.environment),
        repositories: Identifier.create("git", fixture.environment),
    });
}

/** Declare a bucket and a Git storage, which the space provisions. */
async function provide(fixture: TestSpace, { files, repositories }: typeof PROVIDED) {
    const { environment, id: space } = fixture;
    const now = environment.clock.now();
    const declared = (name: string) => ({
        scope: space,
        createdAt: now,
        updatedAt: now,
        owner: principal.space.reference(Scope.universe.id, space),
        name,
        definitionPackageId: ids.package,
        definitionVersion: "2026.9.0",
        definitionName: name,
        spec: {},
    });
    await fixture.database.transaction(async (transaction) => {
        for (const [table, row] of [
            [object.bucket.table, { ...declared("files"), id: files }],
            [object.gitStorage.table, { ...declared("repositories"), id: repositories }],
        ] as const) {
            await transaction
                .insert(table)
                .values(Table.completeRow(table, Table.values(table, row)));
        }
    });
    await fixture.serve();
    await fixture.simulation.idle();

    return {
        fixture,
        bucket: async () => (await fixture.buckets()).open({ bucketId: files }),
        storage: new GitStorage(join(fixture.resources, repositories), environment),
    };
}

/** The content of a space. */
export type Content = Awaited<ReturnType<typeof contentOf>>;

/** List the files of a bucket, and those of repositories with what another content adds. */
export function resourcesOf({ resources }: Content, other: Content): Content["resources"] {
    return resources.map(({ name, files }) => {
        const added = other.resources.find((each) => each.name === name)?.files;
        const isStorage = files !== null && typeof files === "object" && !Array.isArray(files);

        return { name, files: isStorage ? { ...files, ...Object(added) } : files };
    });
}

/** List what a space has more, less or with other values than before, by table. */
export function differencesOf(before: Content, after: Content): Record<string, unknown> {
    const names = [...new Set([...before.rows.keys(), ...after.rows.keys()])].toSorted();
    const tables = names.flatMap((name) => {
        // compare the rows by their identifiers, or whole where a table has none
        const rowsOf = ({ rows }: Content) =>
            new Map((rows.get(name) ?? []).map((row) => [canonicalize(row["id"] ?? row), row]));
        const [base, current] = [rowsOf(before), rowsOf(after)];
        const columns = [...current].flatMap(([id, row]) => {
            const other = base.get(id);

            return other === undefined
                ? []
                : Object.keys(row).filter(
                      (column) =>
                          canonicalize(row[column] ?? null) !== canonicalize(other[column] ?? null),
                  );
        });
        const added = [...current.keys()].filter((id) => !base.has(id)).length;
        const deleted = [...base.keys()].filter((id) => !current.has(id)).length;
        const changed = [...new Set(columns)].toSorted();

        return added + deleted + changed.length === 0
            ? []
            : [[name, { added, deleted, changed }] as const];
    });

    return Object.fromEntries(tables);
}

/** Read every row, file and repository of a space, without the history that stays. */
export async function contentOf(fixture: TestSpace) {
    // read the rows of each table
    const space = await fixture.space;
    const { blobs, database } = space;
    const { digest } = await SpaceSnapshot.create(space);
    const snapshot = await SpaceSnapshot.read(blobs, digest);
    const rowsOf = async (stored: typeof digest) => {
        const { tables } = await DatabaseSnapshot.read(blobs, stored);
        const entries = await Promise.all(
            Object.entries(tables).map(async ([name, pages]) => {
                const read = pages.map((page) =>
                    SnapshotPage.encoded(blobs, page, fixture.environment),
                );

                return [name, (await Promise.all(read)).flat()] as const;
            }),
        );

        return new Map(entries.filter(([, listed]) => listed.length > 0));
    };
    const rows = await rowsOf(snapshot.database);
    for (const { [TABLE]: table } of await DatabaseHandle.applied(database)) {
        if (table.restore === "owned" || table.restore === "history") {
            rows.delete(table.sqlName);
        }
    }

    // read the files of each resource
    const Bucket = schema.object({ catalogue: schema.string(), blobs: schema.json() });
    const resources = await Promise.all(
        snapshot.resources.map(async ({ resource, name, snapshot: content }) => {
            if (resource.type === object.gitStorage.name) {
                return { name, files: await DirectorySnapshot.read(blobs, content) };
            }
            const text = await new Blob(
                await Array.fromAsync(blobs.read(content), (chunk) => new Uint8Array(chunk)),
            ).text();

            return { name, files: Bucket.parse(JSON.parse(text)).blobs };
        }),
    );

    return { rows, resources };
}
