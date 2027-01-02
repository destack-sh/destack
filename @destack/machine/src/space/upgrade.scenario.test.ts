import { space } from "@destack/account/object";
import { accessRole, accessRolePermission, type Permission } from "@destack/access";
import { source } from "@destack/bridge/object";
import { connection, loan } from "@destack/connection/object";
import { eq, Expression, sql, TABLE } from "@destack/db";
import { DatabaseHandle } from "@destack/db/database";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    definePackage,
    field,
    ObjectDescription,
    type ObjectServer,
    type ObjectType,
    ResourceState,
} from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import { defineServer } from "@destack/object/server";
import { testBuild, testIdentity } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { type Identifier, present, schema } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { testHost } from "@destack/test/host";
import {
    backup,
    Database,
    databaseState,
    installation,
    installationRevision,
    READY_CONDITION,
} from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { TestSpace } from "../test/index.ts";
import { SpaceExport } from "./export.ts";
import { ReleaseTypes } from "./index.ts";
import { ADDED_COLUMN, stageEarlierEngine, withoutBlobs } from "../test/engine.ts";

/** The release of the board a space starts with. */
const BOARD = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e3",
    name: "@example/board",
    version: "2026.9.0",
});

/** The first release of the bell. */
const BELL = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e4",
    name: "@example/bell",
    version: "2026.9.0",
});

/** The release that requests one more permission. */
const LATER_BELL = PackageVersion.parse({ ...BELL, version: "2026.10.0" });

/** The release that colors its cards. */
const LATER_BOARD = PackageVersion.parse({ ...BOARD, version: "2026.10.0" });

/** How long an upload is leased: a day. */
const DAY_MILLISECONDS = 24 * 60 * 60_000;

/** How long an unreferenced blob stays before its deletion: an hour. */
const GRACE_MILLISECONDS = 60 * 60_000;

/** What each release of a card declares. */
const CARD = {
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    scope: space,
    access: { permissions: ["read", "write"] },
} as const;

/** A card with a note. */
const card = defineObject(
    {
        ...CARD,
        fields: { title: field.string(schema.string().min(1)), note: field.string() },
    },
    (method) => ({ create: method.create({ permission: "write" }), get: method.get() }),
    { package: BOARD },
);

/** A card with a color in place of the note. */
const coloredCard = defineObject(
    {
        ...CARD,
        fields: {
            title: field.string(schema.string().min(1)),
            color: field.string().default("gray"),
        },
        convert: { 2: {} },
    },
    (method) => ({ create: method.create({ permission: "write" }), get: method.get() }),
    { package: LATER_BOARD },
);

/** A card whose note became a number without a conversion. */
const numberedCard = defineObject(
    { ...CARD, fields: { title: field.string(), note: field.integer() } },
    (method) => ({ get: method.get() }),
    { package: LATER_BOARD },
);

/** A card whose note became its label. */
const labeledCard = defineObject(
    {
        ...CARD,
        fields: { title: field.string(schema.string().min(1)), label: field.string() },
        convert: { 2: { label: Expression.column("note") } },
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        get: method.get(),
        update: method.update({ permission: "write" }),
    }),
    { package: LATER_BOARD },
);

/** A card without its note. */
const plainCard = defineObject(
    { ...CARD, fields: { title: field.string(schema.string().min(1)) }, convert: { 2: {} } },
    (method) => ({
        create: method.create({ permission: "write" }),
        get: method.get(),
        update: method.update({ permission: "write" }),
    }),
    { package: LATER_BOARD },
);

/** The first release. */
const boardPackage = definePackage({ ...testIdentity, objects: [card] }, { package: BOARD });

/** Define a release whose cards have a cover. */
function definePictured(owner: PackageVersion) {
    const pictured = defineObject(
        { ...CARD, fields: { title: field.string(), cover: field.file() } },
        (method) => ({ create: method.create({ permission: "write" }) }),
        { package: owner },
    );

    return definePackage({ ...testIdentity, objects: [pictured] }, { package: owner });
}

