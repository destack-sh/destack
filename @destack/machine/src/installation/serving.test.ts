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

test("retry an installation not served yet, and refuse a missing one", async () => {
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

    // call notes, then a package no installation serves
    const serving = { spaceId: ids.space, packageId: ids.homePackage, packages: [ids.homePackage] };
    expect([
        await refusal(
            Installation.requireServed(database, { spaceId: ids.space, installation: "notes" }),
        ),
        await refusal(Installation.requireServing(database, serving)),
    ]).toEqual([
        [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            "installation 'notes' is unavailable: this space does not serve it yet",
        ],
        [
            "NOT_FOUND",
            "INSTALLATION_NOT_FOUND",
            `installation serving package '${ids.homePackage}' in this space not found`,
        ],
    ]);
});
