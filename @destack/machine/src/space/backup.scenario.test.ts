import { accessRelationship, AccessContext, Caller, principal, Role } from "@destack/access";
import { BuildError } from "@destack/build/error";
import { buildAttachment, buildReference } from "@destack/build/table";
import { BucketError } from "@destack/bucket/error";
import { S3Location, S3Signature } from "@destack/bucket/s3";
import { and, blobTable, eq, inArray, ne, TABLE } from "@destack/db";
import { BlobStore, type DatabaseConnection } from "@destack/db/database";
import { DatabaseError } from "@destack/db/error";
import { TestDatabase } from "@destack/db/test";
import { TaskGroup } from "@destack/environment";
import { Worktree } from "@destack/git/test";
import { InstallationError } from "@destack/installation/error";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { PART_BYTES, revision, REVISION_TIMELINE } from "@destack/object";
import objectPackage from "@destack/object/package";
import { ObjectFileClient } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { TrackedHistory } from "@destack/object/server";
import { repository } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { canonicalize, Commit, Digest, Identifier, nth, present, schema } from "@destack/schema";
import { Scope, type Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { contentOf, differencesOf, openSpace, resourcesOf } from "../../tests/fixture/content.ts";
import { fill, journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import type { InstanceSpec } from "../runtime/index.ts";
import { FILES, JOTTER, TestRelease } from "../test/release.ts";
import { installNotes, main, notesBuild, recordBuild } from "../test/deployment.ts";
import { ids } from "../test/index.ts";
import { TestRuntime } from "../test/runtime.ts";
import { TestSpace } from "../test/space.ts";
import { BackupIndex } from "./blobs.ts";
import { SpaceDifference } from "./difference.ts";
import { SpaceExport } from "./export.ts";
import { SpaceRestore } from "./restore.ts";
import { SpaceSnapshot, TemporaryBlobs } from "./snapshot.ts";
import { Space } from "./space.ts";

/** The longest lease of a file that no row references. */
const DAY_MILLISECONDS = 24 * 60 * 60_000;

/** How long a file waits for its deletion once no row references it. */
const GRACE_MILLISECONDS = 60 * 60_000;

/** A runtime that runs a function for each instance it starts. */
class StartingRuntime extends TestRuntime {
    /** Run something for a started instance. */
    onStart: ((run: InstanceSpec) => Promise<void>) | undefined = undefined;

    /** Start an instance, then run the function. */
    override async start(run: InstanceSpec): Promise<void> {
        await super.start(run);
        await this.onStart?.(run);
    }
}

/** The rows of a table that count on from every number they had. */
const COUNTED = { added: 0, deleted: 0, changed: ["revision"] };

/** Back up a space with a note, then rename the note. */
async function openRenamed() {
    // write the note
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const { note } = fixture.as(fixture.owner.subject).client(journal);
    const { id: renamed } = await note.create({ scope: spaceId, title: "Lighthouse", body: [] });
    await note.create({ scope: spaceId, title: "Pier", body: [] });
    await fixture.simulation.idle();

    // back it up, and rename it
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = journal.objects.note;
    await fixture.database.transaction(async (transaction) => {
        await transaction.update(table).set({ title: "Harbour" }).where(eq(table.id, renamed));
    });
    await fixture.simulation.sleep(1000);

    // read the notes of the index
    const index = present(
        fixture.database.tables.find(
            (each) => each[TABLE].sqlName === "destack__object__search_document",
        ),
        "the search index",
    );
    const titlesOf = async () => {
        const documents = await fixture.database.select().from(index);

        return documents
            .filter(({ type }) => type === "note")
            .map(({ title }) => schema.string().parse(title))
            .toSorted();
    };

    return { fixture, backup, id, titlesOf };
}

/** List the restores in the history of a space: the backup of each and how it ended. */
async function copiesOf(fixture: TestSpace) {
    // read the entries of copies, without those of the objects
    const { table } = object.backup;
    const copies = await fixture.database.select().from(table).orderBy(table.number);
    const { table: revisions } = revision;
    const entries = await fixture.database
        .select()
        .from(revisions)
        .where(and(eq(revisions.parentType, "backup"), ne(revisions.kind, "restore")));

    return copies
        .filter(({ undoesId }) => undoesId !== null)
        .flatMap(({ id, undoesId, conditions }) =>
            entries
                .filter(({ parentId }) => parentId === id)
                .map(() => [undoesId, conditions[object.RESTORED_CONDITION]?.status]),
        );
}

/** List the blobs of a backup. */
async function backupBlobs(fixture: TestSpace, id: Identifier<"backup">): Promise<Digest[]> {
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    const sequence = present(row?.sequence, "the sequence of the backup");

    return await new BackupIndex(await fixture.space).list(fixture.database, sequence);
}

/** Collect blobs past the leases of a copy and the grace. */
async function collect(fixture: TestSpace): Promise<void> {
    const { blobs } = await fixture.space;
    for (const milliseconds of [DAY_MILLISECONDS, GRACE_MILLISECONDS]) {
        await fixture.simulation.jump(fixture.environment.clock.now() + milliseconds);
        await blobs.collect();
    }
}

test("free the files of a deleted backup", async () => {
    // back up a build that no installation runs
    const { fixture } = await openSpace();
    const { id: spaceId, environment } = fixture;
    const { build: built } = await fixture.recordBuild(
        await notesBuild([main], environment.crypto),
    );
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();

    // expire the build, whose image stays
    const { table } = object.build;
    const [found] = await fixture.database.select().from(table).where(eq(table.id, built));
    const image = present(found?.image, "the image of the build");
    await fixture.database.transaction(async (transaction) => {
        await transaction
            .update(table)
            .set({ expiredAt: environment.clock.now() })
            .where(eq(table.id, built));
    });
    await collect(fixture);
    expect(await (await fixture.space).blobs.missing([image])).toEqual([]);

    // delete the backup and the automatic one since, whose files go
    const { backup: row, backupBlob } = object;
    expect(await fixture.database.select().from(backupBlob)).not.toEqual([]);
    for (const each of await fixture.database.select({ id: row.table.id }).from(row.table)) {
        await backup.delete({ spaceId, id: each.id });
    }
    await fixture.simulation.idle();
    expect(await fixture.database.select().from(backupBlob)).toEqual([]);
    await collect(fixture);
    expect(await (await fixture.space).blobs.missing([image])).toEqual([image]);
});

/** Install an app from a build, back it up, and purge it after two more builds. */
async function openExpired() {
    // install the app, and back it up
    const fixture = await TestSpace.open();
    await fixture.serve();
    const { id: spaceId, environment } = fixture;
    await installNotes(fixture, ids.notes, await notesBuild([main], environment.crypto));
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { build: first } = await runningOf(fixture);
    const { id } = await owner.backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();

    // run two later builds, and purge it
    for (const version of ["2026.9.1", "2026.9.2"]) {
        const { crypto } = environment;
        await recordBuild(fixture, await notesBuild([main], crypto, {}, ["main"], {}, version));
    }
    await owner.installation.purge({ scope: spaceId, id: ids.notes });
    await fixture.simulation.idle();

    // read its build
    const { table } = object.build;
    const buildOf = async () => {
        const rows = await fixture.database.select().from(table).where(eq(table.id, first));

        return nth(rows, 0);
    };

    return { fixture, owner, id, buildOf };
}

/** Read what an app runs. */
async function runningOf(fixture: TestSpace) {
    // read the build of its current revision
    const { installation, installationRevision } = object;
    const [app] = await fixture.database
        .select()
        .from(installation.table)
        .where(eq(installation.table.id, ids.notes));
    const [current] = await fixture.database
        .select()
        .from(installationRevision.table)
        .where(eq(installationRevision.table.id, present(app?.currentId, "a revision")));

    return {
        source: app?.source,
        build: present(current?.buildId, "its build"),
        previous: app?.previousId,
    };
}

test("restore an app whose build expired", async () => {
    // list every file of the expired build
    const { fixture, owner, id, buildOf } = await openExpired();
    const { id: spaceId } = fixture;
    const { id: built, image, expiredAt } = await buildOf();
    const files = new Set([present(image, "the image")]);
    const references = await fixture.database.select().from(buildReference);
    const attachments = await fixture.database.select().from(buildAttachment);
    for (const file of files) {
        const needed = [
            ...references.filter(({ manifest }) => manifest === file),
            ...attachments.filter(({ subject }) => subject === file),
        ];
        needed.forEach(({ digest }) => {
            files.add(digest);
        });
    }
    expect([files.size > 1, expiredAt !== null]).toEqual([true, true]);

    // collect past the grace, and export the backup
    await collect(fixture);
    const space = await fixture.space;
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    const exported = new SpaceExport(space);
    const { blobs } = await exported.read(exported.write(present(row, "the backup")));
    expect({
        missing: await space.blobs.missing([...files]),
        left: [...files.difference(new Set(blobs))],
    }).toEqual({ missing: [], left: [] });

    // restore the backup, and run the app of then
    await owner.backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    expect(await runningOf(fixture)).toEqual({
        source: { kind: "build", build: built },
        build: built,
        previous: null,
    });
    expect((await buildOf()).expiredAt).toBe(null);
    expect(fixture.takeRefusals()).toEqual([]);
});

test("restore an app whose source was built again", async () => {
    // build the source of the expired build again
    const { fixture, owner, id, buildOf } = await openExpired();
    const { id: spaceId, environment } = fixture;
    const expired = await buildOf();
    const later = Identifier.create("build", environment);
    const finishedAt = environment.clock.now();
    await fixture.database.transaction(async (transaction) => {
        await transaction
            .insert(object.build.table)
            .values({ ...expired, id: later, expiredAt: null, finishedAt });
    });

    // restore the backup, which runs the later build
    await owner.backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    expect(await runningOf(fixture)).toEqual({
        source: { kind: "build", build: later },
        build: later,
        previous: null,
    });
    expect((await buildOf()).expiredAt).toBe(expired.expiredAt);
    expect(fixture.takeRefusals()).toEqual([]);
});

test("record a backup with its blobs", async () => {
    // back a space up
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    await backup.create({ spaceId, title: "First" });
    await fixture.simulation.idle();
    const before = await fixture.database.select().from(object.backupBlob);

    // stop the next one after its blobs are written
    const index = new BackupIndex(await fixture.space);
    const add = index.add.bind(index);
    const stopped = vi
        .spyOn(BackupIndex.prototype, "add")
        .mockImplementation(async (transaction, blobs) => {
            await add(transaction, blobs);
            throw new Error("stopped");
        });
    const { id } = await backup.create({ spaceId, title: "Second" });
    await fixture.simulation.idle();
    stopped.mockRestore();
    const captured = fixture.telemetry.take().map(({ message }) => message);

    // expect the blobs of the first backup alone
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    expect({
        captured,
        sequence: row?.sequence,
        blobs: await fixture.database.select().from(object.backupBlob),
    }).toEqual({ captured: ["stopped"], sequence: null, blobs: before });
});

test("back up and restore a space", async () => {
    // write objects, a file and two repositories
    const { fixture, bucket, storage } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    await (await bucket()).put("notes/a.txt", "first");
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "one\n");
    await worktree.push(await storage.create("changed"), "main");
    await worktree.push(await storage.create("lost"), "main");
    await fixture.simulation.idle();

    // share a note with a person
    const objects = fixture.as(fixture.owner.subject).client(objectPackage);
    const people = ["user", "user"].map(() =>
        principal.user.reference(Scope.universe.id, Identifier.create("user", fixture.environment)),
    );
    const notes = fixture.as(fixture.owner.subject).client(journal).note;
    const shared = await notes.create({ scope: spaceId, title: "Shared", body: [] });
    const shares = people.map((subject) => ({
        object: journal.objects.note.reference(spaceId, shared.id),
        role: Role.VIEWER,
        subject,
    }));
    const [first, second] = [nth(shares, 0), nth(shares, 1)];
    const { id: share } = await objects.relationship.create(first);
    await fixture.simulation.idle();

    // back it up
    const backupsOf = () =>
        fixture.as(fixture.owner.subject).stepUp().client(installationPackage).backup;
    const before = await contentOf(fixture);
    const { id } = await backupsOf().create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();

    // share the note with another person instead
    await objects.relationship.delete({ scope: spaceId, id: share });
    await objects.relationship.create(second);

    // lose its other notes, its file and a repository, and change the rest
    const { note, readingList } = journal.objects;
    await fixture.database.transaction(async (transaction) => {
        await transaction.delete(note.table).where(ne(note.table.id, shared.id));
        await transaction.delete(readingList.table);
    });
    await notes.create({ scope: spaceId, title: "Later", body: [] });
    await (await bucket()).delete("notes/a.txt");
    await (await bucket()).put("notes/b.txt", "second");
    await storage.delete("lost");
    await worktree.commit("README.md", "two\n");
    await worktree.push((await storage.open("changed", "write")).url, "main");
    await fixture.simulation.idle();
    const lost = await contentOf(fixture);
    expect(lost).not.toEqual(before);

    // count what a restore changes, then restore it
    const compared = await backupsOf().compare({ spaceId, id });
    const changes = compared.changes.map(({ type, packageId: _package, objects: _, ...count }) => ({
        type,
        ...count,
    }));
    expect(changes).toEqual([
        { type: "comment", added: 1, changed: 0, trashed: 0, deleted: 0 },
        { type: "file", added: 1, changed: 0, trashed: 0, deleted: 0 },
        { type: "link", added: 2, changed: 0, trashed: 0, deleted: 0 },
        { type: "tagging", added: 2, changed: 0, trashed: 0, deleted: 0 },
        { type: "note", added: 3, changed: 0, trashed: 1, deleted: 0 },
    ]);
    expect(compared.resources.map(({ id: _id, ...each }) => each)).toEqual([
        // delete the file put since, and leave the repository with a later commit
        { type: "bucket", name: "files", added: 1, changed: 0, deleted: 1 },
        { type: "git", name: "repositories", added: 1, changed: 0, deleted: 0 },
    ]);
    await backupsOf().restore({ spaceId, id });
    await fixture.simulation.idle();

    const { table } = object.backup;
    const rows = await fixture.database.select().from(table).orderBy(table.createdAt);
    expect(
        rows.map((row) => ({
            progress: object.backup.progress(row),
            restore: row.restore,
            undoes: row.undoesId,
        })),
    ).toEqual([
        { progress: "current", restore: null, undoes: null },
        { progress: "current", restore: null, undoes: id },
    ]);

    // count the objects of both, without those in the trash
    const contents = rows.map((row) =>
        Object.fromEntries((row.contents ?? []).map(({ type, count }) => [type, count])),
    );
    const common = {
        "access-request": 1,
        channel: 1,
        favorite: 1,
        installation: 4,
        "installation-revision": 4,
        layout: 1,
        property: 1,
        reference: 1,
        release: 7,
        repository: 1,
        role: 2,
        tag: 1,
        template: 1,
    };
    expect(contents).toEqual([
        { ...common, comment: 1, file: 1, link: 2, note: 4, tagging: 2 },
        { ...common, note: 2 },
    ]);
    expect(rows.every(({ size }) => (size ?? 0) > 0)).toBe(true);

    // read the changes of the restore in the history of each object
    const [, copy] = rows;
    const historyOf = async (requestId: string) => {
        const { table: revisions } = revision;
        const listed = await fixture.database
            .select()
            .from(revisions)
            .where(eq(revisions.requestId, requestId));

        return listed
            .map(({ parentType, kind, fields, texts }) =>
                [parentType, kind, ...Object.keys(fields), ...texts].join(" "),
            )
            .toSorted();
    };
    expect(await historyOf(present(copy?.requestId, "the request of the restore"))).toEqual([
        "backup revert",
        "comment restore",
        "file restore",
        "note restore",
        "note restore",
        "note restore",
        "note restore deletedAt",
    ]);

    // list the restore of all these objects as one entry of the space
    const { table: revisions } = revision;
    const recorded = await fixture.database
        .select()
        .from(revisions)
        .where(eq(revisions.requestId, present(copy?.requestId, "the request of the restore")));
    const own = new Set<string>(recorded.map((row) => row.id));
    const timeline = await objects.revision.findMany({ scope: spaceId, where: REVISION_TIMELINE });
    const entries = timeline.filter((row) => own.has(row.id));
    expect(entries.map(({ parent, kind }) => [parent.type, kind])).toEqual([["backup", "revert"]]);

    // read the same space, with the later note in the trash
    const after = await contentOf(fixture);
    expect(after.resources).toEqual(resourcesOf(before, lost));
    expect(differencesOf(before, after)).toEqual({
        // leave access as it is now: the share and the guest of each person
        destack__access__relationship: { added: 2, deleted: 2, changed: [] },
        // build the branch again over the rows that came back
        destack__object__branch: { added: 0, deleted: 0, changed: ["built", "revision"] },
        // number later notes after the one in the trash, and later backups after the copy
        destack__object__counter: { added: 2, deleted: 1, changed: [] },
        example__journal__note: { added: 1, deleted: 0, changed: ["revision"] },
        // add to the history, and count on in the rows that came back
        destack__object__revision: { added: 11, deleted: 0, changed: ["revision"] },
        destack__object__comment: COUNTED,
        destack__object__file: COUNTED,
        destack__object__link: COUNTED,
        destack__object__cover: COUNTED,
        destack__object__reaction: COUNTED,
        destack__object__tagging: COUNTED,
        example__journal__reading_list: COUNTED,
    });
    const relationships = await fixture.database.select().from(accessRelationship);
    const subjects = new Set(relationships.map(({ subjectId }) => subjectId));
    expect(people.map(({ id: person }) => subjects.has(person))).toEqual([false, true]);
    expect(await (await (await bucket()).get("notes/a.txt"))?.text()).toBe("first");
    const titlesOf = async () =>
        (await fixture.database.select().from(note.table))
            .map(({ title, deletedAt }) => [title, deletedAt === null] as const)
            .toSorted(([title], [other]) => title.localeCompare(other));
    expect(await titlesOf()).toEqual([
        ["Later", false],
        ["Overview", true],
        ["Shared", true],
        ["Trip plan", true],
        ["Trips", true],
    ]);

    // count on from every number that a row had
    const countsOf = ({ rows: listed }: typeof after) =>
        [...listed].flatMap(([name, each]) =>
            each.map(
                (row) =>
                    [
                        `${name} ${canonicalize(row["id"] ?? null)}`,
                        Number(row["revision"] ?? 0),
                    ] as const,
            ),
        );
    const counts = new Map(countsOf(after));
    const lower = [...countsOf(before), ...countsOf(lost)].filter(
        ([key, count]) => (counts.get(key) ?? count) < count,
    );
    expect(lower).toEqual([]);

    // undo it, which takes the later note out of the trash
    await backupsOf().restore({ spaceId, id: present(copy, "the copy").id });
    await fixture.simulation.idle();

    // record each as one creation of a copy, by the condition of a space's history
    expect(await copiesOf(fixture)).toEqual([
        [id, "true"],
        [copy?.id, "true"],
    ]);
    expect(await titlesOf()).toEqual([
        ["Later", true],
        ["Overview", false],
        ["Shared", true],
        ["Trip plan", false],
        ["Trips", false],
    ]);
    expect(fixture.takeRefusals()).toEqual([]);
});

test("count missing files", async () => {
    // write two notes with one cover of two parts, which the store then loses
    const { fixture } = await openSpace();
    const { id: spaceId, environment } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject);
    const { url, fetch } = owner.endpoint(journal);
    const files = new ObjectFileClient({ url: schema.string().parse(url), fetch, environment });
    const picture = { name: "cover.webp", type: "image/webp" };
    const cover = await files.upload(new Blob([new Uint8Array(PART_BYTES + 1)]), picture).done;
    const { note } = owner.client(journal);
    await note.create({ scope: spaceId, title: "Plans", body: [], cover });
    await note.create({ scope: spaceId, title: "Pier", body: [], cover });
    await fixture.simulation.idle();
    await fixture.database.delete(blobTable).where(inArray(blobTable.digest, cover.parts));

    // back it up, and export the backup
    const { backup } = owner.stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const [made] = await fixture.database.select().from(table).where(eq(table.id, id));
    const row = present(made, "the backup");
    const exported = new SpaceExport(await fixture.space);
    const { header } = await exported.read(exported.write(row));
    const retained = await backupBlobs(fixture, id);

    // restore it, which copies the space before
    await backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    const [copy] = await fixture.database.select().from(table).where(ne(table.id, id));

    // expect the file once, in the backup, in its export and in the copy
    const { sqlName } = journal.objects.note.table[TABLE];
    const missing = [{ kind: "file", id: sqlName, title: "note", count: 1 }];
    expect({
        ready: row.conditions["ready"]?.status,
        copied: retained.filter((digest) => cover.parts.includes(digest)),
        backup: row.omitted,
        file: header.omitted,
        copy: copy?.omitted,
    }).toEqual({ ready: "true", copied: [], backup: missing, file: missing, copy: missing });
});