/** Open a space with a card of the first release. */
async function openBoard() {
    const build = await testBuild(boardPackage, testHost().crypto);
    const server = defineServer(boardPackage, {});
    const fixture = await TestSpace.open({ servers: [server], builtins: [build] });
    await fixture.serve();
    await fixture.install(build);
    const { id } = await fixture
        .person(fixture.owner)
        .client(boardPackage)
        .card.create({ spaceId: fixture.id, title: "Launch", note: "In May" });

    return { fixture, build, server, id };
}

/** Read the stored cards with every column the table has. */
async function readCards(fixture: TestSpace) {
    const { sqlName } = card.table[TABLE];

    return await fixture.database.all(sql`SELECT * FROM ${sql.relation(sqlName)}`);
}

test("change a space's tables before a new release reads them", async () => {
    // start the later release, whose job reads the colors at once
    const { fixture, id } = await openBoard();
    await using _ = fixture;
    const colors = new Set<string>();
    const laterPackage = definePackage(
        { ...testIdentity, objects: [coloredCard] },
        { package: LATER_BOARD },
    );
    const controlled: ObjectServer<typeof coloredCard> = {
        controllers: [
            {
                name: "paint",
                reads: [{ table: coloredCard.table, fields: ["color"], on: { id: "id" } }],
                reconcile: async ({ rows }) => {
                    rows.forEach(({ color }) => colors.add(color));
                },
            },
        ],
    };
    await fixture.restart({
        servers: [defineServer(laterPackage, { objects: { card: controlled } })],
        builtins: [await testBuild(laterPackage, testHost().crypto)],
    });

    // read the card with its color, its note kept in the table
    const { title, color } = await fixture
        .person(fixture.owner)
        .client(laterPackage)
        .card.get({ scope: fixture.id, id });
    const notes = (await readCards(fixture)).map((row) => row["note"]);
    expect({ title, color, colors: [...colors], notes }).toEqual({
        title: "Launch",
        color: "gray",
        colors: ["gray"],
        notes: ["In May"],
    });
});

test("restore and import a backup of an earlier edition", async () => {
    // back up two cards of the first release, and export them
    const { fixture, id } = await openBoard();
    await using _ = fixture;
    const spaceId = fixture.id;
    const { card: cards } = fixture.person(fixture.owner).client(boardPackage);
    const lost = await cards.create({ spaceId, title: "Pack", note: "In June" });
    const elevated = async () =>
        fixture.person(await fixture.universe.elevate(fixture.owner)).client(installationPackage);
    const backupsOf = async () =>
        await fixture.database.select().from(backup.table).orderBy(backup.table.createdAt);
    const first = await (await elevated()).backup.create({ spaceId, title: "Before" });
    await fixture.simulation.idle();
    const [made] = await backupsOf();
    const file = await new Response(
        new SpaceExport(await fixture.space).write(present(made, "the backup")),
    ).blob();

    // start the release with labels, change a card and delete the other
    const laterPackage = definePackage(
        { ...testIdentity, objects: [labeledCard] },
        { package: LATER_BOARD },
    );
    await fixture.restart({
        servers: [defineServer(laterPackage, {})],
        builtins: [await testBuild(laterPackage, testHost().crypto)],
    });
    const { table } = labeledCard;
    const read = async () =>
        (await fixture.database.select().from(table).orderBy(table.title)).map(
            ({ title, label }) => ({ title, label }),
        );
    const upgraded = await read();
    await fixture
        .person(fixture.owner)
        .client(laterPackage)
        .card.update({ spaceId, id, label: "In July" });
    await fixture.database.transaction(async (transaction) => {
        await transaction.delete(table).where(eq(table.id, lost.id));
    });
    const changed = await read();

    // restore the backup, then undo it
    const restore = async (each: Identifier<"backup">) => {
        await (await elevated()).backup.restore({ spaceId, id: each });
        await fixture.simulation.idle();

        return await read();
    };
    const restored = await restore(first.id);
    const [, copy] = await backupsOf();
    const undone = await restore(present(copy, "the copy").id);

    // import the file
    const owner = fixture.person(await fixture.universe.elevate(fixture.owner));
    const { url, fetch } = owner.endpoint(installationPackage);
    const { environment } = fixture;
    const files = new ObjectFileClient({ url: schema.string().parse(url), fetch, environment });
    const named = { name: "board.destack", type: "application/octet-stream" };
    const uploaded = await files.upload(file, named).done;
    const imported = await (await elevated()).backup.import({ spaceId, file: uploaded });
    await fixture.simulation.idle();

    // expect the labels that the release converted
    expect({ upgraded, changed, restored, undone, brought: await restore(imported.id) }).toEqual({
        upgraded: [
            { title: "Launch", label: "In May" },
            { title: "Pack", label: "In June" },
        ],
        changed: [{ title: "Launch", label: "In July" }],
        restored: upgraded,
        undone: changed,
        brought: upgraded,
    });
});

