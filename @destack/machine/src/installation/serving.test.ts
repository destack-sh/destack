import { principal } from "@destack/access";
import {
    build,
    Installation,
    InstallationRevision,
    installationRevision,
} from "@destack/installation/object";
import type { DatabaseConnection } from "@destack/db/database";
import { Digest, Identifier } from "@destack/schema";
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

/** Record a revision of an installation at a time, of a build with an image or a cancelled one. */
async function insertRevision(
    database: DatabaseConnection,
    installationId: Identifier<"installation">,
    createdAt: number,
    image: Digest | null,
): Promise<void> {
    // describe the build of a release of the hour
    const { environment } = database.state;
    const record = { scope: ids.space, createdAt, updatedAt: createdAt };
    const buildId = Identifier.create("build", environment);
    const source = {
        kind: "release",
        version: "2026.9.0",
        package: ids.package,
        image: image ?? imageOf("0"),
    } as const;
    const key = `${installationId} ${String(createdAt)}`;

    // record both together
    await database.transaction(async (transaction) => {
        await transaction.insert(build.table).values({
            ...record,
            id: buildId,
            source,
            key,
            outputs: image === null ? null : ["browser"],
            state: image === null ? "cancelled" : "succeeded",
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

test("list the images open pages may run", async () => {
    // install two apps, whose revisions ran at given hours, one of them never built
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
        [ids.notes, 3, null],
        [ids.notes, 11, "c"],
        [ids.notes, 12, "d"],
        [board, 1, "e"],
        [board, 2, "f"],
    ] as const) {
        const at = hour * HOUR;
        await insertRevision(database, installationId, at, built === null ? null : imageOf(built));
    }

    // expect those since the tenth hour, and each app's last built one before
    const served = await InstallationRevision.served(database, ids.space, 10 * HOUR);
    const listed = served.map((each) => [each.installationId === board, each.image]);
    expect(listed.toSorted((left, right) => String(left).localeCompare(String(right)))).toEqual([
        [false, imageOf("b")],
        [false, imageOf("c")],
        [false, imageOf("d")],
        [true, imageOf("f")],
    ]);
});
