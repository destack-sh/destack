import { AccessContext, Caller, principal } from "@destack/access";
import { eq } from "@destack/db";
import { DatabaseHandle, DatabaseSnapshot, SnapshotPage } from "@destack/db/database";
import type { SpaceSelection } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { eventSegment } from "@destack/event";
import { log, visit } from "@destack/observability/object";
import { Digest, Identifier, present, schema } from "@destack/schema";
import { call } from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { expect, test } from "@destack/test";
import { Scope } from "@destack/sync";
import { contentOf, differencesOf, openSpace } from "../../tests/fixture/content.ts";
import { journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { SpaceDifference } from "./difference.ts";
import { SpaceSnapshot } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** How long an upload is leased: a day. */
const DAY_MILLISECONDS = 24 * 60 * 60_000;

/** How long an unreferenced blob stays before its deletion: an hour. */
const GRACE_MILLISECONDS = 60 * 60_000;

/** Count what separates two snapshots of a space. */
async function countBetween(space: Space, base: Digest, wanted: Digest) {
    const options = {
        base: { digest: base, store: space.blobs },
        wanted: { digest: wanted, store: space.blobs },
        selection: null,
        restore: null,
    };

    const difference = await SpaceDifference.of(space, options);
    const { objects } = await space.store();

    return (await difference.count(objects, null)).types;
}

test("count changed objects", async () => {
    // copy a space with two notes
    const { fixture } = await openSpace();
    await fixture.install(JOURNAL_PACKAGE.build);
    const { note } = fixture.as(fixture.owner.subject).client(journal);
    const create = (title: string) => note.create({ scope: fixture.id, title, body: [] });
    const first = await create("First");
    await create("Second");
    await fixture.simulation.idle();
    const space = await fixture.space;
    const { digest: base } = await SpaceSnapshot.create(space);

    // change one and add another
    await note.update({ id: first.id, scope: fixture.id, title: "Changed" });
    await create("Third");
    await fixture.simulation.idle();
    const { digest } = await SpaceSnapshot.create(space);

    // count both, and nothing between equal snapshots
    expect({
        changed: await countBetween(space, base, digest),
        equal: await countBetween(space, digest, digest),
    }).toEqual({
        changed: [
            { ...journal.objects.note.typeReference, added: 1, changed: 1, trashed: 0, deleted: 0 },
        ],
        equal: [],
    });
});

test("count the objects of a removed app", async () => {
    // copy a space with a note, and purge its app
    const { fixture } = await openSpace();
    await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject);
    await owner.client(journal).note.create({ scope: fixture.id, title: "First", body: [] });
    await fixture.simulation.idle();
    const space = await fixture.space;
    const { digest: base } = await SpaceSnapshot.create(space);
    const { installation } = owner.stepUp().client(installationPackage);
    const where = { packageId: journal.id };
    const [app] = await installation.findMany({ scope: fixture.id, where });
    await installation.purge({ scope: fixture.id, id: present(app, "the journal").id });
    await fixture.simulation.idle();
    const { digest } = await SpaceSnapshot.create(space);

    // count the note as deleted, and as added on the way back
    const { packageId } = journal.objects.note.typeReference;
    const counts = async (from: Digest, to: Digest) =>
        (await countBetween(space, from, to)).filter((each) => each.packageId === packageId);
    const note = journal.objects.note.typeReference;
    expect({ gone: await counts(base, digest), back: await counts(digest, base) }).toEqual({
        gone: [{ ...note, added: 0, changed: 0, trashed: 0, deleted: 1 }],
        back: [{ ...note, added: 1, changed: 0, trashed: 0, deleted: 0 }],
    });
});

