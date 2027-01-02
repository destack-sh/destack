import { principal, Role } from "@destack/access";
import { sudo } from "@destack/account/authentication";
import { space } from "@destack/account/object";
import { and, eq, inArray, sql, TABLE } from "@destack/db";
import { BuildError } from "@destack/build/error";
import { BlobStore, DatabaseHandle } from "@destack/db/database";
import type { Event } from "@destack/event";
import * as object from "@destack/installation/object";
import { Build } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { AccessPresentation, field, InstallationBindings, revision } from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { canonicalize, Digest, Identifier, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test, vi } from "@destack/test";
import { contentOf, openHome, openSpace } from "../../tests/fixture/content.ts";
import { fill, journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { Worktree } from "@destack/git/test";
import type { TestPerson } from "@destack/account/test";
import { causeOf, ids, type TestSpace } from "../test/index.ts";
import { main, notesBuild, noteType, requesting } from "../test/deployment.ts";
import { SpaceExport } from "./export.ts";
import { Space } from "./space.ts";

/** What the import of another person's space ends with. */
const ENDED = {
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
        ["secret", "diary pin", 3],
        ["share", "Shared", 1],
    ],
};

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

/** List the identifiers of the objects of a space that its file has. */
async function objectsOf(fixture: TestSpace): Promise<string[]> {
    const { database } = await fixture.space;
    const listed: string[] = [];
    for (const table of await DatabaseHandle.applied(database)) {
        const { restore, columns } = table[TABLE];
        if (restore === "none" || !Object.hasOwn(columns, "id") || !("scope" in columns)) {
            continue;
        }
        const rows: Record<string, unknown>[] = await database.select().from(table);
        const own = rows.filter(({ scope }) => scope === fixture.id);
        listed.push(...own.map(({ id }) => String(id)));
    }

    return listed;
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

/** Send a file to a home as its owner, for a backup to read. */
async function sendFile(target: TestSpace, file: Blob, person?: TestPerson) {
    // upload it
    const owner = target.person(person ?? (await target.universe.elevate(target.owner)));
    const { url, fetch } = owner.endpoint(installationPackage);
    const { environment } = target;
    const files = new ObjectFileClient({ url: schema.string().parse(url), fetch, environment });
    const source = {
        size: file.size,
        slice: (start: number, end: number) => file.slice(start, end),
    };
    const named = { name: "ada.destack", type: "application/octet-stream" };
    const uploaded = await files.upload(source, named).done;

    // import it as a backup
    const { backup } = owner.client(installationPackage);
    const { id } = await backup.import({ spaceId: target.id, file: uploaded });
    await target.simulation.idle();

    return { backup, id };
}

/** Import a file into a home as its owner, and restore it. */
async function importFile(target: TestSpace, file: Blob) {
    // read it as a backup, then restore that
    const { backup, id } = await sendFile(target, file);
    const { changes, people, file: brought } = await backup.compare({ spaceId: target.id, id });
    await backup.restore({ spaceId: target.id, id });
    await finishRestore(target, id);

    // read how it ended
    const { table } = object.backup;
    const [row] = await target.database.select().from(table).where(eq(table.id, id));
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

/** Call a space until its restore ends, as a person who waits for it does. */
async function finishRestore(target: TestSpace, id: Identifier<"backup">): Promise<void> {
    const { table } = object.backup;
    const { backup } = target.person(target.owner).client(installationPackage);
    await target.simulation.idle();
    for (let attempts = 0; attempts < 10; attempts += 1) {
        const [row] = await target.database.select().from(table).where(eq(table.id, id));
        if (row?.restore === null) {
            break;
        }
        await refusal(backup.get({ scope: target.id, id }));
        await target.simulation.sleep(60_000);
    }
}

/** List the titles of the notes that the owner of a space sees. */
async function titlesOf(fixture: TestSpace): Promise<string[]> {
    const { note } = fixture.as(fixture.owner.subject).client(journal);
    const notes = await note.findMany({ scope: fixture.id });

    return notes.map(({ title }) => title).toSorted();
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
    // import the file into the home of another person
    const { fixture, source, guest, agent, file } = await openSource();
    const history = await eventsOf(source);
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    expect(await importFile(target, file)).toEqual(ENDED);

    // give the diary to its new owner, with the one encrypted value that the file has
    const bob = target.owner.subject.id;
    expect(await diariesOf(target)).toEqual(diariesFor(bob));
    const asGuest = target.person(guest).client(journal);
    expect(await asGuest.diary.findMany({ scope: target.id })).toEqual([]);

    // leave no identifier of the source
    const { account, subject } = source.owner;
    const objects = await objectsOf(source);
    const identifiers = [source.id, account, subject.id, agent.id];
    expect((await mentionsOf(source, identifiers)).length).toBeGreaterThan(0);
    expect(await mentionsOf(target, identifiers)).toEqual([]);

    // find no object of the source, except in events
    const left = (await mentionsOf(target, objects)).map((mention) => {
        const name = mention.slice(0, mention.indexOf(": "));

        return `${name.split("/").at(-1)} ${/[a-z-]+(?=-[0-9a-f-]{36}$)/u.exec(mention)?.[0]}`;
    });
    expect([...new Set(left)].toSorted()).toEqual([
        "call relationship",
        "call secret-version",
        "destack__event__segment relationship",
        "destack__event__segment secret-version",
        "walk walk",
    ]);

    // move each event once, with the places of the walks
    const moved = await eventsOf(target);
    const missing = [...history].flatMap(([kind, events]) => {
        const known = new Set(moved.get(kind)?.map(({ id }) => id));

        return events.filter(({ id }) => !known.has(id)).map(({ id }) => `${kind} ${id}`);
    });
    expect(missing).toEqual([]);
    const walks = [...moved].find(([kind]) => kind.endsWith("/walk"))?.[1] ?? [];
    expect(walks.map(({ keys, data }) => [keys["person"], data])).toEqual([
        [bob, { place: "Lake" }],
        [bob, { place: "Hill" }],
        [bob, { place: "Shore" }],
    ]);
});

test("resume an interrupted import", async () => {
    // import the file into the home of another person
    const { fixture, source, guest, agent, file } = await openSource();
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    expect(await importFile(target, file)).toEqual(ENDED);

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
        expect(await importFile(stopped, file)).toEqual(ENDED);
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
    const { account, subject } = source.owner;
    expect(await diariesOf(stopped)).toEqual(diariesFor(stopped.owner.subject.id));
    expect(await mentionsOf(stopped, [source.id, account, subject.id, agent.id])).toEqual([]);
    expect(sizesOf(await eventsOf(stopped))).toEqual(sizesOf(await eventsOf(target)));
    const { rows } = await contentOf(stopped);
    expect(sizesOf(rows)).toEqual(sizesOf((await contentOf(target)).rows));
});

test("import a file twice", async () => {
    // import the file into the home of another person
    const { fixture, file } = await openSource();
    const opened = await openHome(fixture, "bob@example.org");
    const { fixture: target } = opened;
    expect(await importFile(target, file)).toEqual(ENDED);

    // name the file and the repository by the new identifier of the note
    const { note: imported } = target.as(target.owner.subject).client(journal);
    const [copied] = await imported.findMany({ scope: target.id, where: { title: "Shared" } });
    const { id: copiedId } = present(copied, "the note");
    expect(await opened.storage.list()).toEqual([copiedId]);
    const stored = await (await opened.bucket()).get(`notes/${copiedId}.txt`);
    expect(await stored?.text()).toBe("first");

    // add nothing in another import of the file but the history of its backup and copy
    const earlier = new Set(await objectsOf(target));
    expect(await importFile(target, file)).toEqual({
        ...ENDED,
        notes: undefined,
        installations: [],
    });
    const added = (await objectsOf(target)).filter((id) => !earlier.has(id));
    const { table: revisions } = revision;
    const entries = await target.database
        .select()
        .from(revisions)
        .where(inArray(revisions.id, Identifier.filter("revision", added)))
        .orderBy(revisions.parentType, revisions.kind);
    expect(entries.map(({ parentType, kind }) => [parentType, kind])).toEqual([
        ["backup", "create"],
        ["backup", "revert"],
        ["backup", "update"],
    ]);
});

test("import a file into its own space", async () => {
    // change the values of a diary after the export
    const { source, file } = await openSource();
    const { diary } = journal.objects;
    const before = await diariesOf(source);
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(diary.table)
            .set({ secret: "red", pin: "5678" })
            .where(eq(diary.table.title, "Mine"));
    });

    // take the value that the file has, and leave those that the file lacks
    await importFile(source, file);
    expect(await diariesOf(source)).toEqual(
        before.map(([title, secret, pin, ...owner]) => [
            title,
            secret,
            title === "Mine" ? "5678" : pin,
            ...owner,
        ]),
    );
});

