import { principal, Role } from "@destack/access";
import { eq, TABLE } from "@destack/db";
import { BuildError } from "@destack/build/error";
import { BlobStore, DatabaseHandle } from "@destack/db/database";
import type { Event } from "@destack/event";
import * as object from "@destack/installation/object";
import { Build } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { ObjectFileClient } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { canonicalize, Identifier, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test, vi } from "@destack/test";
import { contentOf, openHome, openSpace } from "../../tests/fixture/content.ts";
import { fill, journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import type { TestSpace } from "../test/index.ts";
import { SpaceExport } from "./export.ts";
import { Space } from "./space.ts";

/** Write a space as a file, as its owner. */
async function exportSpace(fixture: TestSpace): Promise<Blob> {
    // back it up
    const owner = fixture.person(await fixture.universe.elevate(fixture.owner));
    const { backup } = owner.client(installationPackage);
    const { id } = await backup.create({ spaceId: fixture.id, title: "Before the trip" });
    await fixture.simulation.idle();

    // write the backup
    const { table } = object.backup;
    const [row] = await fixture.database.select().from(table).where(eq(table.id, id));

    return await new Response(
        new SpaceExport(await fixture.space).write(present(row, "the backup")),
    ).blob();
}

/** List the texts of every row and event of a space that contain one of some identifiers. */
async function mentionsOf(fixture: TestSpace, identifiers: readonly string[]): Promise<string[]> {
    // search the rows
    const { database, events } = await fixture.space;
    const found: string[] = [];
    const search = (name: string, value: unknown) => {
        const text = canonicalize(schema.json().parse(value));
        for (const id of identifiers) {
            const at = text.indexOf(id);
            if (at >= 0) {
                found.push(`${name}: ${text.slice(Math.max(0, at - 60), at + id.length)}`);
            }
        }
    };
    for (const table of await DatabaseHandle.applied(database)) {
        for (const row of await database.select().from(table)) {
            const entries = Object.entries(row).filter(
                ([, value]) => !(value instanceof Uint8Array),
            );
            search(table[TABLE].sqlName, Object.fromEntries(entries));
        }
    }

    // search the events
    for (const kind of events.kinds) {
        const page = await events.query(kind, { scopes: [fixture.id] }, { limit: 1000 });
        page.events.forEach((event) => {
            search(kind.key, event);
        });
    }

    return found;
}

/** Import a file into a home as its owner, and restore it. */
async function importFile(target: TestSpace, file: Blob) {
    // upload it
    const owner = target.person(await target.universe.elevate(target.owner));
    const { url, fetch } = owner.endpoint(installationPackage);
    const { environment } = target;
    const files = new ObjectFileClient({ url: schema.string().parse(url), fetch, environment });
    const source = {
        size: file.size,
        slice: (start: number, end: number) => file.slice(start, end),
    };
    const named = { name: "ada.destack", type: "application/octet-stream" };
    const uploaded = await files.upload(source, named).done;

    // import it as a backup, then restore that
    const { backup } = owner.client(installationPackage);
    const { id } = await backup.import({ spaceId: target.id, file: uploaded });
    await target.simulation.idle();
    const { changes, people, file: brought } = await backup.compare({ spaceId: target.id, id });
    await backup.restore({ spaceId: target.id, id });
    await target.simulation.idle();

    // call the space until the restore ends, as a person who waits for it does
    const { table } = object.backup;
    const read = async () =>
        (await target.database.select().from(table).where(eq(table.id, id))).at(0);
    let attempts = 1;
    for (; (await read())?.restore !== null && attempts < 10; attempts += 1) {
        await refusal(backup.get({ scope: target.id, id }));
        await target.simulation.sleep(60_000);
    }

    // read how it ended
    const row = await read();
    const { title, reason, file: left, omitted, restore, conditions } = present(row, "the import");

    return {
        notes: changes.find(({ type }) => type === "note")?.added,
        installations: brought?.installations.map(({ name, code }) => [name, code]),
        people,
        title,
        reason,
        file: left,
        restore,
        ready: conditions["ready"]?.status,
        omitted: omitted.map((each) => [each.kind, each.title, each.count]),
    };
}

/** List the events of a space by kind, without identifiers that only it has. */
async function eventsOf(fixture: TestSpace): Promise<ReadonlyMap<string, readonly Event[]>> {
    const { events } = await fixture.space;
    const pages = await Promise.all(
        events.kinds.map(async (kind) => {
            const page = await events.query(kind, { scopes: [fixture.id] }, { limit: 1000 });

            return [kind.key, page.events] as const;
        }),
    );

    return new Map(pages.filter(([, listed]) => listed.length > 0));
}

test("import the space of another person", async () => {
    // fill a home, and share a note with a guest who has a diary there
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    const guest = await fixture.universe.signIn("cleo@example.org");
    const { diary, note } = journal.objects;
    const own = source.as(source.owner.subject);
    const { note: notes, diary: diaries, walk } = own.client(journal);
    const shared = await notes.create({ scope: source.id, title: "Shared", body: [] });
    await own.client(objectPackage).relationship.create({
        object: note.reference(source.id, shared.id),
        role: Role.VIEWER,
        subject: guest.subject,
    });
    const agent = principal.agent.reference(
        source.owner.account,
        Identifier.create("agent", source.environment),
    );
    const contact = principal.contact.reference(Scope.universe.id, "email:dora@example.org");
    for (const [title, owner] of [
        ["Mine", guest.subject],
        ["Of an agent", agent],
        ["Of a contact", contact],
    ] as const) {
        const written = await diaries.create({ spaceId: source.id, title, secret: "blue" });
        const {
            packageId: ownerPackageId,
            type: ownerType,
            scope: ownerScope,
            id: ownerId,
        } = owner;
        await source.database.transaction(async (transaction) => {
            await transaction
                .update(diary.table)
                .set({ ownerPackageId, ownerType, ownerScope, ownerId })
                .where(eq(diary.table.id, written.id));
        });
    }

    // record walks of the owner
    for (const place of ["Lake", "Hill", "Shore"]) {
        const id = Identifier.create("walk", source.environment);
        const time = source.environment.clock.now() * 1000;
        const person = source.owner.subject.id;
        await walk.record({ spaceId: source.id, id, time, person, data: { place } });
    }
    await source.simulation.idle();
    const file = await exportSpace(source);
    const history = await eventsOf(source);

    // import it into the home of another person
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const ended = {
        notes: 4,
        installations: [["journal", "destack"]],
        people: [],
        title: "Before the trip",
        reason: "import",
        file: null,
        restore: null,
        ready: "true",
        omitted: [
            ["secret", "token", 1],
            ["share", "Shared", 1],
        ],
    };
    expect(await importFile(target, file)).toEqual(ended);

    // give the diary to its new owner, with its encrypted value
    const diariesOf = async ({ database }: TestSpace) =>
        (await database.select().from(diary.table).orderBy(diary.table.createdAt)).map((row) => [
            row.title,
            row.secret,
            row.ownerType,
            row.ownerId,
        ]);
    const bob = target.owner.subject.id;
    expect(await diariesOf(target)).toEqual(diariesFor(bob));
    const asGuest = target.person(guest).client(journal);
    expect(await asGuest.diary.findMany({ scope: target.id })).toEqual([]);

    // leave no identifier of the source
    const identifiers = [source.id, source.owner.account, source.owner.subject.id, agent.id];
    expect((await mentionsOf(source, identifiers)).length).toBeGreaterThan(0);
    expect(await mentionsOf(target, identifiers)).toEqual([]);

    // move each event once, with the places of the walks
    const moved = await eventsOf(target);
    const missing = [...history].flatMap(([kind, events]) => {
        const ids = new Set(moved.get(kind)?.map(({ id }) => id));

        return events.filter(({ id }) => !ids.has(id)).map(({ id }) => `${kind} ${id}`);
    });
    expect(missing).toEqual([]);
    const walks = [...moved].find(([kind]) => kind.endsWith("/walk"))?.[1] ?? [];
    expect(walks.map(({ keys, data }) => [keys["person"], data])).toEqual([
        [bob, { place: "Lake" }],
        [bob, { place: "Hill" }],
        [bob, { place: "Shore" }],
    ]);

    // lose the store of blobs in both steps of an import into a third home
    const { fixture: stopped } = await openHome(fixture, "dan@example.org");
    const stops: Record<string, number[]> = { copy: [], write: [1, 10], record: [1, 12, 20] };
    const reads = { copy: 0, write: 0, record: 0, undo: 0 };
    const calls: unknown[] = [];
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each store
    const { read } = BlobStore.prototype;
    const { table } = object.backup;
    {
        using _ = vi.spyOn(BlobStore.prototype, "read").mockImplementation(async function* (
            this: BlobStore,
            digest,
        ) {
            const rows = await stopped.database.select().from(table);
            const step = rows.find((row) => row.restore !== null)?.restore?.step;
            if (step !== undefined) {
                reads[step] += 1;

                // call the space once while its history moves, as a guest and as its owner
                if (step === "record" && reads.record === 6) {
                    for (const person of [guest, stopped.owner]) {
                        const { diary: listed } = stopped.person(person).client(journal);
                        calls.push(await refusal(listed.findMany({ scope: stopped.id })));
                    }
                }
                if (stops[step]?.includes(reads[step]) === true) {
                    throw BuildError.of("STORE_UNAVAILABLE", "the store is unavailable: test");
                }
            }
            yield* read.call(this, digest);
        });
        expect(await importFile(stopped, file)).toEqual(ended);
    }
    expect(calls).toEqual([
        [
            "SERVICE_UNAVAILABLE",
            "SPACE_UNAVAILABLE",
            `space '${stopped.id}' is unavailable: being restored`,
        ],
        "done",
    ]);
    stopped.expectRefusals([
        [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            `space '${stopped.id}' is unavailable: cannot start: the store is unavailable: test`,
        ],
    ]);

    // compare it with the import that nothing interrupted
    expect(await diariesOf(stopped)).toEqual(diariesFor(stopped.owner.subject.id));
    expect(await mentionsOf(stopped, identifiers)).toEqual([]);
    expect(sizesOf(await eventsOf(stopped))).toEqual(sizesOf(moved));
    const { rows } = await contentOf(stopped);
    expect(sizesOf(rows)).toEqual(sizesOf((await contentOf(target)).rows));
});

test("import a space without the code of an app", async () => {
    // write a home with an app as a file
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    await source.simulation.idle();
    const file = await exportSpace(source);

    // read the image of the app
    const { build, installation, installationRevision } = object;
    const reader = source.database.snapshot();
    const [app] = await reader
        .read(installation.table)
        .findMany({ where: { packageId: journal.id } });
    const revision = await reader
        .read(installationRevision.table)
        .findFirst({ where: { id: present(app?.current, "the revision").id } });
    const built = await reader
        .read(build.table)
        .findFirst({ where: { id: present(revision, "the revision").build.id } });
    const image = Build.image(present(built, "the build"));

    // import it where the code does not load, then where the app has no release
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each space
    const { isLoadable } = Space.prototype;
    using _loadable = vi.spyOn(Space.prototype, "isLoadable").mockImplementation(async function (
        this: Space,
        digest,
    ) {
        return digest !== image && (await isLoadable.call(this, digest));
    });
    const outcomes: Record<string, unknown> = {};
    for (const [name, email] of [
        ["unloaded", "bob@example.org"],
        ["unreleased", "dan@example.org"],
    ] as const) {
        const { fixture: target } = await openHome(fixture, email);
        const { distribution } = target.machine;
        const release = distribution.release.bind(distribution);
        using _release = vi
            .spyOn(distribution, "release")
            .mockImplementation((packageId) =>
                name === "unreleased" && packageId === journal.id
                    ? undefined
                    : release.call(distribution, packageId),
            );
        const imported = await importFile(target, file);

        // read what is left of the app
        const { rows } = await contentOf(target);
        const names = [...rows.keys()].filter((each) => each.startsWith("example__journal"));
        const apps = await target.database
            .select()
            .from(installation.table)
            .where(eq(installation.table.packageId, journal.id));
        outcomes[name] = { ...imported, names, apps: apps.length };
        target.takeRefusals();
    }
    const secret = ["secret", "token", 1];
    const omitted = ["installation", "journal", 4];
    const ended = { people: [], title: "Before the trip", reason: "import", restore: null };
    expect(outcomes).toEqual({
        unloaded: {
            ...ended,
            notes: 3,
            installations: [["journal", "destack"]],
            file: null,
            ready: "false",
            omitted: [secret],
            names: [],
            apps: 0,
        },
        unreleased: {
            ...ended,
            notes: undefined,
            installations: [],
            file: null,
            ready: "true",
            omitted: [secret, omitted],
            names: [],
            apps: 0,
        },
    });
});

/** Write the diaries that a person owns after an import. */
function diariesFor(id: string): string[][] {
    return ["Mine", "Of an agent", "Of a contact"].map((title) => [title, "blue", "user", id]);
}

/** Count the entries of each list. */
function sizesOf(lists: ReadonlyMap<string, readonly unknown[]>): Record<string, number> {
    return Object.fromEntries([...lists].map(([name, listed]) => [name, listed.length]));
}