test("restore a backup with a field that a release dropped", async () => {
    // back up a card of the first release
    const { fixture, id } = await openBoard();
    await using _ = fixture;
    const spaceId = fixture.id;
    const elevated = async () =>
        fixture.person(await fixture.universe.elevate(fixture.owner)).client(installationPackage);
    const backupsOf = async () =>
        await fixture.database.select().from(backup.table).orderBy(backup.table.createdAt);
    const first = await (await elevated()).backup.create({ spaceId, title: "Before" });
    await fixture.simulation.idle();

    // start the release without notes, and rename the card
    const laterPackage = definePackage(
        { ...testIdentity, objects: [plainCard] },
        { package: LATER_BOARD },
    );
    const start = async () => {
        await fixture.restart({
            servers: [defineServer(laterPackage, {})],
            builtins: [await testBuild(laterPackage, testHost().crypto)],
        });
    };
    const { table } = plainCard;
    const read = async () =>
        (await fixture.database.select().from(table)).map(({ title }) => title);
    await start();
    await fixture
        .person(fixture.owner)
        .client(laterPackage)
        .card.update({ spaceId, id, title: "Landing" });
    const changed = await read();

    // restore the backup, undo it, and start again after each
    const restore = async (each: Identifier<"backup">) => {
        await (await elevated()).backup.restore({ spaceId, id: each });
        await fixture.simulation.idle();
        await start();

        return await read();
    };
    const restored = await restore(first.id);
    const [, copy] = await backupsOf();
    const undone = await restore(present(copy, "the copy").id);

    // export the first backup and one of the present state, and read both files
    const last = await (await elevated()).backup.create({ spaceId, title: "After" });
    await fixture.simulation.idle();
    const exported = new SpaceExport(await fixture.space);
    const rows = (await backupsOf()).filter((row) => [first.id, last.id].includes(row.id));
    const files: (string | null)[] = [];
    for (const row of rows) {
        const file = await new Response(exported.write(row)).blob();
        files.push((await exported.read(file.stream())).header.title);
    }

    expect({ changed, restored, undone, files }).toEqual({
        changed: ["Landing"],
        restored: ["Launch"],
        undone: ["Landing"],
        files: ["Before", "After"],
    });
});