test("leave a value that the app does not restore", async () => {
    // write a file while the app restores the pins
    const { source } = await openSource();
    const { diary } = journal.objects;
    const { sqlName } = diary.table[TABLE];
    const restorePin = async (restored: object) => {
        await source.database.run(
            sql`UPDATE "__destack_state" SET state = json_set(state, '$.sensitive', json(${JSON.stringify(restored)})) WHERE "table" = ${sqlName}`,
        );
    };
    await restorePin({ secret: "all", pin: "all" });
    const before = await diariesOf(source);
    const file = await exportSpace(source);

    // change the values, and import the file once the app restores the secrets alone
    await restorePin({ secret: "all" });
    await source.database.transaction(async (transaction) => {
        await transaction.update(diary.table).set({ secret: "red", pin: "5678" });
    });
    await importFile(source, file);
    expect(await diariesOf(source)).toEqual(
        before.map(([title, secret, _pin, ...owner]) => [title, secret, "5678", ...owner]),
    );

    // take the pins of the same file once the app restores them again
    await restorePin({ secret: "all", pin: "all" });
    await importFile(source, file);
    expect(await diariesOf(source)).toEqual(before);
});

test("import the favorites of two people", async () => {
    // share a note with a guest who comments on it, as its owner does
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    const guest = await fixture.universe.signIn("cleo@example.org");
    const { note } = journal.objects;
    const owner = source.as(source.owner.subject);
    const { id } = await owner.client(journal).note.create({
        scope: source.id,
        title: "Shared",
        body: [],
    });
    const parent = note.reference(source.id, id);
    await owner.client(objectPackage).relationship.create({
        object: parent,
        role: Role.COMMENTER,
        subject: guest.subject,
    });
    for (const [person, text] of [
        [owner, "By Ada"],
        [source.person(guest), "By Cleo"],
    ] as const) {
        const client = person.client(objectPackage);
        await client.favorite.create({ scope: source.id, object: parent });
        await client.receipt.create({ scope: source.id, object: parent });
        await client.review.create({ scope: source.id, object: parent, rating: 4, text });
        await client.reaction.create({ scope: source.id, parent, emoji: "👍" });
        await client.comment.create({ scope: source.id, parent, body: [{ text }] });
    }
    await source.simulation.idle();

    // import the rows of the owner, and the comments under the name of each author
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { ready } = await importFile(target, await exportSpace(source));
    const { favorite, receipt, review, reaction } = objectPackage.objects;
    const { database } = target;
    const bob = target.owner.subject.id;
    const owned = await Promise.all(
        [favorite, receipt, review].map(({ table }) =>
            database.select({ owner: table.ownerId }).from(table),
        ),
    );
    const reactions = await database
        .select({ author: reaction.table.authorId })
        .from(reaction.table);
    const { comment } = target.as(target.owner.subject).client(objectPackage);
    const comments = (await comment.findMany({ scope: target.id }))
        .map(({ body, author }) => ({ body, author: author.id }))
        .toSorted((one, other) =>
            JSON.stringify(one.body).localeCompare(JSON.stringify(other.body)),
        );
    const { table: revisions } = revision;
    const writers = await database
        .select({ caller: revisions.callerId })
        .from(revisions)
        .where(and(eq(revisions.parentType, "comment"), eq(revisions.kind, "create")))
        .orderBy(revisions.startedAt, revisions.id);
    expect({ ready, owned, reactions, comments, writers }).toEqual({
        ready: "true",
        owned: [[{ owner: bob }], [{ owner: bob }], [{ owner: bob }]],
        reactions: [{ author: bob }],
        comments: [
            { body: [{ text: "By Ada" }], author: bob },
            { body: [{ text: "By Cleo" }], author: guest.subject.id },
        ],
        writers: [{ caller: bob }, { caller: guest.subject.id }],
    });
});

