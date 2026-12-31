import { eq } from "@destack/db";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { ObjectFileClient } from "@destack/object/client";
import { Identifier, present, schema } from "@destack/schema";
import { refusal } from "@destack/test";
import { journal } from "./journal.ts";
import type { TestPerson } from "@destack/account/test";
import type { TestSpace } from "../../src/test/index.ts";
import { SpaceExport } from "../../src/space/export.ts";

/** Write a space as a file, as its owner. */
export async function exportSpace(fixture: TestSpace): Promise<Blob> {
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

/** Send a file to a home as its owner, for a backup to read. */
export async function sendFile(target: TestSpace, file: Blob, person?: TestPerson) {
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
export async function importFile(target: TestSpace, file: Blob) {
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
export async function finishRestore(target: TestSpace, id: Identifier<"backup">): Promise<void> {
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
export async function titlesOf(fixture: TestSpace): Promise<string[]> {
    const { note } = fixture.as(fixture.owner.subject).client(journal);
    const notes = await note.findMany({ scope: fixture.id });

    return notes.map(({ title }) => title).toSorted();
}
