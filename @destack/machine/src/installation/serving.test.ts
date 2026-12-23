import { principal } from "@destack/access";
import { Installation } from "@destack/installation/object";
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