test("import a text with an identifier", async () => {
    // write the identifier of a note into a text, and change the words after it
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    const { note } = source.as(source.owner.subject).client(journal);
    const { id: mentioned } = await note.create({ scope: source.id, title: "Tent", body: [] });
    const body = [{ text: `See ${mentioned} in May` }];
    const { id } = await note.create({ scope: source.id, title: "Plan", body });
    const longer = [{ text: `See ${mentioned} in June or July` }];
    await note.replace({ scope: source.id, id, field: "body", text: longer, run: "ada" });
    await source.simulation.sleep(3_600_000);
    await note.update({ scope: source.id, id, title: "Plans" });
    await source.simulation.idle();

    // import it into the home of another person
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    await importFile(target, await exportSpace(source));
    const { note: imported } = target.as(target.owner.subject).client(journal);
    const find = async (title: string) => {
        const [found] = await imported.findMany({ scope: target.id, where: { title } });

        return present(found, `the note '${title}'`);
    };
    const { id: tent } = await find("Tent");
    const plans = await find("Plans");
    expect(plans.body).toEqual([{ text: `See ${tent} in June or July` }]);

    // change the words after it again, then undo that
    const { id: at } = plans;
    const revisionsOf = async () => {
        const { table } = revision;
        const rows = await target.database
            .select()
            .from(table)
            .where(eq(table.parentId, at))
            .orderBy(table.startedAt, table.id);

        return rows.map(({ id: changed }) => changed);
    };
    const earlier = await revisionsOf();
    const later = [{ text: `See ${tent} in June` }];
    await imported.replace({ scope: target.id, id: at, field: "body", text: later, run: "bob" });
    expect((await find("Plans")).body).toEqual(later);
    const changed = (await revisionsOf()).find((each) => !earlier.includes(each));
    const undone = present(changed, "the revision");
    await imported.revert({ scope: target.id, id: at, of: undone });
    expect((await find("Plans")).body).toEqual(plans.body);

    // undo a title from before the import, and refuse a text
    const [, text = "", renamed = ""] = earlier;
    const reversions = [];
    for (const of of [text, renamed]) {
        reversions.push(await refusal(imported.revert({ scope: target.id, id: at, of })));
    }
    expect(reversions).toEqual([
        [
            "CONFLICT",
            "REQUEST_CONFLICT",
            `cannot revert revision '${text}': it left nothing to take back`,
        ],
        "done",
    ]);
    expect((await find("Plan")).body).toEqual(plans.body);
});