test("list events that storage refuses", async () => {
    // refuse the locked files of the events
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    const { events } = await fixture.space;
    const refused = BucketError.of("ACCESS_DENIED", "file 'pack' is forbidden: no permission");
    const flush = vi.spyOn(events, "flush").mockRejectedValue(refused);
    onTestFinished(() => {
        flush.mockRestore();
    });

    // back the space up
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    fixture.expectRefusals([["FORBIDDEN", "ACCESS_DENIED", refused.message]]);

    // expect a finished backup that lists the calls
    expect({
        ready: row?.conditions["ready"]?.status,
        omitted: row?.omitted?.map(({ kind, id: event, count }) => [kind, event, count > 0]),
    }).toEqual({ ready: "true", omitted: [["event", "call", true]] });
});

test("skip images outside the space", async () => {
    // find the build of a release, whose image the machine's layer has
    const { fixture } = await openSpace();
    const { environment, machine } = fixture;
    const { table } = object.build;
    const builds = await fixture.database.select().from(table);
    const found = builds.find(
        ({ image }) => image !== null && machine.builds.layer.object(image) !== undefined,
    );
    const shipped = present(found, "a build of the layer");
    if (shipped.source.kind !== "release") {
        throw new TypeError("the build of the layer is not a release");
    }

    // add a build of that image, and a commit and a release without their images
    const commit = {
        kind: "commit" as const,
        repository: Identifier.create("repository", environment),
        commit: Commit.parse("a".repeat(40)),
        directory: "src",
    };
    const lost = Digest.parse("b".repeat(64));
    const pulled = Digest.parse("c".repeat(64));
    const release = { ...shipped.source, image: pulled };
    await fixture.database.transaction(async (transaction) => {
        for (const [key, source, image] of [
            ["layer", commit, shipped.image],
            ["lost", { ...commit, directory: "lost" }, lost],
            ["pulled", release, pulled],
        ] as const) {
            const id = Identifier.create("build", environment);
            await transaction.insert(table).values({ ...shipped, id, key, source, image });
        }
    });

    // count the image of the commit alone
    const { missing } = await SpaceSnapshot.create(await fixture.space);
    expect(missing).toEqual([{ kind: "file", id: table[TABLE].sqlName, title: "build", count: 1 }]);
});