test("leave out an app whose new release cannot change its tables", async () => {
    // start the release that turns notes into numbers
    const { fixture, build, server, id } = await openBoard();
    await using _ = fixture;
    const laterPackage = definePackage(
        { ...testIdentity, objects: [numberedCard] },
        { package: LATER_BOARD },
    );
    const reported = await TestSpace.refusals(
        fixture.restart({
            servers: [defineServer(laterPackage, {})],
            builtins: [await testBuild(laterPackage, testHost().crypto)],
        }),
    );

    // read why the board does not serve, from the space that serves without it
    const rows = await fixture
        .person(fixture.owner)
        .client(installationPackage)
        .installation.findMany({ scope: fixture.id });
    const states = rows.map((row) => [
        row.name,
        installation.progress(row),
        row.conditions?.[READY_CONDITION]?.message,
    ]);
    fixture.takeRefusals();

    // start the first release again with the card
    await fixture.restart({ servers: [server], builtins: [build] });
    const { title, note } = await fixture
        .person(fixture.owner)
        .client(boardPackage)
        .card.get({ scope: fixture.id, id });
    const refusal =
        "cannot reach the desired state: table/example__board__card/column/note: declare a conversion for 2026.10.0";
    expect({ reported, states, title, note }).toEqual({
        reported: [
            ["PRECONDITION_FAILED", "PLAN_BLOCKED", `cannot apply database 'main': '${refusal}'`],
            [
                "BAD_REQUEST",
                "RELEASE_INVALID",
                "cannot serve installation 'board': its release cannot change its tables",
            ],
        ],
        states: [
            ["home", "current", ""],
            ["board", "failed", `release is invalid: it cannot change the stored data: ${refusal}`],
        ],
        title: "Launch",
        note: "In May",
    });
});

test("add an engine's column to the tables of an app deployed before it", async () => {
    // set the space up as an earlier engine
    const { fixture, build, server, id } = await openBoard();
    await using _ = fixture;
    await stageEarlierEngine(fixture, card.table[TABLE].sqlName);
    const [before] = await readCards(fixture);

    // add a card at each of three starts of this engine
    const planned = vi.spyOn(DatabaseHandle, "plan");
    const starts: unknown[] = [];
    for (const title of ["Review", "Ship", "Rest"]) {
        planned.mockClear();
        await fixture.restart({ servers: [server], builtins: [build] });
        await fixture
            .person(fixture.owner)
            .client(boardPackage)
            .card.create({ spaceId: fixture.id, title, note: "In June" });
        await fixture.simulation.idle();

        // read the added column and the main database's states
        const snapshot = fixture.database.snapshot();
        const main = await Database.main(snapshot, fixture.id);
        starts.push({
            columns: (await readCards(fixture)).map((row) => row[ADDED_COLUMN]),
            isPending: ResourceState.isPending(await Database.states(snapshot, main)),
            isPlanned: planned.mock.calls.length > 0,
        });
    }
    planned.mockRestore();

    // expect the first card unchanged and one migration
    const { title, note } = await fixture
        .person(fixture.owner)
        .client(boardPackage)
        .card.get({ scope: fixture.id, id });
    expect({ hadColumn: ADDED_COLUMN in (before ?? {}), title, note, starts }).toEqual({
        hadColumn: false,
        title: "Launch",
        note: "In May",
        starts: [
            { columns: [null, null], isPending: false, isPlanned: true },
            { columns: [null, null, null], isPending: false, isPlanned: false },
            { columns: [null, null, null, null], isPending: false, isPlanned: false },
        ],
    });
});