test("import an app as a new installation", async () => {
    // run a build of an app with values that a space decides
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await source.simulation.idle();
    const { table } = object.installation;
    const read = async ({ database }: TestSpace) =>
        await database.select().from(table).where(eq(table.packageId, journal.id));
    const { id } = present((await read(source))[0], "the app");
    const [built] = await source.database
        .select({ id: object.installationRevision.table.buildId })
        .from(object.installationRevision.table)
        .where(eq(object.installationRevision.table.installationId, id));
    const build = present(built, "the build").id;
    const digest = Digest.parse("0".repeat(64));
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(table)
            .set({
                source: { kind: "build", build },
                trust: "trusted",
                directories: [{ path: "/shared", access: "write" }],
                rollout: digest,
                approvedPlan: digest,
                bindings: InstallationBindings.parse({
                    [journal.id]: {
                        calendar: {
                            target: { type: "installation", spaceId: fixture.id, name: "home" },
                        },
                    },
                }),
            })
            .where(eq(table.id, id));
    });
    await source.database.transaction(async (transaction) => {
        const checkout = {
            kind: "checkout" as const,
            machine: Identifier.create("machine", source.environment),
            checkout: Identifier.create("checkout", source.environment),
            package: journal.id,
            declarations: digest,
        };
        const { table: builds } = object.build;
        await transaction.update(builds).set({ source: checkout }).where(eq(builds.id, build));
    });
    const file = await exportSpace(source);

    // import it with the values of the new space
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { ready } = await importFile(target, file);
    const { table: builds } = object.build;
    const recorded = await target.database.select({ id: builds.id }).from(builds);
    const known = new Set<string>(recorded.map((row) => row.id));
    const apps = (await read(target)).map((row) => ({
        source: row.source.kind,
        isRecorded: row.source.kind === "build" && known.has(row.source.build),
        isShared: row.source.kind === "build" && row.source.build === build,
        trust: row.trust,
        directories: row.directories,
        rollout: row.rollout,
        approvedPlan: row.approvedPlan,
        bindings: row.bindings,
        isDeployed: row.currentId !== null,
    }));
    expect({ ready, apps }).toEqual({
        ready: "true",
        apps: [
            {
                source: "build",
                isRecorded: true,
                isShared: false,
                trust: "untrusted",
                directories: [],
                rollout: null,
                approvedPlan: null,
                bindings: {},
                isDeployed: true,
            },
        ],
    });
});