test("follow the rows of a restore", async () => {
    // follow the notes of a space on a device
    const { fixture } = await openSpace();
    const { id: spaceId, environment, owner, simulation } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    const { note } = journal.objects;
    const local = await TestDatabase.create(DeviceReplica.tables({ note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { note });
    const device = await DeviceReplica.open({
        environment,
        database: local.database,
        objects: { note },
        scope: spaceId,
        caller: owner.subject,
        remote: fixture.as(owner.subject).connect(journal, { scope: spaceId }),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => device.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await device.$close();
    });
    const followed = device.note.findMany({}).subscribe();
    await followed.ready;
    const titlesOf = async () => (await followed.read()).map(({ title }) => title).toSorted();
    const before = await titlesOf();

    // back the space up, then change every note
    const backupsOf = () => fixture.as(owner.subject).stepUp().client(installationPackage).backup;
    const { id } = await backupsOf().create({ spaceId, title: "Before the trip" });
    await simulation.idle();
    await fixture.database.transaction(async (transaction) => {
        await transaction.update(note.table).set({ title: "Changed" });
    });
    await simulation.idle();
    expect(await titlesOf()).toEqual(before.map(() => "Changed"));

    // read the restored titles once the device connected again
    await backupsOf().restore({ spaceId, id });
    await simulation.idle();
    await simulation.sleep(60_000);
    expect(await titlesOf()).toEqual(before);
});

test("restore a space whose files alone differ", async () => {
    // back up a file, then replace it, delete another one and put a new one
    const { fixture, bucket } = await openSpace();
    const { id: spaceId } = fixture;
    const files = await bucket();
    await files.put("notes/a.txt", "first");
    await files.put("notes/b.txt", "second");
    await fixture.simulation.idle();
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const compare = async () => {
        const { changes, resources } = await backup.compare({ spaceId, id });

        return { changes, resources: resources.map(({ id: _id, ...each }) => each) };
    };
    const equal = await compare();
    await files.put("notes/a.txt", "changed");
    await files.delete("notes/b.txt");
    await files.put("notes/c.txt", "third");

    // count them, and restore those of the backup
    const different = await compare();
    await backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    const restored = await bucket();
    const names = ["notes/a.txt", "notes/b.txt", "notes/c.txt"];
    const texts = names.map(async (name) => (await restored.get(name))?.text());
    expect({ equal, different, texts: await Promise.all(texts), again: await compare() }).toEqual({
        equal: { changes: [], resources: [] },
        different: {
            changes: [],
            resources: [{ type: "bucket", name: "files", added: 1, changed: 1, deleted: 1 }],
        },
        texts: ["first", "second", undefined],
        again: { changes: [], resources: [] },
    });
});

test("undo a failed restore", async () => {
    // back up a space, then lose notes, a file and a repository
    const { fixture, bucket, storage } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    await (await bucket()).put("notes/a.txt", "first");
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "one\n");
    await worktree.push(await storage.create("lost"), "main");
    await fixture.simulation.idle();
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const full = await contentOf(fixture);
    const { note, readingList } = journal.objects;
    await fixture.database.transaction(async (transaction) => {
        await transaction.update(note.table).set({ title: "Changed" });
        await transaction.delete(readingList.table);
    });
    const notes = fixture.as(fixture.owner.subject).client(journal).note;
    await notes.create({ scope: spaceId, title: "Later", body: [] });
    await (await bucket()).delete("notes/a.txt");
    await storage.delete("lost");
    await fixture.simulation.idle();
    const before = await contentOf(fixture);

    // list the blobs that the backup alone has
    const { blobs: current } = await SpaceSnapshot.create(await fixture.space);
    const { table } = object.backup;
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each store
    const { read } = BlobStore.prototype;
    const readRow = async () =>
        (await fixture.database.select().from(table).where(eq(table.id, id))).at(0);
    const lost = new Set(await backupBlobs(fixture, id)).difference(new Set(current));

    // lose them in one step until the restore gives up
    for (const [index, step] of ["write", "record"].entries()) {
        let reads = 0;
        {
            using _ = vi.spyOn(BlobStore.prototype, "read").mockImplementation(async function* (
                this: BlobStore,
                digest,
            ) {
                const row = await readRow();
                const isRead = row?.restore?.step === step && lost.has(digest);
                reads += isRead ? 1 : 0;
                if (isRead) {
                    throw BuildError.of("STORE_UNAVAILABLE", "the store is unavailable: test");
                }
                yield* read.call(this, digest);
            });
            await backup.restore({ spaceId, id });
            await fixture.simulation.idle();
            for (let minute = 0; minute < 20 && (await readRow())?.restore !== null; minute += 1) {
                await refusal(backup.get({ scope: spaceId, id }));
                await fixture.simulation.sleep(60_000);
            }
        }
        await fixture.simulation.idle();

        // read the space as it was, and why the restore failed
        const row = present(await readRow(), "the backup");
        const ready = row.conditions["ready"];
        expect([step, reads > 0, row.restore, ready?.status, ready?.reason]).toEqual([
            step,
            true,
            null,
            "false",
            "STORE_UNAVAILABLE",
        ]);
        const after = await contentOf(fixture);
        const expected = step === "record" ? resourcesOf(before, full) : before.resources;
        expect(after.resources).toEqual(expected);
        expect(differencesOf(before, after)).toEqual({
            // number later backups after the copy
            destack__object__counter: { added: 1, deleted: 1, changed: [] },
            // build the branch again, and count on in the rows that the restore wrote
            destack__object__branch: {
                added: 0,
                deleted: 0,
                changed: ["built", "revision", "updatedAt"],
            },
            example__journal__note: COUNTED,
            // record each restore as the creation of its copy
            destack__object__revision: { added: index + 1, deleted: 0, changed: [] },
        });
        fixture.takeRefusals();
    }

    // restore it once the store answers, with one entry for each of the three
    await backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    expect((await readRow())?.conditions["ready"]?.status).toBe("true");
    expect(await copiesOf(fixture)).toEqual([
        [id, "false"],
        [id, "false"],
        [id, "true"],
    ]);
});

test("undo a restore whose undo failed", async () => {
    // back up a space, then change it
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    await fixture.simulation.idle();
    const backupsOf = () =>
        fixture.as(fixture.owner.subject).stepUp().client(installationPackage).backup;
    const { id } = await backupsOf().create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const { note } = journal.objects;
    await fixture.database.transaction(async (transaction) => {
        await transaction.update(note.table).set({ title: "Changed" });
    });
    await fixture.simulation.idle();
    const before = await contentOf(fixture);

    // fail the restore after it wrote the objects, and its undo
    const failure = InstallationError.of("BACKUP_INVALID", "backup is invalid: test");
    {
        using _record = vi.spyOn(TrackedHistory, "recordDifference").mockRejectedValue(failure);
        using _undo = vi.spyOn(SpaceRestore.prototype, "undo").mockRejectedValue(failure);
        await backupsOf().restore({ spaceId, id });
        await fixture.simulation.idle();
    }

    fixture.takeRefusals();

    // read why, with the command that undoes it, after the machine starts again
    await fixture.restart({});
    const { table } = object.backup;
    const rows = await fixture.database.select().from(table).orderBy(table.createdAt);
    const [failed, copy] = rows.map((row) => present(row, "the backup"));
    const { id: copyId, number, expiresAt } = present(copy, "the copy");
    const { status, reason, message } = present(failed?.conditions["ready"], "the condition");
    expect({ restore: failed?.restore, status, reason, message, expiresAt }).toEqual({
        restore: null,
        status: "false",
        reason: object.BACKUP_INCOMPLETE,
        message: `cannot undo the restore: backup is invalid: test: run 'destack backup ${number} restore'`,
        expiresAt: null,
    });
    const titlesOf = async () =>
        new Set((await fixture.database.select().from(note.table)).map(({ title }) => title));
    expect((await titlesOf()).has("Changed")).toBe(false);

    // undo it with the copy
    await backupsOf().restore({ spaceId, id: copyId });
    await fixture.simulation.idle();
    expect(await titlesOf()).toEqual(new Set(["Changed"]));
    const after = await contentOf(fixture);
    expect(after.resources).toEqual(before.resources);
    expect(differencesOf(before, after)).toEqual({
        // build the branch again over the rows that came back
        destack__object__branch: { added: 0, deleted: 0, changed: ["built", "revision"] },
        // number later backups after the copies
        destack__object__counter: { added: 1, deleted: 1, changed: [] },
        // add to the history, and count on in the rows
        destack__object__revision: { added: 5, deleted: 0, changed: [] },
        example__journal__note: { added: 0, deleted: 0, changed: ["revision"] },
    });
    fixture.takeRefusals();
});

test("undo the later of two restores of a backup", async () => {
    // back up a note that an installation changed last, then change it
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    const installation = await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const { backup } = owner.client(installationPackage);
    const notes = owner.client(journal).note;
    const { id: noteId } = await notes.create({ scope: spaceId, title: "First", body: [] });
    const { note } = journal.objects;
    await fixture.database.transaction(async (transaction) => {
        await transaction.update(note.table).set({
            updatedById: installation,
            updatedByType: "installation",
            updatedByScope: spaceId,
        });
    });
    const { id } = await backup.create({ spaceId });
    await fixture.simulation.idle();
    await notes.update({ scope: spaceId, id: noteId, title: "Second" });

    // restore it, whoever changed the note last
    await backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    expect((await backup.compare({ spaceId, id })).changes).toEqual([]);

    // date the copy after the next one, as a clock set back does
    const { table } = object.backup;
    await fixture.database.transaction(async (transaction) => {
        const createdAt = fixture.environment.clock.now() + 3_600_000;
        await transaction.update(table).set({ createdAt }).where(eq(table.undoesId, id));
    });

    // fail another restore after a change, which stays
    await notes.update({ scope: spaceId, id: noteId, title: "Third" });
    {
        const failure = InstallationError.of("BACKUP_INVALID", "backup is invalid: test");
        using _ = vi.spyOn(TrackedHistory, "recordDifference").mockRejectedValue(failure);
        await backup.restore({ spaceId, id });
        await fixture.simulation.idle();
    }
    fixture.takeRefusals();
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    const { title } = await notes.get({ scope: spaceId, id: noteId });
    expect([row?.restore, row?.conditions["ready"]?.status, title]).toEqual([
        null,
        "false",
        "Third",
    ]);
});

test("restore two backups in turn", async () => {
    // make two backups
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id: first } = await backup.create({ spaceId, title: "First" });
    const { id: second } = await backup.create({ spaceId, title: "Second" });
    await fixture.simulation.idle();

    // restore both, of which the later one waits for the earlier one
    const ends: string[] = [];
    const calls = [first, second].map(async (id) => {
        ends.push(await refusal(backup.restore({ spaceId, id })).then(String), id);
    });
    await fixture.simulation.wait(Promise.all(calls));
    await fixture.simulation.idle();
    expect(ends).toEqual(["done", first, "done", second]);
});

