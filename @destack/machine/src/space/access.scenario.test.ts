import { anyone, Role } from "@destack/access";
import { eq } from "@destack/db";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { ObjectCollection, ObjectFileClient } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { LINK_SECRET_HEADER } from "@destack/object/server";
import { type Identifier, nth, present, schema } from "@destack/schema";
import { expect, refusal, test, vi } from "@destack/test";
import { openSpace } from "../../tests/fixture/content.ts";
import { journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import type { TestSpace } from "../test/index.ts";
import { SpaceExport } from "./export.ts";
import { SpaceRestore } from "./restore.ts";

/** Open a space with the journal, and call it as its owner. */
async function openJournal() {
    // install the journal
    const { fixture } = await openSpace();
    await fixture.install(JOURNAL_PACKAGE.build);
    const owner = fixture.as(fixture.owner.subject);

    return {
        fixture,
        objects: owner.client(objectPackage),
        journals: owner.client(journal),
        /** Back the space up. */
        backUp: async () => {
            const { backup } = owner.stepUp().client(installationPackage);
            const { id } = await backup.create({ spaceId: fixture.id, title: "Before the trip" });
            await fixture.simulation.idle();

            return id;
        },
    };
}

/** Restore a backup, and read the copy that undoes it. */
async function restore(
    fixture: TestSpace,
    id: Identifier<"backup">,
    selection?: object.SpaceSelection,
): Promise<Identifier<"backup">> {
    // restore it
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const { backup } = owner.client(installationPackage);
    const chosen = selection === undefined ? {} : { selection };
    await backup.restore({ spaceId: fixture.id, id, ...chosen });
    await fixture.simulation.idle();

    // find the newest copy before it
    const { table } = object.backup;
    const rows = await fixture.database.select().from(table).orderBy(table.createdAt);
    const row = present(
        rows.find((each) => each.id === id),
        "the backup",
    );
    expect([row.restore, row.conditions["ready"]?.status]).toEqual([null, "true"]);

    return present(
        rows.findLast(({ undoesId }) => undoesId === id),
        "the copy",
    ).id;
}

/** Call the journal of a space without an account, maybe with a link. */
function visit(fixture: TestSpace, secret?: string) {
    // send the link's secret alone
    const { url } = fixture.as(fixture.owner.subject).endpoint(journal);
    const fetch = async (request: Request) => {
        const headers = new Headers(request.headers);
        if (secret !== undefined) {
            headers.set(LINK_SECRET_HEADER, secret);
        }
        const sent = new Request(request, { headers });

        return await fixture.simulation.wait(fixture.server(journal).fetch(sent));
    };

    return ObjectCollection.http(journal, { url, fetch }, fixture.environment);
}

/** Share a note by a link, and read its secret. */
async function shareLink(fixture: TestSpace, note: string) {
    const { relationship } = fixture.as(fixture.owner.subject).client(objectPackage);
    const { id } = await relationship.create({
        object: journal.objects.note.reference(fixture.id, note),
        role: Role.VIEWER,
        subject: anyone.reference("*", "*"),
        isLink: true,
    });
    const { secret } = await relationship.link({ scope: fixture.id, id });

    return { id, secret };
}

test("answer visitors after a restore", async () => {
    // publish a note, and change it after a backup
    const { fixture, objects, journals, backUp } = await openJournal();
    const scope = fixture.id;
    const { id } = await journals.note.create({ scope, title: "Plans", body: [] });
    await objects.relationship.create({
        object: journal.objects.note.reference(scope, id),
        role: Role.VIEWER,
        subject: anyone.reference("*", "*"),
    });
    const backup = await backUp();
    await journals.note.update({ scope, id, title: "Trips" });
    const guest = fixture.person(await fixture.universe.signIn("cleo@example.org"));
    const callers = { visitor: visit(fixture), guest: guest.client(journal), owner: journals };
    const titleOf = async (caller: keyof typeof callers) =>
        await callers[caller].note.get({ scope, id }).then(
            ({ title }) => title,
            async (error: unknown) => (await refusal(Promise.reject(error)))[1],
        );
    expect(await titleOf("visitor")).toBe("Trips");

    // call the space before it opens, and while the restore records its changes
    const answers: string[] = [];
    const calls: Promise<void>[] = [];
    const call = (step: string) => {
        for (const caller of ["visitor", "guest", "owner"] as const) {
            const answer = fixture.simulation.wait(titleOf(caller));
            calls.push(answer.then((title) => void answers.push(`${step}: ${caller} ${title}`)));
        }
    };
    // oxlint-disable-next-line typescript/unbound-method -- the spies call them on each restore
    const { write, record } = SpaceRestore.prototype;
    {
        using _write = vi.spyOn(SpaceRestore.prototype, "write").mockImplementation(async function (
            this: SpaceRestore,
            ...given
        ) {
            call("write");
            await write.apply(this, given);
        });
        using _record = vi
            .spyOn(SpaceRestore.prototype, "record")
            .mockImplementation(async function (this: SpaceRestore, ...given) {
                call("record");
                const outcome = await record.apply(this, given);
                answers.push("recorded");

                return outcome;
            });
        await restore(fixture, backup);
        await Promise.all(calls);
    }

    // answer the owner at once, and the others with the restored note alone
    const end = answers.indexOf("recorded");
    expect([answers.slice(0, end), answers.slice(end + 1).toSorted()]).toEqual([
        ["write: owner Plans", "record: owner Plans"],
        [
            "record: guest Plans",
            "record: visitor Plans",
            "write: guest Plans",
            "write: visitor Plans",
        ],
    ]);
    expect(await titleOf("visitor")).toBe("Plans");
});

test("keep a withdrawn link closed", async () => {
    // share two notes by links, and back them up
    const { fixture, objects, journals, backUp } = await openJournal();
    const scope = fixture.id;
    const notes = await Promise.all(
        ["First", "Second"].map((title) => journals.note.create({ scope, title, body: [] })),
    );
    const [first, second] = [nth(notes, 0), nth(notes, 1)];
    const links = [await shareLink(fixture, first.id), await shareLink(fixture, second.id)];
    const readBy = async () =>
        await Promise.all(
            notes.map(async ({ id }, index) => {
                const { note } = visit(fixture, nth(links, index).secret);

                return await note.get({ scope, id }).then(
                    ({ title }) => title,
                    async (error: unknown) => (await refusal(Promise.reject(error)))[0],
                );
            }),
        );
    const backup = await backUp();
    const results: unknown[] = [["shared", await readBy()]];

    // withdraw the first link, and restore
    await objects.relationship.delete({ scope, id: nth(links, 0).id });
    results.push(["withdrawn", await readBy()]);
    const copy = await restore(fixture, backup);
    results.push(["restored", await readBy()]);

    // withdraw the second one too, lose its note, and undo the restore
    await objects.relationship.delete({ scope, id: nth(links, 1).id });
    await fixture.database.transaction(async (transaction) => {
        const { table } = journal.objects.note;
        await transaction.delete(table).where(eq(table.id, second.id));
    });
    await restore(fixture, copy);
    results.push(["undone", await readBy()]);
    expect((await journals.note.get({ scope, id: second.id })).title).toBe("Second");
    expect(results).toEqual([
        ["shared", ["First", "Second"]],
        ["withdrawn", ["NOT_FOUND", "Second"]],
        ["restored", ["NOT_FOUND", "Second"]],
        ["undone", ["NOT_FOUND", "NOT_FOUND"]],
    ]);
});

test("leave links out of an imported file", async () => {
    // share a note by a link, and write the space as a file
    const { fixture, objects, journals, backUp } = await openJournal();
    const { id: spaceId } = fixture;
    const { id } = await journals.note.create({ scope: spaceId, title: "Plans", body: [] });
    const link = await shareLink(fixture, id);
    const { table } = object.backup;
    const exported = await backUp();
    const [row] = await fixture.database.select().from(table).where(eq(table.id, exported));
    const { space } = fixture;
    const file = await new Response(
        new SpaceExport(await space).write(present(row, "the backup")),
    ).blob();

    // withdraw the link, and lose the note
    await objects.relationship.delete({ scope: spaceId, id: link.id });
    await fixture.database.transaction(async (transaction) => {
        const { note } = journal.objects;
        await transaction.delete(note.table).where(eq(note.table.id, id));
    });

    // import the file
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const { url, fetch } = owner.endpoint(installationPackage);
    const files = new ObjectFileClient({
        url: schema.string().parse(url),
        fetch,
        environment: fixture.environment,
    });
    const source = {
        size: file.size,
        slice: (start: number, end: number) => file.slice(start, end),
    };
    const named = { name: "ada.destack", type: "application/octet-stream" };
    const uploaded = await files.upload(source, named).done;
    const { backup } = owner.client(installationPackage);
    const { id: imported } = await backup.import({ spaceId, file: uploaded });
    await fixture.simulation.idle();
    await restore(fixture, imported);

    // bring the note back without its link
    const visitor = visit(fixture, link.secret).note.get({ scope: spaceId, id });
    expect([
        (await journals.note.get({ scope: spaceId, id })).title,
        await refusal(visitor),
    ]).toEqual(["Plans", ["NOT_FOUND", "OBJECT_NOT_FOUND", `note '${id}' not found`]]);
});

test("return a diary to its former owner", async () => {
    // give a diary to another person after a backup
    const { fixture, journals, backUp } = await openJournal();
    const { id: spaceId } = fixture;
    const former = await fixture.universe.signIn("cleo@example.org");
    const { table } = journal.objects.diary;
    const { id } = await journals.diary.create({ spaceId, title: "Shared", secret: "one" });
    const give = async (ownerId: string) => {
        await fixture.database.transaction(async (transaction) => {
            await transaction.update(table).set({ ownerId }).where(eq(table.id, id));
        });
    };
    await give(former.subject.id);
    const backup = await backUp();
    await give(fixture.owner.subject.id);
    const readers = async () =>
        await Promise.all(
            [fixture.person(former).client(journal), journals].map(async ({ diary }) =>
                (await diary.findMany({ scope: spaceId })).map(({ title }) => title),
            ),
        );
    const results: unknown[] = [["changed", await readers()]];

    // list the former owner before the restore, and undo it afterwards
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { people } = await owner.backup.compare({ spaceId, id: backup });
    expect(people).toEqual([{ id: former.subject.id, count: 1, type: "user" }]);
    const copy = await restore(fixture, backup);
    results.push(["restored", await readers()]);
    await restore(fixture, copy);
    results.push(["undone", await readers()]);
    expect(results).toEqual([
        ["changed", [[], ["Shared"]]],
        ["restored", [["Shared"], []]],
        ["undone", [[], ["Shared"]]],
    ]);
});

test("restore missing owners of chosen objects", async () => {
    // back up a note with a comment and a diary with an entry
    const { fixture, objects, journals, backUp } = await openJournal();
    const { id: scope } = fixture;
    const note = await journals.note.create({ scope, title: "Plans", body: [] });
    const parent = journal.objects.note.reference(scope, note.id);
    await objects.comment.create({ scope, parent, body: [] });
    const diary = await journals.diary.create({ spaceId: scope, title: "Own", secret: "one" });
    await journals.entry.create({ spaceId: scope, title: "Monday", diary: { id: diary.id } });
    const backup = await backUp();

    // lose them all
    const { comment } = objectPackage.objects;
    const tables = [comment, journal.objects.entry, journal.objects.diary, journal.objects.note];
    await fixture.database.transaction(async (transaction) => {
        for (const { table } of tables) {
            await transaction.delete(table);
        }
    });

    // restore the comment, then the entry
    const results: unknown[] = [];
    for (const type of [comment, journal.objects.entry]) {
        await restore(fixture, backup, [type.typeReference]);
        const counts = await Promise.all(
            tables.map(
                async ({ name, table }) =>
                    [name, (await fixture.database.select().from(table)).length] as const,
            ),
        );
        results.push([type.name, Object.fromEntries(counts)]);
    }

    // bring the owner of each back with it
    expect(results).toEqual([
        ["comment", { comment: 1, entry: 0, diary: 0, note: 1 }],
        ["entry", { comment: 1, entry: 1, diary: 1, note: 1 }],
    ]);
});
