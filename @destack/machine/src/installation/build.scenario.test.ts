import { Scope } from "@destack/sync";
import { Failure } from "@destack/error";
import { Commit, Identifier, schema, Digest, present } from "@destack/schema";
import { expect, test, refusal } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { TestDatabase } from "@destack/db/test";
import { Build, build, installationRevision, BuildSource } from "@destack/installation/object";
import {
    NOTES_RELEASE,
    fixtureBuild,
    fixtureSource,
    ids,
    insertInstallation,
    TestSpace,
} from "../test/index.ts";
import { fixtureGraph, TestBuildStore } from "@destack/build/test";
import { BuildOrigin, type BuildStore, RemoteBuildStore } from "@destack/build/store";
import { TEST_ORIGIN } from "@destack/object/test";
import { testHost } from "@destack/test/host";
import { principal } from "@destack/access";
import { BuildReader, BuildImage, BuildManifest } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/manifest";
import installationPackage, { PUSH_PATH } from "@destack/installation/package";
import { InstallationError } from "@destack/installation/error";
import { graph } from "@destack/package";

/** The builds the stress test records in one space, enough that a read per build shows. */
const STRESS_BUILDS = 2000;

/** The directories the stress test builds from, each a source of its own. */
const STRESS_SOURCES = 4;

test("retain builds by source", async () => {
    const fixture = await TestSpace.open();
    const { database } = fixture;
    const now = fixture.machine.clock.now();

    // record four builds of the root, one of another directory and a failed one, as retention reads them
    const record = async (directory: string, image: Digest | null, finishedAt: number) => {
        // build a commit per finish time
        const id = Identifier.create("build", fixture.environment);
        const commit = Commit.parse(String(finishedAt).padStart(40, "0"));
        const source = { ...fixtureSource(directory), commit };
        await database.transaction(
            async (transaction) =>
                await transaction.insert(build.table).values({
                    id,
                    scope: ids.space,
                    source,
                    key: Build.key({
                        source,
                        outputs: null,
                        version: null,
                        ...fixture.machine.toolchain,
                    }),
                    commit,
                    runnerScope: Scope.universe.id,
                    runnerId: fixture.machine.id,
                    outputs: ["bun"],
                    state: image === null ? "failed" : "succeeded",
                    image,
                    failure:
                        image === null ? Failure.http("INTERNAL_SERVER_ERROR", "failed") : null,
                    startedAt: finishedAt,
                    finishedAt,
                    createdAt: finishedAt,
                    updatedAt: finishedAt,
                }),
        );

        return id;
    };
    const oldest = await record(".", Digest.parse("a".repeat(64)), now - 4000);
    const dropped = await record(".", Digest.parse("b".repeat(64)), now - 3000);
    await record(".", Digest.parse("c".repeat(64)), now - 2000);
    await record(".", null, now - 1500);
    await record(".", Digest.parse("d".repeat(64)), now - 1000);
    await record("tools", Digest.parse("e".repeat(64)), now - 5000);

    // apply the oldest build in a revision, as the rows retention reads record it
    await insertInstallation(
        database,
        {
            id: ids.notes,
            scope: ids.space,
            packageId: ids.package,
            name: "notes",
            source: { kind: "release", version: "2026.9.0" },
            version: NOTES_RELEASE,
            installer: fixture.owner.subject,
        },
        now,
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(installationRevision.table).values({
                id: schema
                    .identifier("installation-revision")
                    .parse("installation-revision-01996ab0-0000-7000-8000-0000000000f1"),
                scope: ids.space,
                installationId: ids.notes,
                buildId: oldest,
                dependencies: [],
                states: {},
                release: import.meta.destack.package.version,
                declarations: Digest.parse("f".repeat(64)),
                generation: 1,
                bindings: [],
                requirements: [],
                digest: Digest.parse("f".repeat(64)),
                createdAt: now,
                updatedAt: now,
            }),
    );

    // retain two builds of each source
    const { retained, expired } = await Build.retention(database, 2);

    // retain the builds the retention keeps and Home's, and expire the dropped one
    expect([[...retained].toSorted(), expired]).toEqual([
        [
            Digest.parse("a".repeat(64)),
            Digest.parse("c".repeat(64)),
            Digest.parse("d".repeat(64)),
            fixture.images.home,
            Digest.parse("e".repeat(64)),
        ].toSorted(),
        [{ id: dropped, scope: ids.space }],
    ]);
});