test("retain files of an app rolled back", async () => {
    // write a card with a cover
    const [board, laterBoard] = [definePictured(BOARD), definePictured(LATER_BOARD)];
    const release = async (handle: typeof board) => ({
        servers: [defineServer(handle, {})],
        builtins: [await testBuild(handle, testHost().crypto)],
    });
    const first = await release(board);
    await using fixture = await TestSpace.open(first);
    await fixture.serve();
    await fixture.install(present(first.builtins[0], "the build"));
    const { environment, id: spaceId } = fixture;
    const owner = fixture.person(fixture.owner);
    const { url, fetch } = owner.endpoint(board);
    const files = new ObjectFileClient({ url: schema.string().parse(url), fetch, environment });
    const picture = { name: "cover.webp", type: "image/webp" };
    const cover = await files.upload(new Blob(["cover"]), picture).done;
    await owner.client(board).card.create({ spaceId, title: "Launch", cover });

    // apply the later release under an earlier engine, then roll back under this one
    await fixture.restart(await release(laterBoard));
    await stageEarlierEngine(fixture, board.objects.card.table[TABLE].sqlName, withoutBlobs);
    await fixture.restart(first);

    // collect blobs past the lease of the upload and the grace
    const { blobs } = await fixture.space;
    for (const milliseconds of [DAY_MILLISECONDS, GRACE_MILLISECONDS]) {
        await fixture.simulation.jump(environment.clock.now() + milliseconds);
        await blobs.collect();
    }
    expect(await blobs.missing(cover.parts)).toEqual([]);
});

test("add an engine's column without the app's files on the machine", async () => {
    // start this engine without the board after an earlier one
    const { fixture } = await openBoard();
    await using _ = fixture;
    await stageEarlierEngine(fixture, card.table[TABLE].sqlName);
    const [before] = await readCards(fixture);
    await fixture.restart({ servers: [], builtins: [] });

    // expect the card with the added column
    const [after] = await readCards(fixture);
    expect({ hadColumn: ADDED_COLUMN in (before ?? {}), after }).toEqual({
        hadColumn: false,
        after: { ...before, [ADDED_COLUMN]: null },
    });
});

/** Describe a type as an earlier release did, each condition by its controller's name. */
function earlierType(type: ObjectType): ObjectDescription {
    const description = ObjectDescription.of(type);
    const { conditions, ...controlled } = type.controlled;
    const controllers = Object.entries(conditions).map(
        ([name, { controller }]) => [name, controller] as const,
    );

    return {
        ...description,
        definition: {
            ...description.definition,
            controlled: { ...controlled, conditions: Object.fromEntries(controllers) },
        },
    };
}

test("open a space whose app keeps earlier copies of the engine's types", async () => {
    // add the types an earlier engine wrote beside the app's own to its state
    const { fixture, build, server, id } = await openBoard();
    await using _ = fixture;
    const { blobs } = await fixture.space;
    const { database } = fixture;
    const main = await Database.main(database.snapshot(), fixture.id);
    const digests = ResourceState.applied(await Database.states(database.snapshot(), main));
    const copied: string[] = [];
    for (const digest of digests) {
        const state = await blobs.readJson(digest, ReleaseTypes);
        if (state.packageId === BOARD.id) {
            const earlier = [source, connection, loan].map(earlierType);
            const types = [...state.types, ...earlier];
            const written = await blobs.writeJson(ReleaseTypes.parse({ ...state, types }));
            const { table } = databaseState;
            await database.transaction(async (transaction) => {
                await transaction
                    .update(table)
                    .set({ state: written })
                    .where(eq(table.state, digest));
            });
            copied.push(state.packageId);
        }
    }

    // start again with the same release, and add a card
    await fixture.restart({ servers: [server], builtins: [build] });
    const cards = fixture.person(fixture.owner).client(boardPackage).card;
    await cards.create({ spaceId: fixture.id, title: "Review", note: "In June" });
    const { title, note } = await cards.get({ scope: fixture.id, id });
    const notes = (await readCards(fixture)).map((row) => row["note"]);
    expect({ copied, title, note, notes }).toEqual({
        copied: [BOARD.id],
        title: "Launch",
        note: "In May",
        notes: ["In May", "In June"],
    });
});