test("delete a copy after its restore", async () => {
    // back up a space, and restore it
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    const backupsOf = () =>
        fixture.as(fixture.owner.subject).stepUp().client(installationPackage).backup;
    const { id } = await backupsOf().create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const copyOf = async () =>
        (await fixture.database.select().from(table).where(eq(table.undoesId, id))).at(0);

    // delete the copy before the restore records its changes
    let deleting: Promise<unknown> = Promise.resolve();
    const copies: boolean[] = [];
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on its restore
    const { record } = SpaceRestore.prototype;
    {
        using _ = vi.spyOn(SpaceRestore.prototype, "record").mockImplementation(async function (
            this: SpaceRestore,
            store,
        ) {
            const copy = present(await copyOf(), "the copy");
            deleting = refusal(backupsOf().delete({ spaceId, id: copy.id }));
            const outcome = await record.call(this, store);
            copies.push((await copyOf()) !== undefined);

            return outcome;
        });
        await backupsOf().restore({ spaceId, id });
        await fixture.simulation.idle();
    }

    // delete it once the restore ended
    expect([copies, await fixture.simulation.wait(deleting), await copyOf()]).toEqual([
        [true],
        "done",
        undefined,
    ]);
});

test("finish a restore after a lost answer", async () => {
    // back up a space with a public note
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const readRow = async () =>
        present(
            (await fixture.database.select().from(table).where(eq(table.id, id))).at(0),
            "the backup",
        );

    // lose the answer of the commit that finishes the restore
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- every connection has this prototype
    const connections: DatabaseConnection = Object.getPrototypeOf((await fixture.space).database);
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each connection
    const { transaction } = connections;
    let losses = 0;
    {
        using _ = vi.spyOn(connections, "transaction").mockImplementation(async function (
            this: DatabaseConnection,
            ...parameters: Parameters<typeof transaction>
        ) {
            const isRestoring = losses === 0 && (await readRow()).restore?.step === "record";
            const result = await transaction.apply(this, parameters);
            if (isRestoring && (await readRow()).restore === null) {
                losses += 1;
                throw DatabaseError.of(
                    "CONNECTION_UNAVAILABLE",
                    "the connection is unavailable: lost",
                );
            }

            return result;
        });
        await backup.restore({ spaceId, id });
        await fixture.simulation.idle();
    }

    // answer everyone again
    const { restore, conditions } = await readRow();
    expect([losses, restore, conditions["ready"]?.status]).toEqual([1, null, "true"]);
    expect((await fixture.space).restorer).toBeNull();
});

