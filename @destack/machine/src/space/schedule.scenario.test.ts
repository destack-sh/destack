import { Account } from "@destack/account/object";
import { eq, DatabaseState, sql, TABLE } from "@destack/db";
import { DatabaseHandle } from "@destack/db/database";
import { revision } from "@destack/object";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { backupSchedule } from "@destack/installation/setting";
import settingPackage from "@destack/setting/package";
import { Worktree } from "@destack/git/test";
import { InstallationError } from "@destack/installation/error";
import { canonicalize, Duration, present, Retention, schema } from "@destack/schema";
import { expect, refusal, test, vi } from "@destack/test";
import { openHome, openSpace } from "../../tests/fixture/content.ts";
import { fill, journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { CONNECTION, FORGE, FORGE_HOME_OPTIONS, VAULT } from "../test/home.ts";
import { installNotes } from "../test/deployment.ts";
import { ids, TestSpace } from "../test/index.ts";
import { TestPackage } from "../test/package.ts";
import { SpaceSnapshot } from "./snapshot.ts";

/** An hour in milliseconds. */
const HOUR = 3_600_000;

/** A minute in milliseconds. */
const MINUTE = 60_000;

/** A day in milliseconds. */
const DAY = 24 * HOUR;

/** A backup that the schedule made in an hour, which stays some days. */
const made = (hour: number, days: number) => ({
    hour,
    reason: "schedule",
    progress: "current",
    days,
});

test("back a space up after changes", async () => {
    // open a space with a journal
    const fixture = await TestSpace.open({
        ...FORGE_HOME_OPTIONS,
        id: Account.home(ids.account),
        ...TestPackage.options([VAULT, CONNECTION, FORGE, JOURNAL_PACKAGE]),
    });
    const { simulation } = fixture;
    const started = simulation.clock.now();
    await fixture.serve();
    await fixture.install(JOURNAL_PACKAGE.build);
    await simulation.idle();

    // pass some hours, then read the hours of the backups
    const pass = async (hours: number) => {
        for (let hour = 0; hour < hours; hour += 1) {
            await simulation.jump(simulation.clock.now() + HOUR);
            await simulation.idle();
        }
        const { table } = object.backup;
        const rows = await fixture.database.select().from(table).orderBy(table.createdAt);

        return rows.map((row) => ({
            hour: Math.floor((row.createdAt - started) / HOUR),
            reason: row.reason,
            progress: object.backup.progress(row),
            days: ((row.expiresAt ?? NaN) - row.createdAt) / DAY,
        }));
    };

    // back up the new space once, then none while nothing changes
    const first = await pass(5);
    await fill(fixture);
    const changed = await pass(5);

    // keep backups for a week, then change the space again
    const owner = fixture.as(fixture.owner.subject);
    await owner.client(settingPackage).setting.create({
        scope: fixture.id,
        ...backupSchedule.reference,
        mode: "set",
        edition: backupSchedule.edition,
        value: "week",
    });
    await pass(30);
    await owner.client(journal).note.create({ scope: fixture.id, title: "Later", body: [] });
    const later = await pass(5);

    // expect the hourly backup to be gone after its day
    expect({ first, changed, later }).toEqual({
        first: [made(1, 400)],
        changed: [made(1, 400), made(6, 1)],
        later: [made(1, 400), made(41, 7)],
    });
});

test("back the spaces of a machine up apart", async () => {
    // open five spaces of one machine
    const { fixture } = await openSpace();
    const { simulation } = fixture;
    const spaces = [fixture];
    for (const name of ["ada", "bob", "cleo", "dora"]) {
        spaces.push((await openHome(fixture, `${name}@example.org`)).fixture);
    }
    await simulation.idle();

    // pass an hour, then read the minute of each first backup
    const started = simulation.clock.now();
    await simulation.sleep(HOUR);
    await simulation.idle();
    const { table } = object.backup;
    const minutes = await Promise.all(
        spaces.map(async ({ database }) => {
            const rows = await database.select().from(table).orderBy(table.createdAt);

            return rows.map((row) => Math.floor((row.createdAt - started) / MINUTE));
        }),
    );
    expect(minutes).toEqual([[30], [57], [33], [38], [55]]);
});

test("back a quiet space up after a failure", async () => {
    // open a space, and let its first backups pass
    const { fixture } = await openSpace();
    const { simulation } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const { table } = object.backup;
    const pass = async (hours: number) => {
        for (let hour = 0; hour < hours; hour += 1) {
            await simulation.jump(simulation.clock.now() + HOUR);
            await simulation.idle();
        }
        const rows = await fixture.database.select().from(table).orderBy(table.createdAt);

        return rows.map((row) => object.backup.progress(row));
    };
    const first = await pass(4);

    // write a note once, and fail the backup after it
    const notes = fixture.as(fixture.owner.subject).client(journal).note;
    await notes.create({ scope: fixture.id, title: "Last", body: [] });
    let failed: readonly unknown[];
    {
        using _ = vi.spyOn(SpaceSnapshot, "create").mockImplementation(async () => {
            throw InstallationError.of("BACKUP_INVALID", "backup is invalid: test");
        });
        failed = (await pass(1)).slice(first.length);
    }

    // back it up again without another change, then no more
    const later = (await pass(5)).slice(first.length);
    expect({ failed, later }).toEqual({ failed: ["failed"], later: ["failed", "current"] });
});

test("back a space up after a push", async () => {
    // open a space with a repository, and let its first backups pass
    const { fixture, storage } = await openSpace();
    const { simulation } = fixture;
    const url = await storage.create("site");
    const pass = async (hours: number) => {
        for (let hour = 0; hour < hours; hour += 1) {
            await simulation.jump(simulation.clock.now() + HOUR);
            await simulation.idle();
        }

        return (await fixture.database.select().from(object.backup.table)).length;
    };
    const first = await pass(4);

    // open the storage for writing without a write, then push alone
    await storage.open("site", "write");
    const opened = await pass(4);
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "first\n");
    await worktree.push(url, "main");
    const pushed = await pass(4);
    expect({ opened: opened - first, pushed: pushed - opened }).toEqual({ opened: 0, pushed: 1 });
});