/** Build a bell with its requests in the space, and a board that may require it. */
async function shipBoard(
    owner: { readonly board: PackageVersion; readonly bell: PackageVersion },
    permissions: readonly Permission[],
    isRequired: boolean,
) {
    // define the bell with its requests, and the board with its card
    const { crypto } = testHost();
    const ring = defineObject(
        { ...CARD, name: "ring", plural: "rings", fields: { title: field.string() } },
        (method) => ({ get: method.get() }),
        { package: owner.bell },
    );
    const bell = definePackage(
        {
            ...testIdentity,
            objects: [ring],
            capabilities: [
                {
                    name: "main",
                    reason: t`Read the space`,
                    on: "install",
                    grants: { space: { space: [...permissions] } },
                },
            ],
        },
        { package: owner.bell },
    );
    const board = definePackage({ ...testIdentity, objects: [card] }, { package: owner.board });

    // build the board, over the bell where it requires it
    const bellBuild = await testBuild(bell, crypto);
    const dependencies = isRequired ? [bellBuild] : [];
    const boardBuild = await testBuild(board, crypto, { dependencies });

    return {
        bellBuild,
        boardBuild,
        servers: [defineServer(bell, {}), defineServer(board, {})],
    };
}

test("update an app before a shipped one's approval", async () => {
    // install a shipped bell, and a board following its channel
    const first = await shipBoard({ board: BOARD, bell: BELL }, [space.permission("read")], false);
    await using fixture = await TestSpace.open({
        servers: first.servers,
        builtins: [first.bellBuild],
    });
    await fixture.serve();
    const bellId = await fixture.install(first.bellBuild);
    await fixture.publish(first.boardBuild);
    const person = fixture.person(fixture.owner);
    const { id: boardId } = await person.client(installationPackage).installation.create({
        scope: fixture.id,
        packageId: BOARD.id,
        name: "board",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    await fixture.approve(boardId);
    await fixture.settle();

    // read the release each serves, what it waits for, and the bell's permissions
    const read = async () => {
        const rows = await fixture.database.snapshot().read(installation.table).findMany({});
        const revisions = await fixture.database
            .snapshot()
            .read(installationRevision.table)
            .findMany({});
        const served = rows
            .filter((row) => row.id === bellId || row.id === boardId)
            .map((row) => [
                row.name,
                revisions.find((each) => each.id === row.current?.id)?.release,
                installation.cause(row)?.condition?.reason,
            ]);
        const granted = await fixture.database
            .select({ type: accessRolePermission.type, name: accessRolePermission.name })
            .from(accessRole)
            .innerJoin(accessRolePermission, eq(accessRolePermission.roleId, accessRole.id))
            .where(eq(accessRole.name, `installation/${bellId}`));

        return {
            served: served.toSorted(([left], [right]) => `${left}`.localeCompare(`${right}`)),
            granted: granted.map(({ type, name }) => `${type}.${name}`).toSorted(),
        };
    };
    const before = await read();

    // ship a bell with one more request, and publish the board that requires it
    const second = await shipBoard(
        { board: LATER_BOARD, bell: LATER_BELL },
        [space.permission("read"), installation.permission("read")],
        true,
    );
    const shipped = { servers: second.servers, builtins: [second.bellBuild] };
    await fixture.restart(shipped);
    await fixture.publish(second.boardBuild, [second.bellBuild]);
    await fixture.settle();
    const waiting = await read();

    // start the space again without an approval, then approve the bell
    await fixture.restart(shipped);
    const restarted = await read();
    await fixture.approve(bellId);
    const approved = await read();

    // expect the board at its update at once, and the bell's permission at its approval alone
    const held = {
        served: [
            ["bell", "2026.9.0", "AwaitingApproval"],
            ["board", "2026.10.0", undefined],
        ],
        granted: ["space.read"],
    };
    expect({ before, waiting, restarted, approved }).toEqual({
        before: {
            served: [
                ["bell", "2026.9.0", undefined],
                ["board", "2026.9.0", undefined],
            ],
            granted: ["space.read"],
        },
        waiting: held,
        restarted: held,
        approved: {
            served: [
                ["bell", "2026.10.0", undefined],
                ["board", "2026.10.0", undefined],
            ],
            granted: ["installation.read", "space.read"],
        },
    });
});
