import { Role } from "@destack/access";
import { asc, eq } from "@destack/db";
import { backup } from "@destack/installation/object";
import installationPackage, { EXPORT_PATH } from "@destack/installation/package";
import type { TestSpace } from "@destack/machine/test";
import type { TestPerson } from "@destack/account/test";
import { message } from "@destack/message/object";
import { relationship, revision } from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import { present, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { document, meeting } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";
import { notice, notification, reminder } from "./index.ts";

/** The milliseconds of a minute. */
const MINUTE = 60_000;

/** The minutes of a day. */
const DAY = 1440;

/** Read the backups of a space as a person who confirmed their sign-in. */
async function backupsOf(space: TestSpace, person: TestPerson) {
    return space.person(await space.universe.elevate(person)).client(installationPackage).backup;
}

/** Restore a backup and wait until it ended. */
async function restore(space: TestSpace, person: TestPerson, id: string): Promise<void> {
    // request it
    const backupId = schema.identifier("backup").parse(id);
    const backups = await backupsOf(space, person);
    await backups.restore({ spaceId: space.id, id: backupId });
    await space.simulation.idle();

    // call the space until it ends
    const read = async () =>
        (await space.database.select().from(backup.table).where(eq(backup.table.id, backupId)))[0];
    for (let attempts = 0; (await read())?.restore !== null && attempts < 10; attempts += 1) {
        await refusal(backups.get({ scope: space.id, id: backupId }));
        await space.simulation.sleep(60_000);
    }
    expect(await read()).toMatchObject({
        restore: null,
        conditions: { ready: { status: "true" } },
    });
}

/** Read the notices, notifications and messages of a home. */
async function inboxOf({ database }: TestSpace) {
    return {
        notices: await database.select().from(notice.table).orderBy(asc(notice.table.id)),
        notifications: await database
            .select()
            .from(notification.table)
            .orderBy(asc(notification.table.id)),
        messages: await database.select().from(message.table).orderBy(asc(message.table.id)),
    };
}

/** Share a new document with a person. */
async function share(fixture: TestNotification, title: string): Promise<void> {
    const { scope } = fixture;
    const created = document.call("create", { ...scope, title, body: [] });
    const { id } = await fixture.call("alice", created);
    const object = document.reference(scope.spaceId, id);
    const subject = fixture.subject("bob");
    await fixture.call(
        "alice",
        relationship.call("create", { object, role: Role.VIEWER, subject }),
    );
    await fixture.simulation.idle();
}

test("retain notifications in a restored home", async () => {
    // back up bob's home between two shares
    await using fixture = await TestNotification.open();
    const { space: home } = await fixture.home("bob");
    await share(fixture, "Launch plan");
    const backups = await backupsOf(home, fixture.people.bob);
    const { id } = await backups.create({ spaceId: home.id, title: "Before the trip" });
    await fixture.simulation.idle();
    await share(fixture, "Packing list");
    const inbox = await inboxOf(home);
    expect([inbox.notices.length, inbox.notifications.length]).toEqual([2, 2]);

    // compare without them, then restore
    const { changes } = await backups.compare({ spaceId: home.id, id });
    const types = new Set<string>([notice, notification].map(({ name }) => name));
    expect(changes.filter(({ type }) => types.has(type))).toEqual([]);
    await restore(home, fixture.people.bob, id);

    // leave them as they were
    expect(await inboxOf(home)).toEqual(inbox);
});

test("import a file without notices", async () => {
    // write a space with a notice as a file
    await using fixture = await TestNotification.open();
    const { space } = fixture;
    await share(fixture, "Launch plan");
    expect((await fixture.notices()).length).toBe(1);
    const backups = await backupsOf(space, space.owner);
    const { id } = await backups.create({ spaceId: space.id, title: "Before the trip" });
    await fixture.simulation.idle();
    const owner = space.person(await space.universe.elevate(space.owner));
    const { url: origin, fetch: download } = owner.endpoint(installationPackage);
    const address = `${schema.string().parse(origin)}${EXPORT_PATH}/${id}`;
    const exported = await download(new Request(address));
    const file = await exported.blob();

    // upload it to carol's home
    const { carol } = fixture.people;
    const { space: home } = await fixture.home("carol");
    const caller = home.person(await home.universe.elevate(carol));
    const { url, fetch } = caller.endpoint(installationPackage);
    const files = new ObjectFileClient({
        url: schema.string().parse(url),
        fetch,
        environment: fixture.environment,
    });
    const source = {
        size: file.size,
        slice: (start: number, end: number) => file.slice(start, end),
    };
    const named = { name: "space.destack", type: "application/octet-stream" };
    const uploaded = await files.upload(source, named).done;

    // import it
    const imports = await backupsOf(home, carol);
    const imported = await imports.import({ spaceId: home.id, file: uploaded });
    await fixture.simulation.idle();
    await restore(home, carol, imported.id);

    expect(await inboxOf(home)).toEqual({ notices: [], notifications: [], messages: [] });
});

test("restore history without notices", async () => {
    // back up a space with a shared document
    await using fixture = await TestNotification.open();
    const { space } = fixture;
    await share(fixture, "Launch plan");
    expect((await fixture.notices()).length).toBe(1);
    const backups = await backupsOf(space, space.owner);
    const { id } = await backups.create({ spaceId: space.id, title: "Before the trip" });
    await fixture.simulation.idle();

    // lose the document with its history
    await space.database.transaction(async (transaction) => {
        await transaction.delete(revision.table);
        await transaction.delete(document.table);
    });
    await fixture.simulation.idle();
    expect(await fixture.notices()).toEqual([]);

    // restore them, then change a new document
    await restore(space, space.owner, id);
    const rows = await space.database.select().from(document.table);
    const restored = (await fixture.notices()).length;
    await share(fixture, "Packing list");
    const shared = (await fixture.notices()).length;
    expect([rows.length, restored, shared]).toEqual([1, 0, 1]);
});

test("remind once of a start before a restore", async () => {
    // plan a daily standup in an hour, reminding alice ten minutes before
    await using fixture = await TestNotification.open();
    const { scope, space } = fixture;
    const now = fixture.clock.now();
    const when = {
        kind: "timed" as const,
        startsAt: now + 60 * MINUTE,
        endsAt: now + 90 * MINUTE,
        zone: "Europe/Zurich",
    };
    const rules = [{ frequency: "daily" as const }];
    const repeat = { rules, firstDay: 1 as const, added: [], skipped: [] };
    const planned = meeting.call("create", { ...scope, title: "Standup", when, repeat });
    const { id: meetingId } = await fixture.call("alice", planned);
    const parent = meeting.reference(scope.spaceId, meetingId);
    await fixture.call("alice", reminder.call("create", { ...scope, parent, before: 10 * MINUTE }));

    // back up, remind, then restore
    const backups = await backupsOf(space, space.owner);
    const { id } = await backups.create({ spaceId: space.id, title: "Before the trip" });
    await fixture.simulation.idle();
    const reminded: number[][] = [];
    const read = async () => {
        await fixture.simulation.idle();
        const notices = await fixture.notices();
        reminded.push(notices.map(({ occurredAt }) => (occurredAt - now) / MINUTE));
    };
    await fixture.reach(now + 51 * MINUTE);
    await read();
    await restore(space, space.owner, id);
    await read();

    // delete the copy from before the restore
    const { table } = backup;
    const [copy] = await space.database.select().from(table).where(eq(table.undoesId, id));
    const copyId = present(copy, "the copy").id;
    await (await backupsOf(space, space.owner)).delete({ spaceId: space.id, id: copyId });
    await read();

    // remind of the next day
    await fixture.reach(now + (DAY + 51) * MINUTE);
    await read();
    const [first] = present(reminded[0], "the first notices");
    const second = present(reminded[3]?.[1], "the second notice");
    expect(reminded).toEqual([[first], [first], [first], [first, second]]);
});