test("retain files of a removed app", async () => {
    // write a note with a cover
    const { fixture } = await openSpace();
    const { id: scope, environment } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject);
    const { url, fetch } = owner.endpoint(journal);
    const files = new ObjectFileClient({ url: schema.string().parse(url), fetch, environment });
    const picture = { name: "cover.webp", type: "image/webp" };
    const cover = await files.upload(new Blob(["cover"]), picture).done;
    await owner.client(journal).note.create({ scope, title: "Plans", body: [], cover });

    // remove the app, retaining its data, and open the space again
    const { installation } = owner.stepUp().client(installationPackage);
    const [app] = await installation.findMany({ scope, where: { packageId: journal.id } });
    await installation.delete({ scope, id: present(app, "the journal").id });
    await fixture.simulation.idle();
    await fixture.restart({});

    // copy the space, then collect blobs past the lease of the upload and the grace
    const space = await fixture.space;
    const { blobs } = await SpaceSnapshot.create(space);
    const { simulation } = fixture;
    await simulation.jump(environment.clock.now() + DAY_MILLISECONDS);
    await space.blobs.collect();
    await simulation.jump(environment.clock.now() + GRACE_MILLISECONDS);
    await space.blobs.collect();

    // expect the cover in the copy and in the space
    expect({
        copied: blobs.filter((digest) => cover.parts.includes(digest)),
        missing: await space.blobs.missing(cover.parts),
    }).toEqual({ copied: cover.parts, missing: [] });
});

test("restore chosen notes", async () => {
    // copy a space with a note that has a comment, and another note
    const { fixture } = await openSpace();
    await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject);
    const client = owner.client(journal);
    const scope = fixture.id;
    const [first, second] = [
        await client.note.create({ scope, title: "First", body: [] }),
        await client.note.create({ scope, title: "Second", body: [] }),
    ];
    const { comment } = owner.client(objectPackage);
    const parent = journal.objects.note.reference(scope, first.id);
    await comment.create({ scope, parent, body: [] });
    await fixture.simulation.idle();
    const space = await fixture.space;
    const { digest } = await SpaceSnapshot.create(space);

    // change every object, and add a note
    await client.note.update({ id: first.id, scope, title: "Changed" });
    await client.note.update({ id: second.id, scope, title: "Changed too" });
    await client.note.create({ scope, title: "Third", body: [] });
    await fixture.database.transaction(async (transaction) => {
        await transaction.delete(objectPackage.objects.comment.table);
    });
    await fixture.simulation.idle();
    const changed = await contentOf(fixture);

    // restore the first note alone
    const { digest: base } = await SpaceSnapshot.create(space);
    const tables = await DatabaseHandle.applied(fixture.database);
    const { note } = journal.objects;
    const restore = await SpaceDifference.of(space, {
        base: { digest: base, store: space.blobs },
        wanted: { digest, store: space.blobs },
        selection: [{ ...note.typeReference, where: { id: first.id } }],
        restore: {
            undone: null,
            caller: fixture.owner.subject,
            time: fixture.environment.clock.now(),
        },
    });
    const difference = await restore.database(tables);
    await fixture.database.transaction((transaction) => difference.write(transaction), {
        constraints: "deferred",
    });

    // bring back its title and comment, and leave the other notes
    expect(differencesOf(changed, await contentOf(fixture))).toEqual({
        destack__object__comment: { added: 1, deleted: 0, changed: [] },
        destack__object__revision: { added: 1, deleted: 0, changed: [] },
        example__journal__note: { added: 0, deleted: 0, changed: ["revision", "title"] },
    });
    const titles = await fixture.database.select().from(note.table).orderBy(note.table.createdAt);
    expect(titles.map(({ title }) => title).toSorted()).toEqual(["Changed too", "First", "Third"]);
});

