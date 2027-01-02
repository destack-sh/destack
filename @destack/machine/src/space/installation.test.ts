import { AUTHORIZED_CONDITION, connection } from "@destack/connection/object";
import { SYNCED } from "@destack/object";
import { expect, test } from "@destack/test";
import { InstallationImport } from "./installation.ts";

test("require a sign-in of a connection", () => {
    // read an account that is signed in, as a file has it
    const id = connection.identifier("connection-01a0f4c2-c400-7893-b84c-1bdf706475b5");
    const protocol = { kind: "key", header: "x-api-key" };
    const spec = { resource: "https://api.weather.example/", scopes: [], protocol };
    const row = {
        id,
        name: id,
        revision: 1,
        scope: "space-1",
        createdAt: 1_000,
        updatedAt: 1_000,
        definitionPackageId: connection.package.id,
        definitionVersion: "2026.9.0",
        definitionName: "account",
        ownerPackageId: "package-1",
        ownerType: "user",
        ownerScope: "universe",
        ownerId: "user-1",
        spec,
        title: "Weather",
        provider: "other",
        reference: "account-1",
        integration: { ...connection.reference("space-2", "client"), type: "integration" },
        granted: ["read"],
        subject: "ada",
        storedAt: 2_000,
        expiresAt: 3_000,
        renewAt: null,
        conditions: { [AUTHORIZED_CONDITION]: { status: "true", reason: SYNCED } },
    };

    // import it without its credential, due at once
    const imports = new InstallationImport({
        installations: new Map(),
        builds: new Set(),
        secrets: new Set(),
    });
    const imported = imports.row(connection.table, row);
    expect(imported).toEqual(
        expect.objectContaining({
            id,
            spec,
            title: "Weather",
            provider: "egress",
            reference: id,
            integration: row.integration,
            granted: ["read"],
            subject: "ada",
            storedAt: null,
            expiresAt: null,
            renewAt: 1_000,
            conditions: {},
        }),
    );

    // leave out the installation of an app
    const installed = { ...row, spec: { ...spec, protocol: { kind: "installation" } } };
    expect(imports.row(connection.table, installed)).toEqual({
        ...imported,
        spec: installed.spec,
        subject: null,
    });
});
