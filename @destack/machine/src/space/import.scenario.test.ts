import { principal, Role } from "@destack/access";
import { sudo } from "@destack/account/authentication";
import { and, eq, inArray, TABLE } from "@destack/db";
import { BuildError } from "@destack/build/error";
import { BlobStore, DatabaseHandle } from "@destack/db/database";
import type { Event } from "@destack/event";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { revision } from "@destack/object";
import objectPackage from "@destack/object/package";
import { canonicalize, Identifier, nth, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test, vi } from "@destack/test";
import { contentOf, openHome, openSpace } from "../../tests/fixture/content.ts";
import { fill, journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { Worktree } from "@destack/git/test";
import type { TestSpace } from "../test/index.ts";
import {
    exportSpace,
    finishRestore,
    importFile,
    sendFile,
    titlesOf,
} from "../../tests/fixture/import.ts";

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
        ["share", "Shared", 1],
    ],
};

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

    // give the diary to its new owner, with its encrypted value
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

test("import a trashed note with its comment", async () => {
    // comment on a note, then trash it
    const { fixture } = await openSpace();
    const { fixture: source } = await openHome(fixture, "ada@example.org");
    await source.install(JOURNAL_PACKAGE.build);
    const owner = source.as(source.owner.subject);
    const { note: notes } = owner.client(journal);
    const { id } = await notes.create({ scope: source.id, title: "Old", body: [] });
    const { note } = journal.objects;
    const parent = note.reference(source.id, id);
    await owner
        .client(objectPackage)
        .comment.create({ scope: source.id, parent, body: [{ text: "First" }] });
    await notes.delete({ scope: source.id, id });
    await source.simulation.idle();

    // import both, with the note in the trash
    const { fixture: target } = await openHome(fixture, "bob@example.org");
    const { ready } = await importFile(target, await exportSpace(source));
    const { database } = target;
    const { comment } = objectPackage.objects;
    const imported = await database.select().from(note.table).where(eq(note.table.title, "Old"));
    const comments = await database
        .select({ parentId: comment.table.parentId })
        .from(comment.table);
    expect({
        ready,
        trashed: imported.map(({ deletedAt }) => deletedAt !== null),
        comments,
    }).toEqual({
        ready: "true",
        trashed: [true],
        comments: [{ parentId: nth(imported, 0).id }],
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

/** Read who owns each diary and its encrypted value, in order. */
async function diariesOf({ database }: TestSpace): Promise<unknown[][]> {
    const { table } = journal.objects.diary;
    const rows = await database.select().from(table).orderBy(table.createdAt);

    return rows.map((row) => [row.title, row.secret, row.ownerType, row.ownerId]);
}

/** Write the diaries that a person owns after an import. */
function diariesFor(id: string): string[][] {
    return ["Mine", "Of an agent", "Of a contact"].map((title) => [title, "blue", "user", id]);
}

/** Count the entries of each list. */
function sizesOf(lists: ReadonlyMap<string, readonly unknown[]>): Record<string, number> {
    return Object.fromEntries([...lists].map(([name, listed]) => [name, listed.length]));
}
