import * as object from "@destack/installation/object";
import { principal } from "@destack/access";
import { Table, TABLE } from "@destack/db";
import { GitStorage } from "@destack/git/host";
import { tag } from "@destack/object";
import { SnapshotManifest } from "@destack/db/database";
import type { ContentStore } from "@destack/resource";
import { type Digest, Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { join } from "node:path";
import { FORGE_HOME_OPTIONS } from "../test/home.ts";
import { ids, TestSpace } from "../test/index.ts";
import { Archive } from "./archive.ts";
import { SpaceManifest } from "./manifest.ts";

/** Open a space with an empty bucket and an empty Git storage. */
async function openSpace() {
    // declare both resources, which the space provisions
    const fixture = await TestSpace.open(FORGE_HOME_OPTIONS);
    const { environment } = fixture;
    const now = environment.clock.now();
    const declared = (name: string) => ({
        scope: ids.space,
        createdAt: now,
        updatedAt: now,
        owner: principal.space.reference(Scope.universe.id, ids.space),
        name,
        definitionPackageId: ids.package,
        definitionVersion: "2026.9.0",
        definitionName: name,
        spec: {},
    });
    const files = Identifier.create("bucket", environment);
    const repositories = Identifier.create("git", environment);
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

    // open both
    const bucket = await (await fixture.buckets()).open({ bucketId: files });
    const storage = new GitStorage(join(fixture.resources, repositories), environment);

    return { fixture, bucket, storage };
}

/** Read the pages of each table and the content of each resource in a space's snapshot. */
async function pagesOf(store: Pick<ContentStore, "read">, digest: Digest) {
    const { database, resources } = await SpaceManifest.read(store, digest);
    const { tables } = await SnapshotManifest.read(store, database);

    return {
        rows: Object.fromEntries(
            Object.entries(tables).map(([name, { pages }]) => [
                name,
                pages.map((page) => page.rows),
            ]),
        ),
        resources: resources.map(({ name, snapshot }) => [name, snapshot]),
    };
}

test("export a space and restore it from its file", async () => {
    // store a tag, a file and a repository
    const source = await openSpace();
    const { environment, database } = source.fixture;
    const now = environment.clock.now();
    const person = principal.user.reference(
        Scope.universe.id,
        Identifier.create("user", environment),
    );
    await database.transaction(async (transaction) => {
        await transaction.insert(tag.table).values({
            id: tag.generateId(environment),
            scope: ids.space,
            name: "Urgent",
            createdByPackageId: person.packageId,
            createdByType: person.type,
            createdByScope: person.scope,
            createdById: person.id,
            createdAt: now,
            updatedAt: now,
        });
    });
    await source.bucket.put("notes/a.txt", "first");
    await source.storage.create("site");

    // write the space's file and read it into another space with the same identifier
    const space = await source.fixture.space;
    const digest = await space.snapshot();
    const file = await new Archive(space.blobs, environment).write(digest, now);
    const target = await openSpace();
    const restored = await target.fixture.space;
    const read = await new Archive(restored.blobs, environment).read(file);
    await restored.restore(read);

    // read the same content there, and the same pages in a snapshot of it
    const before = await pagesOf(restored.blobs, read);
    const after = await pagesOf(restored.blobs, await restored.snapshot());
    expect({
        rows: after.rows,
        tags: await target.fixture.database.select({ name: tag.table.name }).from(tag.table),
        file: await (await target.bucket.get("notes/a.txt"))?.text(),
        repositories: await target.storage.list(),
        resources: after.resources,
        reports: [...source.fixture.takeRefusals(), ...target.fixture.takeRefusals()],
    }).toEqual({
        rows: before.rows,
        tags: [{ name: "Urgent" }],
        file: "first",
        repositories: ["site"],
        resources: before.resources,
        reports: [],
    });

    // refuse a second restore, as the space now has a person's tag
    expect(await refusal(restored.restore(read))).toEqual([
        "PRECONDITION_FAILED",
        "RESTORE_BLOCKED",
        `cannot restore space '${ids.space}': it has rows in '${tag.table[TABLE].sqlName}'`,
    ]);
});
