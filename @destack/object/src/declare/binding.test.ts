import { testSimulation, testIdentity } from "../test/index.ts";
import { Caller, principal } from "@destack/access";
import { expect, onTestFinished, test } from "@destack/test";
import { Exchange } from "@destack/access/token";
import { PackageVersion } from "@destack/package";
import { ResourceId } from "@destack/resource";
import { health } from "../health/index.ts";
import objectPackage from "../package.ts";
import { type ProcedureRouter, VERSION_HEADER } from "../procedure/index.ts";
import { defineInstallationBinding } from "./binding.ts";
import { definePackage, type ObjectDeclaration } from "./package.ts";

/** The identity of the notes package. */
const NOTES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000b001",
    name: "@destack/notes",
    version: "2026.9.0",
});

/** An installation binding at a reference, as a host hands it to a workload. */
const bound = (reference: string, credential?: string) => ({
    resource: ResourceId.parse("resource-01996ab0-0000-7000-8000-000000000001"),
    kind: "installation",
    provider: "http",
    reference,
    ...(credential === undefined ? {} : { credential }),
});

/** A package's note type routing a set of procedures. */
const note = <Router extends ProcedureRouter>(owner: PackageVersion, procedures: Router) => {
    const declaration = {
        package: owner,
        name: "note" as const,
        typeReference: { packageId: owner.id, type: "note" },
        hooks: {},
        procedures,
        shared: {},
        requireValid: () => {},
        permissionSet: {},
    };

    return declaration satisfies ObjectDeclaration;
};

/** The notes package, whose note type routes the health procedures. */
const notes = definePackage(
    {
        ...testIdentity,
        objects: [note(NOTES, health)],
    },
    { package: NOTES },
);

test("call a bound installation at its reference with the credential the host lends, speaking its procedures' release, for the served caller a call passes", async () => {
    // answer health checks
    const calls: (string | null)[][] = [];
    const world = testSimulation().environment("test");
    const server = world.server.http({
        hostname: "lent.test",
        fetch: (request) => {
            calls.push([
                request.headers.get("authorization"),
                request.headers.get(VERSION_HEADER),
                request.headers.get(Exchange.header),
            ]);

            return Response.json({ name: "notes", status: "ready" });
        },
    });
    onTestFinished(() => server.stop(true));

    // connect through the binding's HTTP connector and call the package
    const binding = defineInstallationBinding("notes", notes);
    const url = server.url.origin;
    const client = await binding.connectors.http.connect(bound(url, "secret"), binding, world);
    const answer = await client.note.check();

    // call again for the person a served call came from, as the egress exchanges for them
    const person = principal.user.reference("universe", "user-ada");
    const authentication = {
        caller: Caller.of(person),
        credential: {
            kind: "session",
            id: "fixture",
            audience: notes.id,
            verifiedAt: 0,
            expiresAt: 1,
        },
    };
    await client.note.check(undefined, { context: { authentication } });
    expect([answer, calls, binding.kind.name, binding.spec]).toEqual([
        { name: "notes", status: "ready" },
        [
            ["Bearer secret", objectPackage.version, null],
            [
                "Bearer secret",
                objectPackage.version,
                JSON.stringify({ subject: person, grants: [] }),
            ],
        ],
        "installation",
        { package: notes.id },
    ]);
});

test("refuse connecting an installation binding the host lends no credential", async () => {
    const binding = defineInstallationBinding("notes", notes);
    const world = testSimulation().environment("test");

    await expect(
        binding.connectors.http.connect(bound("http://127.0.0.1"), binding, world),
    ).rejects.toThrow("installation binding 'notes' has no credential");
});