test("back a space up after its log was compacted", async () => {
    // open a space, and install an app before the first backup
    const { fixture } = await openSpace();
    const { simulation } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await simulation.idle();

    // sleep for longer than the log has its changes, then pass some hours
    const { table } = object.backup;
    const sleep = async () => {
        await simulation.jump(
            simulation.clock.now() + Duration.milliseconds(Retention.week) + HOUR,
        );
        await simulation.idle();
        for (let hour = 0; hour < 3; hour += 1) {
            await simulation.jump(simulation.clock.now() + HOUR);
            await simulation.idle();
        }
        const rows = await fixture.database.select().from(table).orderBy(table.createdAt);

        return rows.map((row) => object.backup.progress(row));
    };
    const first = await sleep();

    // write a note after the next sleep
    await sleep();
    const notes = fixture.as(fixture.owner.subject).client(journal).note;
    await notes.create({ scope: fixture.id, title: "Last", body: [] });
    const later = await sleep();
    expect({ first, later: later.at(-1) }).toEqual({ first: ["current"], later: "current" });
    expect(later.length).toBeGreaterThan(first.length);
    expect(fixture.takeRefusals()).toEqual([]);
});

test("back a space up after a backup of another format", async () => {
    // open a space with a backup, and store its snapshot as an earlier engine wrote it
    const { fixture } = await openSpace();
    const { simulation, id: spaceId } = fixture;
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before" });
    await simulation.idle();
    const { table } = object.backup;
    const rowsOf = async () => await fixture.database.select().from(table).orderBy(table.createdAt);
    const [former] = await rowsOf();
    const { blobs } = await fixture.space;
    const digest = present(former?.snapshot, "the snapshot");
    const { format: _format, ...content } = await SpaceSnapshot.read(blobs, digest);
    const snapshot = await blobs.write(new Blob([canonicalize(content)]).stream());
    await fixture.database.transaction(async (transaction) => {
        await transaction.update(table).set({ snapshot }).where(eq(table.id, id));
    });

    // refuse to compare and restore it
    const refused = [
        "NOT_IMPLEMENTED",
        "BACKUP_UNSUPPORTED",
        `snapshot '${snapshot}' is not supported: not of format 'destack.machine.snapshot/1'`,
    ];
    expect([
        await refusal(backup.compare({ spaceId, id })),
        await refusal(backup.restore({ spaceId, id })),
    ]).toEqual([refused, refused]);

    // make the next one as the first
    await backup.create({ spaceId, title: "After" });
    await simulation.idle();
    const [, next] = await rowsOf();
    const { contents, changes } = present(next, "the next backup");
    expect({ contents, changes }).toEqual({ contents: former?.contents, changes: null });
});

