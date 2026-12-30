import {
    DEPLOYED_CONDITION,
    installation,
    database,
    installationRevision,
} from "@destack/installation/object";
import { testIdentity } from "@destack/object/test";
import { eq } from "@destack/db";
import { ChangeSet, ReadSet } from "@destack/db/database";
import { testBuild } from "@destack/object/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { Digest, Identifier, nth, present } from "@destack/schema";
import { type Capability, Package, SYNCED } from "@destack/object";
import { defineServer } from "@destack/object/server";
import type { ServerContext } from "@destack/object/workload";
import { PackageId, PackageVersion } from "@destack/package";
import { MemoryBuild } from "@destack/package/manifest";
import { BuildError } from "@destack/build/error";
import { testHost } from "@destack/test/host";
import objectDefinition from "@destack/object/destack.json" with { type: "json" };
import { describeObject } from "@destack/object/inspect";
import {
    ids,
    insertRelease,
    insertInstallation,
    insertState,
    readHome,
    TestSpace,
} from "../test/index.ts";
import { notesBuild } from "../test/deployment.ts";
import { note } from "../test/schema.ts";
import { Space } from "./space.ts";
import { OriginView } from "../gateway/view.ts";
import { t } from "@destack/locale";

/** The one host the test package lists by name. */
const DECLARED_HOST = "api.example.com";

/** Open the space of a stopped machine until the test ends, without serving it. */
async function openStopped({ machine, id }: TestSpace): Promise<Space> {
    const space = await Space.open(machine, id);
    onTestFinished(() => space.close());

    return space;
}

/** Install a package calling some hosts in a test space, answering the context it serves with. */
async function installCaller(connect: readonly string[]) {
    // ship a server declaring network access to the hosts, keeping the context its installation serves with
    const released = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e2",
        name: "@example/caller",
        version: "2026.9.0",
    });
    const call: Capability = {
        reason: t`Call the example API`,
        on: "install",
        sandbox: { network: { connect: [...connect] } },
    };
    const handle = {
        ...Package.of(released, { objects: [], capabilities: [{ name: "call", ...call }] }),
        ...testIdentity,
    };
    const build = await testBuild(handle, testHost().crypto);

    // ship another package beside it, installed by nothing yet
    const other = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e3",
        name: "@example/other",
        version: "2026.9.0",
    });
    const otherHandle = { ...Package.of(other, { objects: [] }), ...testIdentity };
    const contexts: ServerContext[] = [];
    const fixture = await TestSpace.open({
        servers: [
            defineServer(handle, (context) => {
                contexts.push(context);

                return {};
            }),
            defineServer(otherHandle, {}),
        ],
        builtins: [build, await testBuild(otherHandle, testHost().crypto)],
    });
    await fixture.install(build);
    await fixture.serve();

    return {
        fixture,
        other: other.id,
        context: present(contexts.at(-1), "the installation's context"),
    };
}

/** Count a recording's space deploys, and list its failed spans. */
function deploys(recording: Recording) {
    return {
        deploys: recording.spans.filter((span) => span.name === "destack.space.apply.deploy")
            .length,
        failed: recording.spans
            .filter((span) => span.status.message !== undefined)
            .map((span) => `${span.name}: ${span.status.message}`),
    };
}

test("deny undeclared hosts in process", async () => {
    const { context } = await installCaller([DECLARED_HOST]);

    // call an undeclared host and open a socket to another
    expect([
        await refusal(context.fetch(new Request("https://other.example.com/"))),
        await refusal(
            Promise.resolve().then(() =>
                context.environment.network.connect({ hostname: "smtp.example.com", port: 25 }),
            ),
        ),
    ]).toEqual([
        [
            "FORBIDDEN",
            "NETWORK_DENIED",
            "network access to 'other.example.com:443' is forbidden: not in the capabilities of installation 'caller'",
        ],
        [
            "FORBIDDEN",
            "NETWORK_DENIED",
            "network access to 'smtp.example.com:25' is forbidden: not in the capabilities of installation 'caller'",
        ],
    ]);
});