test("approve an update after an import", async () => {
    // run a build whose next release reads the space
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    const { crypto } = fixture.environment;
    const first = await notesBuild([main, requesting({})], crypto, {}, []);
    const changed = noteType({ body: field.string().optional() }, { version: "2026.10.0" });
    const request = requesting({ space: { space: [space.permission("read")] } });
    const next = await notesBuild([changed, request], crypto, {}, [], {}, "2026.10.0");
    const own = source.as(source.owner.subject).client(installationPackage);
    const { id } = await own.installation.create({
        scope: source.id,
        packageId: ids.package,
        name: "notes",
        source: await source.recordBuild(first),
    });
    await source.simulation.idle();

    // record the next release's declarations in the file
    const { table: revisions } = object.installationRevision;
    const { blobs } = await source.space;
    const declarations = await blobs.writeJson(await next.declarations());
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(revisions)
            .set({ release: "2026.10.0", declarations })
            .where(eq(revisions.installationId, id));
    });
    const file = await exportSpace(source);

    // import it, then deploy the next release
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { ready } = await importFile(target, file);
    const { installation: installed } = target.as(target.owner.subject).client(installationPackage);
    const [before] = await installed.findMany({
        scope: target.id,
        where: { packageId: ids.package },
    });
    const imported = present(before, "the app");
    await installed.update({
        scope: target.id,
        id: imported.id,
        source: await target.recordBuild(next),
    });
    await target.simulation.idle();

    // wait for the approval while the first release runs
    const after = await installed.get({ scope: target.id, id: imported.id });
    expect({
        ready,
        isDeployed: imported.current !== null,
        isUnchanged: after.current?.id === imported.current?.id,
        cause: causeOf(object.installation, after),
    }).toEqual({
        ready: "true",
        isDeployed: true,
        isUnchanged: true,
        cause: { message: "waiting for approval of 1 step", reason: "AwaitingApproval" },
    });
});