test("decide retention in bulk", async () => {
    // record many builds of a few directories in one space, its machine stopped so no job reads beside
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.stop();
    const now = fixture.machine.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(build.table).values(
                Array.from({ length: STRESS_BUILDS }, (_, index) => {
                    // build a commit per build, of one of a few directories
                    const commit = Commit.parse(index.toString(16).padStart(40, "0"));
                    const directory = `directory-${String(index % STRESS_SOURCES)}`;
                    const source = { ...fixtureSource(directory), commit };

                    return {
                        id: Identifier.create("build", fixture.environment),
                        scope: ids.space,
                        source,
                        key: Build.key({
                            source,
                            outputs: null,
                            version: null,
                            ...fixture.machine.toolchain,
                        }),
                        commit,
                        runnerScope: Scope.universe.id,
                        runnerId: fixture.machine.id,
                        outputs: ["bun" as const],
                        state: "succeeded" as const,
                        image: Digest.parse(index.toString(16).padStart(64, "0")),
                        failure: null,
                        startedAt: now - index,
                        finishedAt: now - index,
                        createdAt: now - index,
                        updatedAt: now - index,
                    };
                }),
            ),
    );

    // retain two builds of each source, counting the statements
    const before = await Recording.read(fixture.simulation.telemetry);
    const { retained, expired } = await Build.retention(database, 2);
    const statements = (await Recording.read(fixture.simulation.telemetry))
        .since(before)
        .count(TestDatabase.statements(database));

    // retain the latest two of each source and expire the rest
    expect({
        retained: retained.size,
        expired: expired.length,
    }).toEqual({
        // the latest two of each source, and the build the stack's revision applies
        retained: 2 * STRESS_SOURCES + 1,
        expired: STRESS_BUILDS - 2 * STRESS_SOURCES,
    });

    // read the builds once and the applied ones at most once, as the connection may still hold them
    expect(statements).toBeLessThanOrEqual(2);
});

/** The output the builds compile. */
const OUTPUTS = ["bun"];

/** The commit a clean checkout is at. */
const COMMIT = Commit.parse("c".repeat(40));

/** The package the builds compile. */
const PACKAGE = { id: ids.package, name: "@example/library", version: "2026.9.0" };

/** Write a built package with one module, as a runner compiles it. */
function writeBuild(): Promise<BuildReader> {
    return MemoryBuild.write(
        new Map([["index.js", new TextEncoder().encode("export {};\n")]]),
        { role: "app", package: PACKAGE },
        testHost().crypto,
    );
}

/** List the digests of a build's referenced and stored files. */
async function digests(reader: BuildReader): Promise<string[]> {
    return [...reader.lists(), ...(await reader.files())].map((file) => file.digest);
}

/** Serve a machine with builds in its build store, the owner creating builds it runs. */
async function buildServer() {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const client = (caller: string) => fixture.as(caller).client(installationPackage);
    const create = () =>
        client(fixture.owner.id).build.create({
            spaceId: ids.space,
            source: fixtureSource(),
            outputs: OUTPUTS,
        });

    return {
        fixture,
        owner: client(fixture.owner.id),
        runner: client(fixture.machine.id),
        machine: fixture.as(fixture.machine.id),
        create,
    };
}