test("skip deploys while suspended", async () => {
    // suspend an installed space, reading the telemetry after each step
    const { fixture, other } = await installCaller([DECLARED_HOST]);
    const installed = await Recording.read(fixture.simulation.telemetry);
    await fixture.change("suspend");

    // install the other package while suspended, then resume
    await insertInstallation(
        fixture.database,
        {
            id: Identifier.create("installation", fixture.environment),
            scope: ids.space,
            packageId: other,
            name: "other",
            source: { kind: "distribution" },
            version: undefined,
            installer: fixture.owner.subject,
        },
        fixture.machine.clock.now(),
    );
    await fixture.simulation.idle();
    const suspended = await Recording.read(fixture.simulation.telemetry);
    await fixture.change("resume");
    const resumed = await Recording.read(fixture.simulation.telemetry);

    // deploy nothing while suspended, and only the other installation after the resume
    expect({
        suspended: deploys(suspended.since(installed)),
        resumed: deploys(resumed.since(suspended)),
    }).toEqual({
        suspended: { deploys: 0, failed: [] },
        resumed: { deploys: 1, failed: [] },
    });
});

test("follow redirects safely", async () => {
    // serve a host redirecting to another origin, which records the headers it receives
    const { fixture, context } = await installCaller(["*", DECLARED_HOST]);
    const received: (string | null)[] = [];
    const network = fixture.simulation.network;
    network.server(DECLARED_HOST).http({
        hostname: DECLARED_HOST,
        port: 443,
        fetch: (request) =>
            new Response(null, {
                status: new URL(request.url).pathname === "/post" ? 307 : 302,
                headers: { location: "https://files.example.org/asset" },
            }),
    });
    network.server("files.example.org").http({
        hostname: "files.example.org",
        port: 443,
        fetch: (request) => {
            received.push(request.headers.get("authorization"));

            return new Response("asset");
        },
    });

    // fetch through the redirect with a credential, then refuse a refused and a body-replaying redirect and a private host
    const followed = await context.fetch(
        new Request(`https://${DECLARED_HOST}/asset`, { headers: { authorization: "Bearer key" } }),
    );
    expect([
        followed.status,
        await followed.text(),
        received,
        await refusal(
            context.fetch(new Request(`https://${DECLARED_HOST}/asset`, { redirect: "error" })),
        ),
        await refusal(
            context.fetch(
                new Request(`https://${DECLARED_HOST}/post`, { method: "POST", body: "{}" }),
            ),
        ),
        await refusal(context.fetch(new Request("http://localhost:8080/"))),
    ]).toEqual([
        200,
        "asset",
        [null],
        [
            "PRECONDITION_FAILED",
            "REDIRECT_BLOCKED",
            `cannot follow the redirect of 'https://${DECLARED_HOST}/asset': the request refuses redirects`,
        ],
        [
            "PRECONDITION_FAILED",
            "REDIRECT_BLOCKED",
            `cannot follow the 307 redirect of 'https://${DECLARED_HOST}/post': it would send the body again`,
        ],
        [
            "FORBIDDEN",
            "ADDRESS_PRIVATE_DENIED",
            "host 'localhost' is forbidden: resolves to 'localhost', outside the public network",
        ],
    ]);
});

/** What the notes installation requires of main. */
const STATE = { packageId: ids.package, protocols: [], types: [] };

test("meet requirements reading the required packages' installations alone", async () => {
    // install notes in an open space whose machine is stopped, so nothing else writes
    const fixture = await TestSpace.open();
    await fixture.stop();
    const space = await openStopped(fixture);
    const { database: connection } = space;
    const home = await readHome(connection);
    const notes = await insertInstallation(
        connection,
        {
            id: ids.notes,
            scope: ids.space,
            packageId: ids.package,
            name: "notes",
            source: { kind: "release", version: "2026.9.0" },
            version: undefined,
            installer: fixture.owner.subject,
        },
        fixture.machine.clock.now(),
    );

    // meet Home's requirement of notes and of a package the space lacks, recording the reads
    const missing = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e9",
        name: "@example/missing",
        version: "2026.9.0",
    });
    const required = PackageVersion.parse({
        id: ids.package,
        name: "@example/notes",
        version: "2026.9.0",
    });
    const base = await connection.log.position();
    const reads = new ReadSet();
    const met = await space.meet(connection.log.at(base).recording(reads), [
        { by: home, package: required },
        { by: home, package: missing },
    ]);

    // rename Home, then notes, checking the reads after each
    const rename = async (id: Identifier<"installation">, name: string) => {
        await connection.transaction(
            async (transaction) =>
                await transaction
                    .update(installation.table)
                    .set({ name })
                    .where(eq(installation.table.id, id)),
        );

        return await refusal(
            ChangeSet.requireCurrent(connection, base, reads, await connection.log.position()),
        );
    };
    const unrelated = await rename(home.id, "start");
    const related = await rename(notes.id, "notebook");

    // meet notes, miss the other, and lose the reads to a change of notes alone
    expect({
        installed: met.installed.map((row) => row.id),
        missing: met.missing.map((each) => each.package.id),
        unrelated,
        related,
    }).toEqual({
        installed: [notes.id],
        missing: [missing.id],
        unrelated: "done",
        related: [
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot commit the transaction: another commit changed what it read in 'installation'",
        ],
    });
});