test("watch the tables of an app that fails to start", async () => {
    // open a space and install journal so its tables are applied in the main database
    const { fixture } = await openSpace();
    const { simulation } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    await simulation.idle();

    // expire journal's build and restart the space so journal really fails to start
    const installations = await fixture.database.select().from(object.installation.table);
    const journalInstall = present(
        installations.find((row) => row.packageId === journal.id),
        "the journal installation",
    );
    const currentRevisionId = present(journalInstall.currentId, "the journal revision");
    const [journalRevision] = await fixture.database
        .select()
        .from(object.installationRevision.table)
        .where(eq(object.installationRevision.table.id, currentRevisionId));
    const journalBuildId = present(journalRevision, "the journal revision row").buildId;
    await fixture.stop();
    await fixture.database.transaction(async (transaction) => {
        await transaction
            .update(object.build.table)
            .set({ expiredAt: simulation.clock.now() })
            .where(eq(object.build.table.id, journalBuildId));
        await transaction.run(sql`DELETE FROM __destack_log_checkpoint WHERE name = 'backup'`);
    });
    await fixture.start({});
    await simulation.jump(simulation.clock.now() + HOUR);
    await simulation.idle();

    // verify journal is not served by the store, yet the backup cursor still watches its tables
    const space = await fixture.space;
    const store = await space.store();
    const noteTable = journal.objects.note.table[TABLE].sqlName;
    const [checkpoint] = await fixture.database.execute(
        sql`SELECT tables FROM __destack_log_checkpoint WHERE name = 'backup'`,
        schema.object({ tables: schema.string() }),
    );
    const watched = schema
        .array(schema.string())
        .parse(JSON.parse(present(checkpoint, "the backup checkpoint").tables))
        .toSorted();
    const legacy = new Map(
        [
            ...(await DatabaseHandle.applied(space.database)),
            ...store.objects.map(({ table }) => table),
        ].map((table) => [table[TABLE].sqlName, table]),
    );
    const expected = [...legacy.values()]
        .filter(
            ({ [TABLE]: { restore, sqlName } }) =>
                ["all", "missing"].includes(restore) && sqlName !== revision.table[TABLE].sqlName,
        )
        .map((table) => table[TABLE].sqlName)
        .toSorted();
    expect({
        isJournalServed: store.objects.some((entry) => entry.table[TABLE].sqlName === noteTable),
        hasJournalNote: watched.includes(noteTable),
        watched,
        refusals: fixture.takeRefusals().map(([, reason]) => reason),
    }).toEqual({
        isJournalServed: false,
        hasJournalNote: true,
        watched: expected,
        refusals: ["BUILD_NOT_FOUND", "BUILD_NOT_FOUND"],
    });
});

/** Report whether a column or index exists without the sequence. */
function isEarlier(each: unknown): boolean {
    return !JSON.stringify(each).includes("sequence");
}

/** Migrate a stopped space to an engine that listed the blobs of a backup in its row. */
async function stageListedBlobs(fixture: TestSpace): Promise<void> {
    // describe the engine's tables
    const { machine } = await fixture.space;
    const { main } = machine.schema;
    const described = DatabaseState.of(main.tables, { replicated: new Set(main.replicated) });
    await fixture.stop();

    // forget the conversion, which the earlier engine did not have
    const { sqlName } = object.backup.table[TABLE];
    await fixture.database.all(
        sql`UPDATE ${sql.relation("__destack_state")} SET state = json_remove(state, '$.conversions') WHERE "table" = ${sqlName}`,
    );

    // list the blobs in the row in place of the sequence
    const earlier = described.tables.sqlite.map((state) => {
        if (state.table.name !== sqlName) {
            return state;
        }
        const { conversions: _conversions, ...unconverted } = state;
        const { columns, indexes } = state.table;
        const omitted = columns.filter(({ name }) => name === "omitted");

        return {
            ...unconverted,
            table: {
                ...state.table,
                columns: [
                    ...columns.filter(isEarlier),
                    ...omitted.map((column) => ({ ...column, name: "blobs" })),
                ],
                indexes: indexes.filter(isEarlier),
            },
        };
    });
    await fixture.database.migrate([], { states: [earlier], scope: fixture.id });
}

test("delete the backups of an earlier engine", async () => {
    // back a space up under an engine that listed the blobs in the row
    const fixture = await TestSpace.open();
    const { simulation, id: spaceId } = fixture;
    await fixture.serve();
    await installNotes(fixture);
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const { id } = await backup.create({ spaceId, title: "Before" });
    await simulation.idle();
    const { table } = object.backup;
    await stageListedBlobs(fixture);
    const columns = async () => {
        const [row] = await fixture.database.all(sql`SELECT * FROM ${table}`);

        return ["blobs", "sequence"].filter((name) => name in schema.looseObject({}).parse(row));
    };
    expect(await columns()).toEqual(["blobs"]);

    // start this engine, which serves the space and deletes the backup
    await fixture.restart({});
    await simulation.idle();
    const { health } = await fixture.space;
    expect(health.reason).toBe("the space serves its installed set");
    expect(await fixture.database.select().from(table).where(eq(table.id, id))).toEqual([]);

    // back the space up on the hour
    await simulation.jump(simulation.clock.now() + 2 * HOUR);
    await simulation.idle();
    const rows = await fixture.database.select().from(table);
    expect(rows.map((row) => [row.reason, object.backup.progress(row)])).toEqual([
        ["schedule", "current"],
    ]);
    expect(await columns()).toEqual(["sequence"]);
    expect(fixture.takeRefusals()).toEqual([]);
});