test("undo a restore without its backup", async () => {
    // back up a space with a file and a repository
    const { fixture, bucket, storage } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    await (await bucket()).put("notes/a.txt", "first");
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "one\n");
    await worktree.push(await storage.create("lost"), "main");
    await fixture.simulation.idle();
    const { branch } = fixture.as(fixture.owner.subject).client(objectPackage);
    const { branchChange } = objectPackage.objects;
    const draftedOf = async () =>
        (await fixture.database.select().from(branchChange.table))
            .map((row) => row.table)
            .toSorted();
    const drafted = await draftedOf();
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const full = await contentOf(fixture);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();

    // change, delete and add objects, files and a repository, and discard a branch
    const { note, readingList } = journal.objects;
    await fixture.database.transaction(async (transaction) => {
        await transaction.update(note.table).set({ title: "Changed" });
        await transaction.delete(readingList.table);
    });
    const notes = fixture.as(fixture.owner.subject).client(journal).note;
    await notes.create({ scope: spaceId, title: "Later", body: [] });
    await (await bucket()).delete("notes/a.txt");
    await (await bucket()).put("notes/b.txt", "second");
    await storage.delete("lost");
    const [drafts] = await branch.findMany({ scope: spaceId });
    await branch.discard({ scope: spaceId, id: present(drafts, "the branch").id });
    await fixture.simulation.idle();
    const before = await contentOf(fixture);

    // restore it, and delete it
    await backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    expect((await contentOf(fixture)).resources).toEqual(full.resources);
    expect([drafted.length > 0, await draftedOf()]).toEqual([true, drafted]);
    await backup.delete({ spaceId, id });
    await fixture.simulation.idle();

    // undo the restore with the copy, which retains the repository
    const { table } = object.backup;
    const [copy] = await fixture.database.select().from(table).where(eq(table.undoesId, id));
    await backup.restore({ spaceId, id: present(copy, "the copy").id });
    await fixture.simulation.idle();
    const after = await contentOf(fixture);
    expect(after.resources).toEqual(resourcesOf(before, full));
    expect(await draftedOf()).toEqual([]);
    expect(differencesOf(before, after)).toEqual({
        // build the discarded branch again
        destack__object__branch: {
            added: 0,
            deleted: 0,
            changed: ["built", "revision", "updatedById", "updatedByType"],
        },
        // number later backups after the copy, and count on in the changed notes
        destack__object__counter: { added: 1, deleted: 1, changed: [] },
        example__journal__note: COUNTED,
        // add the restore and its undo to the history, without that of the deleted backup
        destack__object__revision: { added: 10, deleted: 1, changed: [] },
    });
});

