import { space } from "@destack/account/object";
import { source } from "@destack/bridge/object";
import { connection, loan } from "@destack/connection/object";
import { eq, sql, TABLE } from "@destack/db";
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
import { defineServer } from "@destack/object/server";
import { testBuild, testIdentity } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { testHost } from "@destack/test/host";
import {
    Database,
    databaseState,
    installation,
    READY_CONDITION,
} from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { TestSpace } from "../test/index.ts";
import { ReleaseTypes } from "./index.ts";
import { ADDED_COLUMN, stageEarlierEngine } from "../test/engine.ts";

/** The release of the board a space starts with. */
const BOARD = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e3",
    name: "@example/board",
    version: "2026.9.0",
});

/** The release that colors its cards. */
const LATER_BOARD = PackageVersion.parse({ ...BOARD, version: "2026.10.0" });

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

/** The first release. */
const boardPackage = definePackage({ ...testIdentity, objects: [card] }, { package: BOARD });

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
    const { volume } = await fixture.space;
    const { database } = fixture;
    const main = await Database.main(database.snapshot(), fixture.id);
    const digests = ResourceState.applied(await Database.states(database.snapshot(), main));
    const copied: string[] = [];
    for (const digest of digests) {
        const state = await volume.blobs.readJson(digest, ReleaseTypes);
        if (state.packageId === BOARD.id) {
            const earlier = [source, connection, loan].map(earlierType);
            const types = [...state.types, ...earlier];
            const written = await volume.blobs.writeJson(ReleaseTypes.parse({ ...state, types }));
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