test("compare the access of an app", async () => {
    // run a build that reads the space
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    const request = requesting({ space: { space: [space.permission("read")] } });
    const built = await notesBuild([main, request], fixture.environment.crypto, {}, []);
    const { installation } = source.as(source.owner.subject).client(installationPackage);
    await installation.create({
        scope: source.id,
        packageId: ids.package,
        name: "notes",
        source: await source.recordBuild(built),
    });
    await source.simulation.idle();

    // compare its file with another home, whose machine never ran it
    const file = await exportSpace(source);
    using _loadable = vi.spyOn(Space.prototype, "isLoadable").mockResolvedValue(false);
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { backup, id } = await sendFile(target, file);
    const { file: compared } = await backup.compare({ spaceId: target.id, id });
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const apps = compared?.installations.map(({ id: _, title, types, access, ...app }) => ({
        ...app,
        title: typeof title === "string" ? title : localization.render(title),
        types: types.map((each) => ({
            ...each,
            title: localization.render(each.title, { count: 2 }),
        })),
        access: access.map((each) => AccessPresentation.write(each, localization)),
    }));
    expect(apps).toEqual([
        {
            name: "notes",
            title: "Test",
            icon: "box",
            color: "gray",
            publisher: null,
            types: [{ packageId: ids.package, type: "note", title: "notes" }],
            code: "file",
            trust: "untrusted",
            access: ["\u2068Spaces\u2069: \u2068Can view\u2069"],
        },
    ]);
});

test("import a release without its registry", async () => {
    // write a home with a release as a file
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await source.simulation.idle();
    const { table } = object.installation;
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(table)
            .set({ source: { kind: "release", version: "2026.10.0" } })
            .where(eq(table.packageId, journal.id));
    });
    const file = await exportSpace(source);

    // read it while the registry does not answer, until the import ends
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { cache } = target.machine;
    const conditionOf = async (id: Identifier<"backup">) => {
        const { table: backups } = object.backup;
        const [row] = await target.database.select().from(backups).where(eq(backups.id, id));
        const { status, reason } = present(row?.conditions["ready"], "the condition");

        return [status, reason];
    };
    {
        using _ = vi
            .spyOn(cache, "release")
            .mockRejectedValue(BuildError.of("STORE_UNAVAILABLE", "store is unavailable: test"));
        const { id } = await sendFile(target, file);
        const waiting = await conditionOf(id);
        await target.simulation.sleep(10 * 60_000);
        expect([waiting, await conditionOf(id)]).toEqual([
            ["unknown", "REGISTRY_UNAVAILABLE"],
            ["false", "REGISTRY_UNAVAILABLE"],
        ]);
    }
    target.takeRefusals();

    // install the build of a release that no registry has
    using _ = vi.spyOn(cache, "release").mockResolvedValue(undefined);
    const { ready } = await importFile(target, file);
    const apps = await target.database.select().from(table).where(eq(table.packageId, journal.id));
    expect({
        ready,
        apps: apps.map((row) => [row.source.kind, row.trust, row.currentId !== null]),
    }).toEqual({ ready: "true", apps: [["build", "untrusted", true]] });
});