test("write after a restore ends", async () => {
    // back up a space with a note
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { note: notes } = fixture.as(fixture.owner.subject).client(journal);
    const { id: note } = await notes.create({ scope: spaceId, title: "Plans", body: [] });
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();
    const titleOf = async () => (await notes.get({ scope: spaceId, id: note })).title;

    // read and write as the person who restores it, for a restore that succeeds and one that fails
    const failure = InstallationError.of("BACKUP_INVALID", "backup is invalid: test");
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on its restore
    const { record } = SpaceRestore.prototype;
    const outcomes: unknown[] = [];
    for (const isFailing of [false, true]) {
        await notes.update({ scope: spaceId, id: note, title: "Before" });
        await fixture.simulation.idle();
        let writing: Promise<unknown> = Promise.resolve();
        let reading: Promise<string> = Promise.resolve("");
        const titles: string[] = [];
        {
            using _record = vi
                .spyOn(SpaceRestore.prototype, "record")
                .mockImplementation(async function (this: SpaceRestore, store) {
                    writing = refusal(notes.update({ scope: spaceId, id: note, title: "During" }));
                    titles.push(await titleOf());
                    const outcome = await record.call(this, store);
                    reading = titleOf();

                    return outcome;
                });
            using history = vi.spyOn(TrackedHistory, "recordDifference");
            if (isFailing) {
                history.mockRejectedValue(failure);
            }
            await backup.restore({ spaceId, id });
            await fixture.simulation.idle();
        }
        titles.push(await fixture.simulation.wait(reading));
        outcomes.push([titles, await fixture.simulation.wait(writing), await titleOf()]);
    }
    expect(outcomes).toEqual([
        [["Plans", "Plans"], "done", "During"],
        [["Plans", "Before"], "done", "During"],
    ]);
    fixture.takeRefusals();
});