test("run builds on the runner", async () => {
    // create the fixture commit's build twice, then once more for its browser output alone
    const { fixture, owner, machine, create } = await buildServer();
    const created = await create();
    const again = await create();
    const browser = await owner.build.create({
        spaceId: ids.space,
        source: fixtureSource(),
        outputs: ["browser"],
    });
    const target = { spaceId: ids.space, id: created.id };
    const step = await fixture.compileStep(created.id);

    // push the build's files, manifest, image and graph into the space's builds, then complete
    const reader = await writeBuild();
    const root = await reader.digest();
    const expected = BuildImage.of(root);
    const imageDigest = await BuildImage.digest(expected, testHost().crypto);
    const graphs = await Promise.all(
        (await fixtureGraph(reader)).map(
            async (module) => (await graph.Module.file(module, testHost().crypto)).digest,
        ),
    );
    const objects = [
        ...new Set([...(await digests(reader)), root, imageDigest, ...graphs]),
    ].toSorted();
    const isShipped = await (
        await fixture.builds()
    ).has(objects.map((digest) => Digest.parse(digest)));
    const lacking = objects.filter((_digest, index) => isShipped[index] !== true);
    const uploaded = await fixture.storeBuild(machine, target, reader);
    const finished = await fixture.finished(created.id);
    const image = present(finished.image, "the stored image");

    // read the image and its root back from the build store
    const space = await fixture.builds();
    const stored = await space.image(image);
    const readBack = await space.contents(stored.root);

    // end the browser build's compile as its owner, then complete it as the runner with an image never pushed
    const ended = browser;
    const endedStep = await fixture.compileStep(ended.id);
    const ownerEnd = await refusal(
        fixture.endCompile(fixture.as(fixture.owner.id), ended.id, {
            method: "fail",
            failure: Failure.http("INTERNAL_SERVER_ERROR", "x"),
        }),
    );
    const unpushed = await fixture.endCompile(machine, ended.id, {
        method: "complete",
        output: { image: "a".repeat(64), outputs: OUTPUTS },
    });

    // fail a build of both outputs as its runner, then refuse cancelling it
    const failing = await owner.build.create({
        spaceId: ids.space,
        source: fixtureSource(),
        outputs: ["bun", "browser"],
    });
    const failure = Failure.http("UNPROCESSABLE_CONTENT", "the inspection failed");
    const failed = await fixture.endCompile(machine, failing.id, { method: "fail", failure });
    const cancelled = await refusal(
        owner.build.cancel({
            spaceId: ids.space,
            id: failing.id,
        }),
    );

    expect({
        reused: [again.id === created.id, browser.id === created.id],
        created: created.state,
        runner: step.runner,
        uploaded: [...uploaded].toSorted(),
        finished: [finished.state, finished.outputs, finished.commit, image],
        stored,
        read: [readBack.manifest, await readBack.files()],
        ownerEnd,
        unpushed: [unpushed.state, unpushed.failure],
        failed: [failed.state, failed.failure],
        cancelled,
    }).toEqual({
        // answer the live build to the second creation, and a new build to the Workers one
        reused: [true, false],
        created: "running",
        runner: principal.machine.reference(Scope.universe.id, fixture.machine.id),
        // upload the objects the space lacks, leaving out those its machine ships
        uploaded: lacking,
        finished: ["succeeded", OUTPUTS, fixtureSource().commit, imageDigest],
        stored: expected,
        read: [reader.manifest, await reader.files()],
        ownerEnd: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'job.end' is forbidden: user '${fixture.owner.subject.scope}/${fixture.owner.subject.id}' cannot end job '${ids.space}/${endedStep.id}'`,
        ],
        unpushed: [
            "failed",
            Failure.of(
                InstallationError.of(
                    "BUILD_NOT_FOUND",
                    `image '${"a".repeat(64)}' not found: it was not pushed to the space`,
                ),
            ),
        ],
        failed: ["failed", failure],
        cancelled: [
            "PRECONDITION_FAILED",
            "BUILD_BLOCKED",
            `cannot cancel build '${failing.id}': 'failed'`,
        ],
    });
});

/** Compose the refusal of a machine that runs no build of the space. */
function denial(id: string): readonly string[] {
    return [
        "FORBIDDEN",
        "PUSH_DENIED",
        `push of machine '${id}' is forbidden: runs no build of the space`,
    ];
}

test("accept builds from the runner of a running build", async () => {
    // start a build, and enroll a computer of another person
    const { fixture, machine, create } = await buildServer();
    const created = await create();
    await fixture.compileStep(created.id);
    const stranger = await fixture.universe.signIn("stranger@example.test");
    const enrolled = await fixture.universe.enroll(
        stranger,
        stranger.account,
        "http://stranger.test/",
    );
    const computer = await TestSpace.empty({ world: fixture, owner: stranger, machine: enrolled });

    // push an image as that computer, as the runner, and as the runner after the build
    await using store = await TestBuildStore.create(fixture.machine.environment);
    const root = await store.putIndexed(await writeBuild());
    const image = await store.putImage(BuildImage.of(root));
    const builds = await fixture.builds();
    const push = async (url: string, fetch: (request: Request) => Promise<Response>) => {
        const pushing = new RemoteBuildStore(`${url}${PUSH_PATH}/`, fetch);
        const pushed = await refusal(pushing.push(store, [image]));

        return { pushed, isStored: await builds.contains(image) };
    };
    const remote = await computer.machine.options(installationPackage, ids.space);
    const local = machine.endpoint(installationPackage);
    const other = await push(remote.url, remote.fetch);
    const running = await push(TEST_ORIGIN, local.fetch);
    const output = { image, outputs: OUTPUTS };
    await fixture.endCompile(machine, created.id, { method: "complete", output });
    await fixture.finished(created.id);
    const ended = await push(TEST_ORIGIN, local.fetch);

    // load what the space built from its own builds
    const partition = await fixture.space;
    const { id } = BuildManifest.package(await store.get(root));
    const loaded = await partition.pull(id, image);
    expect({ other, running, ended, loaded: loaded.root }).toEqual({
        other: { pushed: denial(enrolled.id), isStored: false },
        running: { pushed: "done", isStored: true },
        ended: { pushed: denial(fixture.machine.id), isStored: true },
        loaded: root,
    });
});

test("load a release from its forge", async () => {
    // publish a build, and store the same image with one more file in the space's own builds
    const { fixture } = await buildServer();
    const { crypto } = testHost();
    const reader = await fixtureBuild(PACKAGE.id, "2026.9.0", crypto);
    const image = await fixture.publish(reader);
    await using store = await TestBuildStore.create(fixture.machine.environment);
    const root = await store.putIndexed(reader);
    const same = await store.putImage(
        await BuildImage.hoisted(root, {}, (digest) => store.get(digest)),
    );
    const bytes = new TextEncoder().encode("a note");
    await store.attachBytes(same, [{ path: "note.txt", bytes, mediaType: "text/plain" }]);
    const partition = await fixture.space;
    const asked = { kind: "image", digest: image } as const;
    await partition.builds.pull(store, asked, "all", BuildOrigin.machine);

    // load it, which takes the forge's files alone
    const { id } = BuildManifest.package(reader.manifest);
    await partition.pull(id, image);
    const paths = async (builds: BuildStore) =>
        (await builds.attachments(image))
            .map((file) => file.path)
            .filter((path) => path === "note.txt");
    expect({
        same,
        own: await paths(partition.builds),
        machine: await paths(partition.machine.builds),
    }).toEqual({ same: image, own: ["note.txt"], machine: [] });
});

test("refuse a space without a runner", async () => {
    // serve the space on a machine running its commit builds, and on one running none
    const fixture = await TestSpace.open();
    const source = BuildSource.parse({
        kind: "commit",
        repository: "repository-01996ab0-0000-7000-8000-000000000071",
        commit: COMMIT,
        directory: ".",
    });
    const create = async (roles: readonly ("host" | "runner")[], commit: Commit) => {
        await fixture.restart({ roles });
        const owner = fixture.as(fixture.owner.subject).client(installationPackage);

        return owner.build.create({
            spaceId: ids.space,
            source: BuildSource.parse({ ...source, commit }),
            outputs: OUTPUTS,
        });
    };

    // place the compile on the serving machine, and refuse a commit's build without one
    const placed = await fixture.compileStep((await create(["host", "runner"], COMMIT)).id);
    const unplaced = await refusal(create(["host"], Commit.parse("d".repeat(40))));
    expect([placed.runner, unplaced]).toEqual([
        principal.machine.reference(Scope.universe.id, fixture.machine.id),
        ["PRECONDITION_FAILED", "RUNNER_BLOCKED", "cannot run the work: missing runner"],
    ]);
});