test("serve once bound, leaving out a refused build", async () => {
    // install notes at a revision declaring a note type, bound to main, on a stopped machine so no job reads beside
    const fixture = await TestSpace.open();
    const version = await fixture.releaseRow(ids.package, "2026.9.0");
    await fixture.stop();
    const space = await openStopped(fixture);
    const { database: connection } = space;
    const now = fixture.machine.clock.now();
    const record = { scope: ids.space, createdAt: now, updatedAt: now };
    const main = nth(await connection.select().from(database.table), 0);
    const home = await readHome(connection);
    await insertInstallation(
        connection,
        {
            id: ids.notes,
            scope: ids.space,
            packageId: ids.package,
            name: "notes",
            source: { kind: "release", version: "2026.9.0" },
            version,
            installer: fixture.owner.subject,
        },
        record.createdAt,
    );
    const revision = Identifier.create("installation-revision", fixture.environment);
    const release = {
        package: ids.package,
        version: "2026.9.0",
        image: Digest.parse("d".repeat(64)),
    };
    const pulled = await insertRelease(connection, ids.space, release, [], fixture.machine);
    const state = await space.blobs.writeJson(STATE);
    const declarations = await space.blobs.writeJson([]);
    await connection.transaction(
        async (transaction) =>
            await transaction.insert(installationRevision.table).values({
                ...record,
                id: revision,
                installationId: ids.notes,
                buildId: pulled.id,
                dependencies: [],
                states: { main: state },
                release: release.version,
                declarations,
                generation: 1,
                bindings: [],
                requirements: [],
                digest: Digest.parse("e".repeat(64)),
            }),
    );
    await connection.transaction(
        async (transaction) =>
            await transaction
                .update(installation.table)
                .set({ desiredId: revision })
                .where(eq(installation.table.id, ids.notes)),
    );
    const notes = await MemoryBuild.of(
        PackageVersion.parse({ id: ids.package, name: "@example/notes", version: "2026.9.0" }),
        [
            {
                kind: "object",
                kindPackageId: objectDefinition.id,
                name: "note",
                description: describeObject(note),
            },
        ],
        fixture.environment.crypto,
    );
    const open = async (packageId: PackageId, image: Digest) =>
        image === release.image ? notes : space.root(packageId, image);
    const served = async () =>
        (await space.installations(open)).installed
            .map((entry) => [entry.installation.id, entry.revisionId])
            .toSorted(([left], [right]) => String(left).localeCompare(String(right)));

    // serve nothing while the notes' targets are not bound, though main applied their tables
    await insertState(connection, main, state, "applied", 1);
    const unbound = await served();

    // serve notes once they are bound, which their resources holding their states decides
    const deployed = {
        status: "true",
        reason: SYNCED,
        message: "",
        observedGeneration: 1,
        changedAt: 0,
    } as const;
    await connection.transaction(
        async (transaction) =>
            await transaction
                .update(installation.table)
                .set({ conditions: { [DEPLOYED_CONDITION]: deployed } })
                .where(eq(installation.table.id, ids.notes)),
    );
    const applied = await served();

    // serve notes while a plan for another state waits for its approval
    await insertState(connection, main, Digest.parse("f".repeat(64)), "pending", 1);
    const waiting = await served();

    // serve the space's Home alone once the notes' build refuses to open, failing the notes with the refusal
    const refused = BuildError.of(
        "MANIFEST_INVALID",
        `build '${release.image}' is invalid: 'format: unsupported'`,
    );
    const refusing = async (packageId: PackageId, image: Digest) => {
        if (image === release.image) {
            throw refused;
        }

        return await space.root(packageId, image);
    };
    const opened = await space.installations(refusing);
    const failing = {
        installed: opened.installed.map((entry) => entry.installation.id),
        failed: [...opened.failed],
    };

    // serve nothing in a space without main
    await connection.transaction(
        async (transaction) =>
            await transaction.delete(database.table).where(eq(database.table.id, main.id)),
    );
    const unborn = await served();

    // serve the space's Home throughout, and notes once bound
    const homed = [home.id, home.current?.id];
    expect({ unbound, applied, waiting, failing, unborn }).toEqual({
        unbound: [homed],
        applied: [[ids.notes, revision], homed],
        waiting: [[ids.notes, revision], homed],
        failing: { installed: [home.id], failed: [[ids.notes, refused]] },
        unborn: [],
    });
});