test("refuse an upload and a push during a restore", async () => {
    // back up a space with a repository
    const { fixture, bucket } = await openSpace();
    const { id: spaceId } = fixture;
    const { repository: repositories } = fixture.as(fixture.owner.subject).client(registryPackage);
    const { id: repositoryId } = await repositories.create({
        spaceId,
        account: fixture.accountReference,
        name: "plans",
        hosting: "platform",
    });
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();

    // sign an upload into its bucket, and open the repository as each request of a push does
    const [files] = await fixture.database.select().from(object.bucket.table);
    const { location, credentials } = await (
        await fixture.buckets()
    ).locate({ scope: spaceId, bucketId: present(files, "the bucket").id }, "write");
    const endpoint = new URL(`https://s3--${spaceId}.destack.space`);
    const { crypto, clock } = fixture.environment;
    const upload = async () => {
        const request = new Request(S3Location.url({ ...location, endpoint }, "notes/a.txt").href, {
            method: "PUT",
        });
        const signature = new S3Signature({ region: location.region, crypto });
        const signed = await signature.presign(request, credentials, 60, clock.now());
        const gateway = await (await fixture.space).gateway();
        const sent = new Request(signed.url, { method: "PUT", body: "first" });
        const answer = await gateway.serve(sent);

        return [answer.status, answer.headers.get("retry-after")];
    };
    const push = async () => {
        const caller = AccessContext.of(Caller.of(fixture.owner.subject), clock.now());
        const target = { spaceId, id: repositoryId };

        return await refusal(
            (await fixture.store()).query(caller, repository.call("push", target)),
        );
    };
    expect(await push()).toBe("done");

    // upload and push while the restore records its changes
    const answers: unknown[] = [];
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on its restore
    const { record } = SpaceRestore.prototype;
    {
        using _ = vi.spyOn(SpaceRestore.prototype, "record").mockImplementation(async function (
            this: SpaceRestore,
            store,
        ) {
            answers.push(await upload(), await (await bucket()).head("notes/a.txt"));
            answers.push(await push());

            return await record.call(this, store);
        });
        await backup.restore({ spaceId, id });
        await fixture.simulation.idle();
    }
    expect(answers).toEqual([
        [503, "1"],
        null,
        [
            "SERVICE_UNAVAILABLE",
            "SPACE_UNAVAILABLE",
            `space '${spaceId}' is unavailable: being restored`,
        ],
    ]);

    // upload and push after it
    expect(await push()).toBe("done");
    expect(await upload()).toEqual([200, null]);
    expect(await (await (await bucket()).get("notes/a.txt"))?.text()).toBe("first");
    fixture.takeRefusals();
});

test("start apps after a failed restore", async () => {
    // install an app that writes a file whenever it starts
    let runtime: StartingRuntime | undefined;
    const fixture = await TestSpace.open({
        runtime: (machine) => (runtime ??= new StartingRuntime(machine)),
    });
    const { id: spaceId } = fixture;
    const starts: (Subject | null)[] = [];
    const writes: Promise<unknown>[] = [];
    present(runtime, "the runtime").onStart = async ({ resources }) => {
        const space = await fixture.space;
        starts.push(space.restorer);
        const { id: bucketId } = present(resources[0], "the bucket");
        const files = await (
            await fixture.buckets()
        ).open({ bucketId: schema.identifier("bucket").parse(bucketId) });
        writes.push(files.put(`starts/${starts.length}.txt`, "started"));
    };
    await fixture.install(
        await TestRelease.of(JOTTER, fixture.environment.crypto, { resources: [FILES] }),
    );
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();

    // fail the restore after it wrote the objects
    {
        const failure = InstallationError.of("BACKUP_INVALID", "backup is invalid: test");
        using _ = vi.spyOn(TrackedHistory, "recordDifference").mockRejectedValue(failure);
        await backup.restore({ spaceId, id });
        await fixture.simulation.idle();
    }
    await Promise.all(writes);

    // start it before the backup and after the undo alone, and retain what it wrote then
    const [files] = await fixture.database.select().from(object.bucket.table);
    const { id: bucketId } = present(files, "the bucket");
    const listed = await (await (await fixture.buckets()).open({ bucketId })).list();
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    expect({
        starts,
        files: listed.files.map(({ key }) => key),
        reason: row?.conditions["ready"]?.reason,
    }).toEqual({
        starts: [null, null],
        files: ["starts/1.txt", "starts/2.txt"],
        reason: "BACKUP_INVALID",
    });
    fixture.takeRefusals();
});

test("restore a removed app", async () => {
    // write objects, a file and a repository
    const { fixture, bucket, storage } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await fill(fixture);
    await (await bucket()).put("notes/a.txt", "first");
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "one\n");
    await worktree.push(await storage.create("only"), "main");
    await fixture.simulation.idle();

    // back it up
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const before = await contentOf(fixture);
    const { id } = await owner.backup.create({ spaceId, title: "Before the trip" });
    await fixture.simulation.idle();

    // remove the app with its data, and every resource with its content
    const [app] = await owner.installation.findMany({
        scope: spaceId,
        where: { packageId: journal.id },
    });
    await owner.installation.purge({ scope: spaceId, id: present(app, "the journal").id });
    await fixture.simulation.idle();
    await storage.delete("only");
    await (await bucket()).delete("notes/a.txt");
    await fixture.database.transaction(async (transaction) => {
        for (const { table } of [object.bucket, object.gitStorage]) {
            await transaction.delete(table);
        }
    });
    await fixture.simulation.idle();

    // restore the backup, and read the same space
    const removed = await contentOf(fixture);
    await owner.backup.restore({ spaceId, id });
    await fixture.simulation.idle();
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));
    const restored = present(row, "the backup");
    expect([object.backup.progress(restored), restored.restore]).toEqual(["current", null]);
    const after = await contentOf(fixture);
    expect(after.resources).toEqual(before.resources);
    expect(differencesOf(before, after)).toEqual({
        // grant the apps their storage and rows again
        destack__access__relationship: { added: 2, deleted: 2, changed: [] },
        // provision the storage again, and leave what the forge has declared anew
        destack__installation__bucket: {
            added: 0,
            deleted: 0,
            changed: ["conditions", "generation", "revision"],
        },
        destack__installation__database_state: COUNTED,
        destack__installation__git: {
            added: 1,
            deleted: 1,
            changed: ["conditions", "generation", "revision"],
        },
        destack__installation__installation: {
            added: 0,
            deleted: 0,
            changed: [
                "conditions",
                "currentId",
                "deployedId",
                "desiredId",
                "generation",
                "revision",
            ],
        },
        destack__installation__installation_revision: {
            added: 1,
            deleted: 0,
            changed: ["revision"],
        },
        // add to the history, and count on in the rows that came back
        destack__object__revision: { added: 7, deleted: 0, changed: ["revision"] },
        destack__object__comment: COUNTED,
        destack__object__file: COUNTED,
        destack__object__link: COUNTED,
        destack__object__cover: COUNTED,
        destack__object__reaction: COUNTED,
        destack__object__tagging: COUNTED,
        destack__access__role: COUNTED,
        example__journal__note: COUNTED,
        example__journal__reading_list: COUNTED,
        // build the branch again over the rows that came back
        destack__object__branch: {
            added: 0,
            deleted: 0,
            changed: ["built", "revision"],
        },
        // number later backups after the copy
        destack__object__counter: { added: 1, deleted: 0, changed: [] },
    });

    // use the app again
    const notes = fixture.as(fixture.owner.subject).client(journal).note;
    const written = await notes.create({ scope: spaceId, title: "Back again", body: [] });
    expect((await notes.get({ scope: spaceId, id: written.id })).title).toBe("Back again");
    expect(fixture.takeRefusals()).toEqual([]);

    // undo the restore, and read the space without the app
    const [copy] = await fixture.database.select().from(table).where(eq(table.undoesId, id));
    await owner.backup.restore({ spaceId, id: present(copy, "the copy before").id });
    await fixture.simulation.idle();
    const undone = await fixture.database.select().from(table).orderBy(table.createdAt);
    expect(undone.map((each) => object.backup.progress(each))).toEqual([
        "current",
        "current",
        "current",
    ]);
    const again = await contentOf(fixture);
    const stored = [
        ...(await fixture.database.select().from(object.bucket.table)),
        ...(await fixture.database.select().from(object.gitStorage.table)),
    ];
    const retained = stored.filter(({ deletedAt }) => deletedAt !== null).map(({ name }) => name);
    expect(retained).toEqual(["files", "repositories"]);
    expect(again.resources.filter(({ name }) => !retained.includes(name))).toEqual(
        removed.resources,
    );
    const installations = await owner.installation.findMany({ scope: spaceId });
    expect(installations.map(({ name }) => name).toSorted()).toEqual(["forge", "home", "vault"]);
    expect(differencesOf(removed, again)).toEqual({
        // retain the storage that came back, as an uninstall does
        destack__installation__bucket: { added: 1, deleted: 0, changed: [] },
        destack__installation__git: { added: 1, deleted: 0, changed: [] },
        // build the branch again over the rows that went
        destack__object__branch: {
            added: 0,
            deleted: 0,
            changed: ["built", "revision"],
        },
        // number later notes and backups after those that went
        destack__object__counter: { added: 2, deleted: 2, changed: [] },
        // record the restore
        destack__object__revision: { added: 2, deleted: 0, changed: [] },
    });
    expect(fixture.takeRefusals()).toEqual([]);
});