test("import a suspended app", async () => {
    // suspend an app with objects
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    await source.simulation.idle();
    const titles = await titlesOf(source);
    const { table } = object.installation;
    await source.database.transaction(async (transaction) => {
        await transaction
            .update(table)
            .set({ status: "suspended" })
            .where(eq(table.packageId, journal.id));
    });
    await source.simulation.idle();
    const file = await exportSpace(source);

    // import it as it was, with its objects
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { ready, omitted } = await importFile(target, file);
    const apps = await target.database.select().from(table).where(eq(table.packageId, journal.id));

    // resume it, and read its objects
    const { id } = present(apps[0], "the app");
    const { installation } = target.as(target.owner.subject).client(installationPackage);
    await installation.update({ scope: target.id, id, status: "enabled" });
    await target.simulation.idle();
    expect({
        ready,
        omitted,
        titles: await titlesOf(target),
        apps: apps.map(({ status, deletedAt }) => [status, deletedAt]),
    }).toEqual({
        ready: "true",
        omitted: [["secret", "token", 1]],
        titles,
        apps: [["suspended", null]],
    });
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
    const deployed = await reader
        .read(installationRevision.table)
        .findFirst({ where: { id: present(app?.current, "the revision").id } });
    const built = await reader
        .read(build.table)
        .findFirst({ where: { id: present(deployed, "the revision").build.id } });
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

test("leave out an app with other tables", async () => {
    // write a home with two apps as a file
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    const { crypto } = fixture.environment;
    const first = noteType({ body: field.string().optional() }, { version: "2026.12.3" });
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    await source.install(
        await notesBuild([first, requesting({})], crypto, {}, [], {}, "2026.12.3"),
    );
    await source.simulation.idle();
    const file = await exportSpace(source);

    // publish a release that has another type of a field
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const changed = noteType({ body: field.number() }, { version: "2026.12.4" });
    await target.publish(await notesBuild([changed], crypto, {}, [], {}, "2026.12.4"));
    const { cache } = target.machine;
    const release = cache.release.bind(cache);
    using _ = vi
        .spyOn(cache, "release")
        .mockImplementation(async (packageId, wanted) =>
            packageId === ids.package
                ? await release(packageId, { kind: "release", version: "2026.12.4" })
                : await release(packageId, wanted),
        );

    // find it before the import, which brings the rest
    const { backup, id } = await sendFile(target, file);
    const { file: compared } = await backup.compare({ spaceId: target.id, id });
    const { ready, omitted } = await importFile(target, file);
    const { table: installed } = object.installation;
    const apps = await target.database.select().from(installed);
    target.takeRefusals();
    const lost = ["release", "notes", 0];
    expect({
        compared: compared?.omitted.map((each) => [each.kind, each.title, each.count]),
        installations: compared?.installations.map(({ name }) => name),
        ready,
        omitted,
        apps: apps.filter(({ source: { kind } }) => kind !== "distribution").length,
        titles: (await titlesOf(target)).length,
    }).toEqual({
        compared: [lost],
        installations: ["journal"],
        ready: "true",
        omitted: [["secret", "token", 1], lost],
        apps: 0,
        titles: 2,
    });
});

test("compare the applied tables of an app", async () => {
    // install a release, then one without a field of it
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    const { crypto } = fixture.environment;
    const body = field.string().optional();
    const first = noteType({ body, mood: field.string().optional() }, { version: "2026.12.3" });
    const next = noteType({ body }, { version: "2026.12.4" });
    const { table } = object.databaseState;
    const states = async () => await source.database.select().from(table);
    const others = new Set((await states()).map(({ id }) => id));
    await source.install(await notesBuild([first], crypto, {}, [], {}, "2026.12.3"));
    const earlier = present(
        (await states()).find(({ id }) => !others.has(id)),
        "the tables of the first release",
    );
    await source.update(await notesBuild([next], crypto, {}, [], {}, "2026.12.4"));
    await source.simulation.idle();

    // read the first tables as an update leaves them, then as another installation has them
    const compared: unknown[] = [];
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    for (const phase of ["draining", "active"] as const) {
        await source.database.transaction(async (transaction) => {
            await transaction.delete(table).where(eq(table.id, earlier.id));
            await transaction.insert(table).values({ ...earlier, phase, status: "applied" });
        });
        const { backup, id } = await sendFile(target, await exportSpace(source));
        const { file } = await backup.compare({ spaceId: target.id, id });
        compared.push([
            file?.installations.map(({ name }) => name),
            file?.omitted.map(({ kind, title }) => [kind, title]),
        ]);
    }
    expect(compared).toEqual([
        [["notes"], []],
        [[], [["release", "notes"]]],
    ]);
});

test("delete a damaged file after a month", async () => {
    // send half of a file to a home
    const { fixture } = await openSpace();
    const file = await exportSpace(fixture);
    const { backup, id } = await sendFile(fixture, file.slice(0, file.size / 2));
    const now = fixture.environment.clock.now();
    const failed = await backup.get({ scope: fixture.id, id });
    fixture.takeRefusals();
    expect({
        reason: failed.conditions[object.READY_CONDITION]?.reason,
        days: Math.round((present(failed.expiresAt, "the end") - now) / 86_400_000),
    }).toEqual({ reason: "FILE_INVALID", days: 30 });
});

test("import with an earlier sign-in", async () => {
    // send a file to a new home once the sign-in is older than a restore accepts
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    await source.simulation.idle();
    const file = await exportSpace(source);
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    await target.simulation.sleep(sudo.maxAge);
    const { backup, id } = await sendFile(target, file, target.owner);

    // compare it, and restore it without a new sign-in
    const { changes } = await backup.compare({ spaceId: target.id, id });
    const notes = changes.find(({ type }) => type === "note");
    const refused = await refusal(backup.restore({ spaceId: target.id, id }));
    const before = await target.database.select().from(object.backup.table);

    // restore it after a new sign-in
    const owner = target.person(await target.universe.elevate(target.owner));
    await owner.client(installationPackage).backup.restore({ spaceId: target.id, id });
    await finishRestore(target, id);
    const after = await target.database.select().from(object.backup.table);
    const reasons = (rows: typeof after) => rows.map(({ reason }) => reason).toSorted();
    expect({
        notes: notes?.objects.map(({ kind, title }) => [kind, title]),
        refused,
        before: [reasons(before), before.map(({ restore }) => restore)],
        after: [reasons(after), after.map(({ restore }) => restore)],
        titles: (await titlesOf(target)).length,
    }).toEqual({
        notes: [
            ["added", "Trips"],
            ["added", "Trip plan"],
            ["added", "Overview"],
        ],
        refused: [
            "UNAUTHORIZED",
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: authentication assurance is too low",
        ],
        before: [["import"], [null]],
        after: [
            ["import", "restore"],
            [null, null],
        ],
        titles: 2,
    });
});

test("answer an import after a restart", async () => {
    // send a file to a new home
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    await fill(source);
    await source.simulation.idle();
    const file = await exportSpace(source);
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { id } = await sendFile(target, file);

    // stop its machine, and answer once it serves again
    await target.restart({});
    const owner = target.person(await target.universe.elevate(target.owner));
    const { backup } = owner.client(installationPackage);
    const before = await backup.get({ scope: target.id, id });
    await backup.restore({ spaceId: target.id, id });
    await finishRestore(target, id);
    const after = await backup.get({ scope: target.id, id });
    expect({
        before: [before.reason, object.Backup.phase(before), before.expiresAt],
        phase: object.Backup.phase(after),
        isExpiring: after.expiresAt !== null,
        titles: (await titlesOf(target)).length,
    }).toEqual({
        before: ["import", "copied", null],
        phase: "copied",
        isExpiring: true,
        titles: 2,
    });
});

/** Export the home of a person with a guest, files, a repository and events. */
async function openSource() {
    // fill a home, and share a note with a guest who has a diary there
    const { fixture } = await openSpace();
    const { fixture: source, bucket, storage } = await openHome(fixture, "ada@example.org");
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
        const written = await diaries.create({
            spaceId: source.id,
            title,
            secret: "blue",
            pin: "1234",
        });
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

    // store a file and a repository under the identifier of a note
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "one\n");
    await worktree.push(await storage.create(shared.id), "main");
    await (await bucket()).put(`notes/${shared.id}.txt`, "first");

    // record walks of the owner
    for (const place of ["Lake", "Hill", "Shore"]) {
        const id = Identifier.create("walk", source.environment);
        const time = source.environment.clock.now() * 1000;
        const person = source.owner.subject.id;
        await walk.record({ spaceId: source.id, id, time, person, data: { place } });
    }
    await source.simulation.idle();
    const file = await exportSpace(source);

    return { fixture, source, guest, agent, file };
}

/** Read who owns each diary and its encrypted values, in order. */
async function diariesOf({ database }: TestSpace): Promise<unknown[][]> {
    const { table } = journal.objects.diary;
    const rows = await database.select().from(table).orderBy(table.createdAt);

    return rows.map((row) => [row.title, row.secret, row.pin, row.ownerType, row.ownerId]);
}

/** Write the diaries that a person owns after an import. */
function diariesFor(id: string): unknown[][] {
    return ["Mine", "Of an agent", "Of a contact"].map((title) => [
        title,
        "blue",
        null,
        "user",
        id,
    ]);
}

/** Count the entries of each list. */
function sizesOf(lists: ReadonlyMap<string, readonly unknown[]>): Record<string, number> {
    return Object.fromEntries([...lists].map(([name, listed]) => [name, listed.length]));
}