test("serve files from the images the machine has", async () => {
    // record a build whose image only the space has
    const fixture = await TestSpace.open();
    await fixture.serve();
    const space = await fixture.space;
    const before = await space.revisions();
    const { build: buildId } = await fixture.recordBuild(
        await notesBuild([], fixture.environment.crypto),
    );

    // record it as a revision an installation ran before its current one
    const { table } = installationRevision;
    const [ran] = await fixture.database.select().from(table).limit(1);
    const revision = present(ran, "a revision the space ran");
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.insert(table).values({
                ...revision,
                id: Identifier.create("installation-revision", fixture.environment),
                buildId,
                digest: Digest.parse("0".repeat(64)),
                createdAt: revision.createdAt - 1,
            }),
    );

    // leave it out, and refuse a file no image has
    const revisions = await space.revisions();
    const { image } = nth(before, 0);
    const describing = new OriginView(space).describe(
        image,
        "missing.js",
        async () => [],
        async () => revisions,
    );
    expect({ revisions, refused: await refusal(describing) }).toEqual({
        revisions: before,
        refused: ["NOT_FOUND", "VIEW_NOT_FOUND", "file 'missing.js' of the pages not found"],
    });
});

test("refuse a missing package once every installation served", async () => {
    // call a package no installation serves in a space that serves its own
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.simulation.idle();
    const space = await fixture.space;
    const missing = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f9");
    const { signal } = new AbortController();

    // expect a final refusal, as no installation left may serve it
    expect(await refusal(space.installation(missing, signal))).toEqual([
        "NOT_FOUND",
        "INSTALLATION_NOT_FOUND",
        `installation serving package '${missing}' in this space not found`,
    ]);
});

test("retry failed follower wake", async () => {
    // serve the space until startup commits settle, then fail one follower wake on a single commit
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.simulation.idle();
    const space = await fixture.space;
    const attempts: number[] = [];
    let succeededSequence: number | undefined;
    const originalWake = fixture.machine.wakeBehindFollowers.bind(fixture.machine);
    fixture.machine.wakeBehindFollowers = async (sourceSpaceId, sequence) => {
        if (sourceSpaceId === space.id) {
            attempts.push(sequence);
            if (attempts.length === 1) {
                throw new Error("temporary follower wake failure");
            }
            await originalWake(sourceSpaceId, sequence);
            succeededSequence = sequence;

            return;
        }
        await originalWake(sourceSpaceId, sequence);
    };

    // write one commit, let the first wake fail, and wait for backoff to retry without another commit
    const home = await readHome(fixture.database);
    await fixture.database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set({ name: "home-retry" })
            .where(eq(installation.table.id, home.id));
    });
    const committedSequence = (await fixture.database.log.position()).sequence;
    await fixture.simulation.until(async () => succeededSequence !== undefined);
    const captured = fixture.telemetry.take().map((entry) => entry.message);

    expect({
        attempts,
        succeededSequence,
        committedSequence,
        captured,
    }).toEqual({
        attempts: [committedSequence, committedSequence],
        succeededSequence: committedSequence,
        committedSequence,
        captured: ["temporary follower wake failure"],
    });
});