test("index after a restart", async () => {
    // back up a space, and rename its note
    const { fixture, backup, id, titlesOf } = await openRenamed();
    const { id: spaceId } = fixture;

    // restore it, and stop the machine before it indexes the note
    const restored: unknown[] = [];
    {
        const { promise } = Promise.withResolvers<void>();
        using _index = vi.spyOn(Space.prototype, "awaitOpen").mockReturnValue(promise);
        await backup.restore({ spaceId, id });
        await fixture.simulation.idle();
        restored.push(await titlesOf());
        await fixture.stop();
    }

    // index them without a search after the start
    await fixture.restart({});
    await fixture.simulation.idle();
    expect({ restored, after: await titlesOf() }).toEqual({
        restored: [["Harbour", "Pier"]],
        after: ["Lighthouse", "Pier"],
    });
});

test("index after a restore", async () => {
    // back up a space, and rename its note
    const { fixture, backup, id, titlesOf } = await openRenamed();

    // give the index time while the restore records its changes
    const during: unknown[] = [];
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on its restore
    const { record } = SpaceRestore.prototype;
    using _ = vi.spyOn(SpaceRestore.prototype, "record").mockImplementation(async function (
        this: SpaceRestore,
        store,
    ) {
        await fixture.environment.clock.sleep(5000);
        during.push(await titlesOf());

        return await record.call(this, store);
    });
    await backup.restore({ spaceId: fixture.id, id });
    await fixture.simulation.sleep(10_000);
    expect({ during, after: await titlesOf() }).toEqual({
        during: [["Harbour", "Pier"]],
        after: ["Lighthouse", "Pier"],
    });
});

test("compare a backup without writing blobs", async () => {
    // back up a space, and rename its note
    const { fixture, backup, id } = await openRenamed();
    const space = await fixture.space;
    const blobsOf = async () =>
        (await space.database.snapshot().read(blobTable).findMany()).map((row) => row.digest);
    const before = await blobsOf();

    // compare the backup, and expect no new blob
    const compared = await backup.compare({ spaceId: fixture.id, id });
    expect(compared.changes).toHaveLength(1);
    expect(await blobsOf()).toEqual(before);
});

test("compare a backup with archived events", async () => {
    // back up a space, rename its note, and archive its events
    const { fixture, backup, id } = await openRenamed();
    const space = await fixture.space;
    await space.events.flush();
    await fixture.simulation.idle();

    // expect the renamed note alone
    const compared = await backup.compare({ spaceId: fixture.id, id });
    expect(
        compared.changes.map(({ type, added, changed, trashed, deleted }) => ({
            type,
            added,
            changed,
            trashed,
            deleted,
        })),
    ).toEqual([{ type: "note", added: 0, changed: 1, trashed: 0, deleted: 0 }]);
});

test("compare a backup without an uninstalled app", async () => {
    // purge the journal, then back up
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    await fixture.install(JOURNAL_PACKAGE.build);
    await fixture.simulation.idle();
    const [initial] = await owner.installation.findMany({
        scope: spaceId,
        where: { packageId: journal.id },
    });
    await owner.installation.purge({ scope: spaceId, id: present(initial, "the journal").id });
    await fixture.simulation.idle();
    const { id } = await owner.backup.create({ spaceId, title: "Without journal" });
    await fixture.simulation.idle();

    // install the journal again and create two notes
    await fixture.install(JOURNAL_PACKAGE.build);
    const notes = fixture.as(fixture.owner.subject).client(journal).note;
    await notes.create({ scope: spaceId, title: "First", body: [] });
    await notes.create({ scope: spaceId, title: "Second", body: [] });
    await fixture.simulation.idle();

    // compare the present rows with the backup
    const space = await fixture.space;
    const [row] = await fixture.database
        .select({ snapshot: object.backup.table.snapshot })
        .from(object.backup.table)
        .where(eq(object.backup.table.id, id));
    const wanted = present(row?.snapshot, "the backup snapshot");
    await using store = await TemporaryBlobs.open(space);
    const copy = await SpaceSnapshot.read(space.blobs, wanted);
    const base = await SpaceSnapshot.database(space, store, copy);
    const difference = await SpaceDifference.of(space, {
        base,
        wanted,
        selection: null,
        restore: null,
        store,
    });
    const { objects } = await space.store();
    const { types } = await difference.count(objects, null);
    expect(
        types
            .filter((each) => each.packageId === journal.id)
            .map(({ type, added, changed, trashed, deleted }) => ({
                type,
                added,
                changed,
                trashed,
                deleted,
            })),
    ).toEqual([{ type: "note", added: 0, changed: 0, trashed: 0, deleted: 2 }]);
});
