import { principal } from "@destack/access";
import {
    build,
    installation,
    Installation,
    InstallationRevision,
    installationRevision,
} from "@destack/installation/object";
import { and, eq } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Digest, Identifier, present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { ids, insertInstallation, NOTES_RELEASE, openSpaceDatabase } from "../test/index.ts";

/** The person installing notes. */
const INSTALLER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-0000000000b1",
);

test("retry an installation not served yet, and a package it may serve", async () => {
    // install notes in the space, which no machine serves yet
    const { database, now } = await openSpaceDatabase();
    await insertInstallation(
        database,
        {
            id: ids.notes,
            scope: ids.space,
            packageId: ids.package,
            name: "notes",
            source: { kind: "release", version: "2026.9.0" },
            version: NOTES_RELEASE,
            installer: INSTALLER,
        },
        now,
    );

    // call notes, then another package, which notes may serve while it deploys
    const serving = { spaceId: ids.space, packageId: ids.homePackage, packages: [ids.homePackage] };
    const named = await refusal(
        Installation.requireServed(database, { spaceId: ids.space, installation: "notes" }),
    );
    const deploying = await refusal(Installation.requireServing(database, serving));

    expect([named, deploying]).toEqual([
        [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            "installation 'notes' is unavailable: this space does not serve it yet",
        ],
        [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            `package '${ids.homePackage}' is unavailable: installation 'notes' still deploys`,
        ],
    ]);
});

/** The digest of an image by a hexadecimal digit. */
function imageOf(digit: string): Digest {
    return Digest.parse(digit.repeat(64));
}

/** Record a revision of an installation at a time, of a build with an image. */
async function insertRevision(
    database: DatabaseConnection,
    installationId: Identifier<"installation">,
    createdAt: number,
    image: Digest,
): Promise<void> {
    // describe the build of a release of the hour
    const { environment } = database.state;
    const record = { scope: ids.space, createdAt, updatedAt: createdAt };
    const buildId = Identifier.create("build", environment);
    const source = {
        kind: "release",
        version: "2026.9.0",
        package: ids.package,
        image,
    } as const;
    const key = `${installationId} ${String(createdAt)}`;

    // record both together
    await database.transaction(async (transaction) => {
        await transaction.insert(build.table).values({
            ...record,
            id: buildId,
            source,
            key,
            outputs: ["browser"],
            state: "succeeded",
            image,
            startedAt: createdAt,
            finishedAt: createdAt,
        });
        await transaction.insert(installationRevision.table).values({
            ...record,
            id: Identifier.create("installation-revision", environment),
            installationId,
            buildId,
            dependencies: [],
            states: {},
            release: "2026.9.0",
            declarations: Digest.parse("0".repeat(64)),
            generation: 1,
            bindings: [],
            requirements: [],
            digest: await Digest.of(key, environment.crypto),
        });
    });
}

test("list the builds an installation runs and ran before", async () => {
    // install two apps, whose revisions ran at given hours
    const { database } = await openSpaceDatabase();
    const HOUR = 60 * 60_000;
    const board = Identifier.create("installation", database.state.environment);
    for (const [id, name, packageId] of [
        [ids.notes, "notes", ids.package],
        [board, "board", ids.homePackage],
    ] as const) {
        const installed = { id, scope: ids.space, packageId, name };
        const source = { kind: "release", version: "2026.9.0" } as const;
        await insertInstallation(
            database,
            { ...installed, source, version: NOTES_RELEASE, installer: INSTALLER },
            0,
        );
    }
    for (const [installationId, hour, built] of [
        [ids.notes, 1, "a"],
        [ids.notes, 2, "b"],
        [ids.notes, 3, "c"],
        [ids.notes, 4, "d"],
        [board, 1, "e"],
    ] as const) {
        await insertRevision(database, installationId, hour * HOUR, imageOf(built));
    }

    // run the first build of each, with another before it
    const { table } = installationRevision;
    const revisionOf = async (installationId: Identifier<"installation">, hour: number) => {
        const [row] = await database
            .select({ id: table.id })
            .from(table)
            .where(and(eq(table.installationId, installationId), eq(table.createdAt, hour * HOUR)));

        return present(row, "the revision").id;
    };
    const notes = {
        currentId: await revisionOf(ids.notes, 1),
        previousId: await revisionOf(ids.notes, 3),
    };
    const first = await revisionOf(board, 1);
    await database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set(notes)
            .where(eq(installation.table.id, ids.notes));
        await transaction
            .update(installation.table)
            .set({ currentId: first })
            .where(eq(installation.table.id, board));
    });

    // expect the build that runs, and the one before
    const ran = await InstallationRevision.recent(database);
    const listed = ran.map((each) => [each.installationId === board, each.image]);
    expect(listed.toSorted((left, right) => String(left).localeCompare(String(right)))).toEqual([
        [false, imageOf("a")],
        [false, imageOf("c")],
        [true, imageOf("e")],
    ]);
});