test("select readable objects", async () => {
    // write a diary of the owner and one of another person, each with an entry
    const { fixture } = await openSpace();
    await fixture.install(JOURNAL_PACKAGE.build);
    const { subject } = fixture.owner;
    const client = fixture.as(subject).client(journal);
    const scope = fixture.id;
    const { diary, entry, note } = journal.objects;
    const own = await client.diary.create({ spaceId: scope, title: "Own", secret: "one" });
    const other = await client.diary.create({ spaceId: scope, title: "Private", secret: "two" });
    await client.entry.create({ spaceId: scope, title: "Own entry", diary: { id: own.id } });
    await client.entry.create({ spaceId: scope, title: "Private entry", diary: { id: other.id } });
    await client.note.create({ scope, title: "Plans", body: [] });
    await client.note.create({ scope, title: "Trips", body: [] });
    const stranger = principal.user.reference(
        Scope.universe.id,
        Identifier.create("user", fixture.environment),
    );
    await fixture.database.transaction(async (transaction) => {
        const { table } = diary;
        await transaction.update(table).set({ ownerId: stranger.id }).where(eq(table.id, other.id));
    });
    await fixture.simulation.idle();

    // read the titles of a cut, and whether any of its pages has the private one
    const space = await fixture.space;
    const { digest } = await SpaceSnapshot.create(space);
    const caller = AccessContext.of(Caller.of(subject), fixture.environment.clock.now());
    const cut = async (selection: SpaceSelection | null) => {
        const { digest: chosen } = await SpaceSnapshot.select(space, digest, caller, selection);
        const { database, omitted } = await SpaceSnapshot.read(space.blobs, chosen);
        const stored = await DatabaseSnapshot.read(space.blobs, database);
        const texts: string[] = [];
        for (const page of Object.values(stored.tables).flat()) {
            const rows = await SnapshotPage.encoded(space.blobs, page, fixture.environment);
            texts.push(...rows.map((row) => JSON.stringify(row)));
        }
        const titles: string[] = [];
        for (const { table } of [diary, entry, note]) {
            const { environment } = fixture;
            for await (const rows of DatabaseSnapshot.rows(
                space.blobs,
                stored,
                table,
                environment,
            )) {
                titles.push(...rows.map((row) => schema.string().parse(row["title"])));
            }
        }
        const isLeaked = texts.some((text) => text.includes("Private"));

        return { chosen, titles: titles.toSorted(), omitted, isLeaked };
    };

    // leave out the diary of the other person with its entry
    const { chosen, ...whole } = await cut(null);
    expect(whole).toEqual({
        titles: ["Own", "Own entry", "Plans", "Trips"],
        omitted: 2,
        isLeaked: false,
    });

    // restore the cut without deleting what it lacks
    const { digest: base } = await SpaceSnapshot.create(space);
    const tables = await DatabaseHandle.applied(fixture.database);
    const restore = await SpaceDifference.of(space, {
        base: { digest: base, store: space.blobs },
        wanted: { digest: chosen, store: space.blobs },
        selection: null,
        restore: { undone: null, caller: subject, time: fixture.environment.clock.now() },
    });
    const difference = await restore.database(tables);
    const counts = await Promise.all(
        [...difference.tables.values()].map((table) => difference.count(table)),
    );
    expect(counts.filter(({ deleted }) => deleted > 0)).toEqual([]);

    // cut it to one note
    const { chosen: _chosen, ...one } = await cut([
        { ...note.typeReference, where: { title: "Plans" } },
    ]);
    expect(one).toEqual({ titles: ["Plans"], omitted: 0, isLeaked: false });
});

test("skip segments of kinds without restore", async () => {
    // seed one segment for a non-restored telemetry kind (log) and one for a restored kind (visit)
    const { fixture } = await openSpace();
    const space = await fixture.space;
    const now = fixture.environment.clock.now();
    const logEvent = log.eventKind();
    const visitEvent = visit.eventKind();
    space.events.register([logEvent, visitEvent]);
    const logKind = logEvent.key;
    const visitKind = visitEvent.key;
    const bytes = new TextEncoder().encode("seg");
    const segmentDigest = await Digest.of(bytes, fixture.environment.crypto);
    await space.blobs.put(
        [
            {
                digest: segmentDigest,
                size: bytes.byteLength,
                open: async () => new Blob([bytes]).stream(),
            },
        ],
        { until: now + DAY_MILLISECONDS, isLocked: false },
    );
    await fixture.database.transaction(async (transaction) => {
        await transaction.insert(eventSegment).values(
            [logKind, visitKind].map((kind, index) => ({
                id: `seg-${index}`,
                scope: fixture.id,
                kind,
                digest: segmentDigest,
                bytes: bytes.byteLength,
                rows: 1,
                keys: {},
                ids: new Uint8Array(),
                grams: new Uint8Array(),
                from: now,
                to: now,
                flushedAt: now,
                expiresAt: now + DAY_MILLISECONDS,
                previous: null,
            })),
        );
    });

    // snapshot the space and verify visit stays while log is skipped
    const { digest } = await SpaceSnapshot.create(space);
    const snapshot = await SpaceSnapshot.read(space.blobs, digest);
    const rows = await DatabaseSnapshot.read(space.blobs, snapshot.database);
    const kinds: string[] = [];
    for await (const page of DatabaseSnapshot.rows(
        space.blobs,
        rows,
        eventSegment,
        fixture.environment,
    )) {
        kinds.push(...page.map((row) => schema.string().parse(row["kind"])));
    }
    expect(kinds.toSorted()).toEqual([call.eventKind().key, visitKind].toSorted());
});
