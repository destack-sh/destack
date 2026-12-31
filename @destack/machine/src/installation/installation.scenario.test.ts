import {
    Installation,
    installation,
    installationRevision,
    PLANNED_CONDITION,
    PULLED_CONDITION,
} from "@destack/installation/object";
import { type ObjectReference, replicaKey, Scope, Subject } from "@destack/sync";
import { expect, refusal, test, vi } from "@destack/test";
import { eq, TABLE } from "@destack/db";
import { Identifier, present, Digest, schema } from "@destack/schema";
import { InstallationId, principal } from "@destack/access";
import { type InstallationSource, type InstanceOf, revision } from "@destack/object";
import { PackageId } from "@destack/package";

import { BuildManifest } from "@destack/package/manifest";
import * as object from "@destack/installation/object";
import {
    fixtureBuild,
    ids,
    insertRelease,
    insertInstallation,
    readInstalled,
    TestSpace,
    causeOf,
} from "../test/index.ts";
import { testHost } from "@destack/test/host";
import installationPackage from "@destack/installation/package";
import { channel } from "@destack/registry/object";
import { InstallationError } from "@destack/installation/error";
import { Space } from "../space/space.ts";

test("install as the owner", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.releaseRow(ids.package, "2026.9.0");
    const version = { source: { kind: "release", version: "2026.9.0" } } as const;
    const create = (user: string | Subject, name = "notes") =>
        fixture
            .as(user)
            .client(installationPackage)
            .installation.create({
                scope: ids.space,
                packageId: ids.package,
                ...version,
                name,
                trust: "untrusted",
            });

    // install the package as an unmanaged application under its name, rolled out from the start
    const created = await create(fixture.owner.id);
    const [installed] = await fixture.database
        .select()
        .from(installation.table)
        .where(eq(installation.table.id, created.id));
    const [rolled] = await fixture.database
        .select({ id: installation.table.id })
        .from(installation.table)
        .where(eq(installation.table.id, created.id));
    expect([
        installed?.managerInstallationId,
        installed?.name,
        installed?.packageId,
        installed?.status,
        rolled?.id,
    ]).toEqual([null, "notes", ids.package, "enabled", created.id]);

    // refuse a caller with no role in the space alike for a free and a taken name
    for (const name of ["tasks", "notes"]) {
        expect(
            await refusal(create(principal.user.reference(Scope.universe.id, "stranger"), name)),
        ).toEqual(["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${ids.space}' not found`]);
    }
});

test("uninstall an installation waiting for its channel", async () => {
    // install notes following a channel with no release, to leave it waiting
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const created = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "channel", channel: "beta" },
        trust: "untrusted",
    });
    await fixture.simulation.idle();
    const waiting = await readInstalled(fixture.database, created.id);

    // uninstall it, then read what is left of it
    await installer.installation.delete({ scope: ids.space, id: created.id });
    await fixture.simulation.idle();
    const left = await fixture.database
        .select({ id: installation.table.id })
        .from(installation.table)
        .where(eq(installation.table.id, created.id));

    // remove it, though its source never resolved
    expect([causeOf(installation, waiting).reason, left]).toEqual(["WaitingForChannel", []]);
});

test("refuse to open an installation waiting for a release", async () => {
    // install notes following beta, which has no release
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const created = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "channel", channel: "beta" },
        trust: "untrusted",
    });
    await fixture.simulation.idle();

    // open its main view
    const opened = installer.installation.open({
        scope: ids.space,
        id: created.id,
        path: "/",
        requested: [],
    });

    // expect a refusal at once with its cause
    await expect(opened).rejects.toMatchObject({
        reason: "RELEASE_UNAVAILABLE",
        message: "installation 'notes' is unavailable: waiting for a release on channel 'beta'",
        retryAfter: undefined,
    });

    // accept page telemetry for the installation even while it waits for a release
    const origin = "http://notes--space--example.localhost";
    const exported = await fixture.machine.serve(
        new Request(`${origin}/.destack/telemetry/v1/traces`, {
            method: "POST",
            headers: { "content-type": "application/json", origin },
            body: JSON.stringify({ resourceSpans: [] }),
        }),
    );
    expect(exported.status).toBe(200);
});

test("wait out an install before opening an installation", async () => {
    // publish notes, then install it and open its main view before it deploys
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.publish(await fixtureBuild(ids.package, "2026.12.1", fixture.environment.crypto));
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const created = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    const opening = installer.installation
        .open({ scope: ids.space, id: created.id, path: "/", requested: [] })
        .then(
            () => undefined,
            (error: unknown) => schema.looseObject({ reason: schema.string() }).parse(error).reason,
        );

    // let it deploy, then wait the asked second
    await fixture.simulation.idle();
    await fixture.simulation.jump(fixture.simulation.clock.now() + 1000);
    const settled = await opening;

    // expect the open to read the deployed build, which has no main view
    expect(settled).toBe("VIEW_NOT_FOUND");
});

test("deploy each release its channel moves to", async () => {
    // install notes following latest, approving each plan it waits on
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const publish = async (version: string) =>
        await fixture.publish(await fixtureBuild(ids.package, version, fixture.environment.crypto));
    const approve = async (id: Identifier<"installation">) => {
        await fixture.approve(id);

        // read the release it targets and the image its deploy applied
        const installed = await readInstalled(fixture.database, id);
        const [targeted] = await fixture.database
            .select({ release: installationRevision.table.release })
            .from(installationRevision.table)
            .where(eq(installationRevision.table.id, present(installed.desired, "the target").id));

        return { release: targeted?.release, image: installed.inputs?.image.digest };
    };
    await publish("2026.12.1");
    const created = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    await approve(created.id);

    // publish the next release, to move latest to it
    const next = await publish("2026.12.2");
    const applied = await approve(created.id);

    // leave it waiting for a state only this release needs, then publish the last release
    const { conditions, generation } = await readInstalled(fixture.database, created.id);
    const state = { table: "destack__installation__database_state", condition: { state: "none" } };
    const deployed = {
        status: "unknown" as const,
        reason: "WaitingForResources",
        message: "waiting for database-state to be ready",
        observedGeneration: generation,
        changedAt: fixture.environment.clock.now(),
    };
    await fixture.database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set({ conditions: { ...conditions, deployed }, waits: [state] })
            .where(eq(installation.table.id, created.id));
    });
    const last = await publish("2026.12.3");
    const moved = await approve(created.id);

    expect([applied, moved]).toEqual([
        { release: "2026.12.2", image: next },
        { release: "2026.12.3", image: last },
    ]);
});

/** An engine older than the fixtures' releases need. */
const ENGINE = "2026.1.0";

/** Publish a version of notes that runs on a range of engines. */
async function publishNotes(
    fixture: TestSpace,
    version: string,
    destack: string,
): Promise<ObjectReference> {
    const { crypto } = fixture.environment;
    await fixture.publish(
        await fixtureBuild(ids.package, version, crypto, "@example/notes", { destack }),
    );

    return await fixture.releaseRow(ids.package, version);
}

/** Install notes from a source as the owner. */
async function installNotes(
    fixture: TestSpace,
    source: InstallationSource,
): Promise<Identifier<"installation">> {
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const { id } = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source,
        trust: "untrusted",
    });

    return id;
}

/** Read an approved installation's release, condition and wait. */
async function readPlan(
    fixture: TestSpace,
    id: Identifier<"installation">,
    condition: typeof PLANNED_CONDITION | typeof PULLED_CONDITION = PLANNED_CONDITION,
) {
    await fixture.approve(id);
    const installed = await readInstalled(fixture.database, id);
    const { reason, message } = present(installed.conditions[condition], `its ${condition}`);

    return {
        release: installed.version?.id,
        planned: [reason, message],
        waiting: causeOf(installation, installed).reason,
    };
}

test("stay on a release until the engine runs the next one", async () => {
    // follow latest on an engine that runs its release
    const fixture = await TestSpace.open();
    await fixture.serve();
    const first = await publishNotes(fixture, "2026.12.1", ">=2026.1.0");
    const id = await installNotes(fixture, { kind: "channel", channel: "latest" });
    const running = await readPlan(fixture, id);

    // publish the next release on an older engine
    await fixture.restart({ destack: ENGINE });
    const next = await publishNotes(fixture, "2026.12.2", ">=2026.1.0");
    const staying = await readPlan(fixture, id);

    // update the engine
    await fixture.restart({ destack: import.meta.destack.package.version });
    const updated = await readPlan(fixture, id);

    const needed = ["WaitingForEngine", `release '2026.12.2' does not run on Destack '${ENGINE}'`];
    expect({ running, staying, updated }).toEqual({
        running: { release: first.id, planned: ["Synced", ""], waiting: null },
        staying: { release: first.id, planned: needed, waiting: null },
        updated: { release: next.id, planned: ["Synced", ""], waiting: null },
    });
});

test("follow a public channel at the universe", async () => {
    // follow latest of an unlisted package
    const fixture = await TestSpace.open();
    await fixture.serve();
    const first = await publishNotes(fixture, "2026.12.1", ">=2026.1.0");
    const id = await installNotes(fixture, { kind: "channel", channel: "latest" });
    const read = async () => {
        const { release } = await readPlan(fixture, id);
        const rows = await fixture.database
            .select({ scope: replicaKey.scope })
            .from(replicaKey)
            .where(eq(replicaKey.table, channel.table[TABLE].sqlName));

        return { release, scopes: rows.map((row) => row.scope) };
    };
    const unlisted = await read();

    // make it public, then publish its next release
    await fixture.visibility(ids.package, "public");
    const listed = await read();
    const next = await publishNotes(fixture, "2026.12.2", ">=2026.1.0");
    const moved = await read();

    // make it unlisted again
    await fixture.visibility(ids.package, "unlisted");
    const withdrawn = await read();

    // expect the channel from the universe while public, and from the publisher otherwise
    expect({ unlisted, listed, moved, withdrawn }).toEqual({
        unlisted: { release: first.id, scopes: [first.scope] },
        listed: { release: first.id, scopes: [Scope.universe.id] },
        moved: { release: next.id, scopes: [Scope.universe.id] },
        withdrawn: { release: next.id, scopes: [first.scope] },
    });
});

test("serve a release until the engine runs the one pinned next", async () => {
    // run a pinned release, then pin the next on an older engine
    const fixture = await TestSpace.open();
    await fixture.serve();
    await publishNotes(fixture, "2026.12.1", ">=2026.1.0");
    const next = await publishNotes(fixture, "2026.12.2", ">=2026.1.0");
    const id = await installNotes(fixture, { kind: "release", version: "2026.12.1" });
    await readPlan(fixture, id);
    const before = await readInstalled(fixture.database, id);
    await fixture.restart({ destack: ENGINE });
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const source = { kind: "release", version: "2026.12.2" } as const;
    await installer.installation.update({ scope: ids.space, id, source });
    const waiting = await readPlan(fixture, id, PULLED_CONDITION);
    const during = await readInstalled(fixture.database, id);

    // update the engine
    await fixture.restart({ destack: import.meta.destack.package.version });
    const updated = await readPlan(fixture, id);

    const needed = ["WaitingForEngine", `release '2026.12.2' does not run on Destack '${ENGINE}'`];
    expect({ waiting, current: during.current, updated }).toEqual({
        waiting: { release: undefined, planned: needed, waiting: "WaitingForEngine" },
        current: present(before.current, "the revision it serves"),
        updated: { release: next.id, planned: ["Synced", ""], waiting: null },
    });
});

test("wait for an engine that runs a pinned release", async () => {
    // pin a release the engine does not run
    const fixture = await TestSpace.open({ destack: ENGINE });
    await fixture.serve();
    const pinned = await publishNotes(fixture, "2026.12.1", ">=2026.1.0");
    const id = await installNotes(fixture, { kind: "release", version: "2026.12.1" });
    const waiting = await readPlan(fixture, id, PULLED_CONDITION);

    // update the engine
    await fixture.restart({ destack: import.meta.destack.package.version });
    const updated = await readPlan(fixture, id);

    const needed = ["WaitingForEngine", `release '2026.12.1' does not run on Destack '${ENGINE}'`];
    expect({ waiting, updated }).toEqual({
        waiting: { release: undefined, planned: needed, waiting: "WaitingForEngine" },
        updated: { release: pinned.id, planned: ["Synced", ""], waiting: null },
    });
});

test("wait for the release of a shipped installation moved to a channel", async () => {
    // move the space's shipped Home to a channel with no release
    const fixture = await TestSpace.open();
    await fixture.serve();
    const [home] = await fixture.database
        .select({ id: installation.table.id, revision: installation.table.revision })
        .from(installation.table)
        .where(eq(installation.table.name, "home"));
    const shipped = present(home, "the shipped Home");
    await fixture
        .as(fixture.owner.subject)
        .client(installationPackage)
        .installation.update({
            scope: ids.space,
            id: shipped.id,
            revision: shipped.revision,
            source: { kind: "channel", channel: "latest" },
        });
    await fixture.simulation.idle();
    const moved = await readInstalled(fixture.database, shipped.id);

    // report the wait for the channel from the resolve and the deploy pass alike
    expect([moved.version, causeOf(installation, moved)]).toEqual([
        null,
        { reason: "WaitingForChannel", message: "waiting for a release on channel 'latest'" },
    ]);
});

test("answer ready while an installation waits", async () => {
    // install notes following a channel with no release, to leave them waiting
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const created = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "channel", channel: "beta" },
        trust: "untrusted",
    });
    await fixture.simulation.idle();

    // read readiness while the notes wait and once they leave
    const read = async () => {
        const answered = present(
            await fixture.machine.probe(new Request("http://127.0.0.1/readyz")),
            "the answer to /readyz",
        );

        return [answered.status, await answered.text()];
    };
    const waiting = await read();
    await installer.installation.delete({ scope: ids.space, id: created.id });
    await fixture.simulation.idle();
    const left = await read();

    // stay ready throughout
    expect({ waiting, left }).toEqual({ waiting: [200, "ok\n"], left: [200, "ok\n"] });
});

test("record a person's update as its submitter", async () => {
    // publish two releases of notes
    const fixture = await TestSpace.open();
    await fixture.serve();
    for (const version of ["2026.9.0", "2026.9.1"]) {
        await fixture.publish(await fixtureBuild(ids.package, version, fixture.environment.crypto));
        await fixture.releaseRow(ids.package, version);
    }

    // install the first as the owner
    const owner = fixture.as(fixture.owner.subject).client(installationPackage);
    const created = await owner.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "release", version: "2026.9.0" },
        trust: "untrusted",
    });
    await fixture.simulation.idle();
    const installed = await owner.installation.get({ scope: ids.space, id: created.id });

    // update it to the second as the owner
    await owner.installation.update({
        scope: ids.space,
        id: created.id,
        revision: installed.revision,
        source: { kind: "release", version: "2026.9.1" },
    });
    await fixture.simulation.idle();
    const updated = await owner.installation.get({ scope: ids.space, id: created.id });

    // record no submitter at its creation, and the owner once the owner updates it
    expect([installed.submittedBy, updated.submittedBy]).toEqual([
        null,
        Subject.object(fixture.owner.subject),
    ]);
});

test("record the history of an installation", async () => {
    // install notes, suspend it and remove it as the owner
    const { crypto } = testHost();
    const packageId = PackageId.parse("package-01a2c970-0000-7000-8000-000000000001");
    const built = await fixtureBuild(packageId, "2026.9.0", crypto);
    const fixture = await TestSpace.open({ builtins: [built] });
    await fixture.serve();
    const version = "2026.9.0";
    await fixture.publish(await fixtureBuild(ids.package, version, fixture.environment.crypto));
    await fixture.releaseRow(ids.package, version);
    const owner = fixture.as(fixture.owner.subject).client(installationPackage);
    const { id } = await owner.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "release", version },
        trust: "untrusted",
    });
    await fixture.simulation.idle();
    await owner.installation.update({ scope: ids.space, id, status: "suspended" });
    await fixture.simulation.idle();
    await owner.installation.delete({ scope: ids.space, id });
    await fixture.simulation.idle();

    // install and suspend one of the machine's own, which records nothing
    const own = await fixture.install(built);
    await owner.installation.update({ scope: ids.space, id: own, status: "suspended" });
    await fixture.simulation.idle();

    // read its history without the row, its controllers' statuses left out
    const created = [
        "compute",
        "kind",
        "name",
        "packageId",
        "reclaim",
        "source",
        "status",
        "trust",
    ];
    const revisions = await fixture.database
        .snapshot()
        .read(revision.table)
        .findMany({
            where: { parent: { type: "installation", id: { in: [id, own] } } },
            orderBy: { startedAt: "asc", id: "asc" },
        });
    expect(
        revisions.map((each) => [
            each.caller.type,
            each.kind,
            each.removedAt !== null,
            Object.keys(each.fields).toSorted(),
        ]),
    ).toEqual([
        ["user", "create", true, created],
        ["space", "update", true, ["desired"]],
        ["user", "update", true, ["status"]],
        ["user", "update", true, ["deletedAt", "desired", ...created].toSorted()],
    ]);
});

test("list enabled installations", async () => {
    // add an enabled, a suspended and a deleting installation that follow a revision each, a moment after the stack
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.simulation.jump(fixture.simulation.clock.now() + 1);
    const now = fixture.machine.clock.now();
    const keep = async (
        name: string,
        state: { readonly status?: "suspended"; readonly deletedAt?: number },
    ) => {
        const id = Identifier.create("installation", fixture.environment);
        const revisionId = Identifier.create("installation-revision", fixture.environment);
        await insertInstallation(
            database,
            {
                id,
                scope: ids.space,
                packageId: Identifier.create("package", fixture.environment),
                name,
                source: { kind: "distribution" },
                version: undefined,
                installer: fixture.owner.subject,
            },
            now,
        );
        const release = {
            package: ids.package,
            version: "2026.9.0",
            image: Digest.parse("e".repeat(64)),
        };
        const pulled = await insertRelease(database, ids.space, release, [], fixture.machine);
        await database.transaction(
            async (transaction) =>
                await transaction.insert(installationRevision.table).values({
                    id: revisionId,
                    scope: ids.space,
                    installationId: id,
                    buildId: pulled.id,
                    dependencies: [],
                    states: {},
                    release: release.version,
                    declarations: Digest.parse("e".repeat(64)),
                    generation: 1,
                    bindings: [],
                    requirements: [],
                    digest: Digest.parse("e".repeat(64)),
                    createdAt: now,
                    updatedAt: now,
                }),
        );
        const { status, deletedAt } = state;
        await database.transaction(async (transaction) => {
            await transaction
                .update(installation.table)
                .set({ desiredId: revisionId })
                .where(eq(installation.table.id, id));
            const changed = {
                ...(status === undefined ? {} : { status }),
                ...(deletedAt === undefined ? {} : { deletedAt }),
            };
            if (Object.keys(changed).length > 0) {
                await transaction
                    .update(installation.table)
                    .set(changed)
                    .where(eq(installation.table.id, id));
            }
        });
    };
    await keep("notes", {});
    await keep("tasks", { status: "suspended" });
    await keep("board", { deletedAt: now });

    // open only the enabled one by its name, and list it with the space's Home
    const launchable = async (name: string) =>
        (await Installation.find(database, ids.space, name, "launchable"))?.name;
    const listed = await Installation.list(database, ids.space, "launchable");
    expect([
        await launchable("notes"),
        await launchable("tasks"),
        await launchable("board"),
        listed.map((entry) => entry.name),
    ]).toEqual(["notes", undefined, undefined, ["home", "notes"]]);
});

test("roll an installation back", async () => {
    // install notes as the owner following each release in turn
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    let installed: InstanceOf<typeof object.installation> | undefined;
    const install = async (version: string) => {
        // publish the release and run it
        await fixture.publish(await fixtureBuild(ids.package, version, fixture.environment.crypto));
        await fixture.releaseRow(ids.package, version);
        const row = { source: { kind: "release", version } } as const;
        installed =
            installed === undefined
                ? await installer.installation.create({
                      scope: ids.space,
                      packageId: ids.package,
                      name: "notes",
                      ...row,
                      trust: "untrusted",
                  })
                : await installer.installation.update({
                      scope: ids.space,
                      id: installed.id,
                      revision: (
                          await installer.installation.get({ scope: ids.space, id: installed.id })
                      ).revision,
                      ...row,
                  });
        await fixture.simulation.idle();
        const { id } = installed;

        // approve the plan its release waits on
        await fixture.approve(id);

        return {
            id,
            revisionId: present(
                (await readInstalled(fixture.database, id)).desired,
                `the target of ${id}`,
            ).id,
        };
    };
    const buildOf = async (id: Identifier<"installation-revision"> | null) =>
        (
            await fixture.database
                .select({ buildId: installationRevision.table.buildId })
                .from(installationRevision.table)
                .where(eq(installationRevision.table.id, present(id, "the revision")))
        )[0]?.buildId;

    // follow an earlier revision's build to roll back
    const rollBack = async (
        id: Identifier<"installation">,
        revisionId: Identifier<"installation-revision"> | null,
    ) => {
        const built = present(await buildOf(revisionId), "the revision's build");
        const current = await installer.installation.get({ scope: ids.space, id });
        await installer.installation.update({
            scope: ids.space,
            id,
            revision: current.revision,
            source: { kind: "build", build: built },
        });
        await fixture.simulation.idle();

        return await buildOf(
            present((await readInstalled(fixture.database, id)).desired, `the target of ${id}`).id,
        );
    };

    // apply three releases, then roll back to the second
    const first = await install("2026.9.0");
    const second = await install("2026.9.1");
    await install("2026.9.2");
    const back = await rollBack(first.id, second.revisionId);
    const [repinned] = await fixture.database
        .select({ versionType: installation.table.versionType })
        .from(installation.table)
        .where(eq(installation.table.id, first.id));
    const { versionType } = present(repinned, "the installation");

    // follow the first release again, then roll back to the second again
    await install("2026.9.0");
    const reused = await rollBack(first.id, second.revisionId);

    // target a revision of the second release's build both times, following that build
    const built = await buildOf(second.revisionId);
    expect({ back, versionType, reused }).toEqual({
        back: built,
        versionType: "build",
        reused: built,
    });
});

test("identify declared installations", async () => {
    // install notes in the platform's eu home through its stack
    const home = await TestSpace.platform();
    await home.serve();
    const reader = await fixtureBuild(ids.package, "2026.9.0", home.environment.crypto);
    const installed = await home.install(reader);
    await home.simulation.idle();

    // derive the identifier its stack declares it by
    const { name } = BuildManifest.package(reader.manifest);
    const declared = await InstallationId.of(
        { id: home.id },
        name.slice(name.lastIndexOf("/") + 1),
        home.environment.crypto,
    );
    expect(installed).toEqual(declared);
});

test("create a second installation while a download hangs", async () => {
    // publish releases of two packages
    const fixture = await TestSpace.open();
    await fixture.serve();
    const firstImage = await fixture.publish(
        await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto),
    );
    const secondImage = await fixture.publish(
        await fixtureBuild(
            ids.homePackage,
            "2026.9.0",
            fixture.environment.crypto,
            "@example/tasks",
        ),
    );

    // hold the first release's pull until the second installation is created
    const served = await fixture.space;
    const pull = served.pull.bind(served);
    const reached = Promise.withResolvers<void>();
    const stalled = Promise.withResolvers<void>();
    served.pull = async (packageId, image, has) => {
        if (image === firstImage) {
            reached.resolve();
            await stalled.promise;
        }

        return await pull(packageId, image, has);
    };

    // start installing the first package and wait until its download hangs
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const first = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "first",
        source: { kind: "release", version: "2026.9.0" },
        trust: "untrusted",
    });
    let createdSecondName: string;
    let secondId: Identifier<"installation">;
    try {
        await fixture.simulation.wait(reached.promise);

        // install the second package while the first download is still hanging
        const second = await installer.installation.create({
            scope: ids.space,
            packageId: ids.homePackage,
            name: "second",
            source: { kind: "release", version: "2026.9.0" },
            trust: "untrusted",
        });
        secondId = second.id;
        createdSecondName = (await installer.installation.get({ scope: ids.space, id: second.id }))
            .name;
    } finally {
        stalled.resolve();
    }

    // verify both installations plan their releases once the first download resumes
    await fixture.simulation.idle();
    const [firstInstalled, secondInstalled] = await Promise.all([
        readInstalled(fixture.database, first.id),
        readInstalled(fixture.database, secondId),
    ]);
    expect({
        secondName: createdSecondName,
        firstDesired: firstInstalled.desired !== null,
        secondDesired: secondInstalled.desired !== null,
        isDistinct: firstImage !== secondImage,
    }).toEqual({
        secondName: "second",
        firstDesired: true,
        secondDesired: true,
        isDistinct: true,
    });
});

test("serve a second installation while a download hangs", async () => {
    // publish releases of two packages
    const fixture = await TestSpace.open();
    await fixture.serve();
    const firstImage = await fixture.publish(
        await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto),
    );
    await fixture.publish(
        await fixtureBuild(
            ids.homePackage,
            "2026.9.0",
            fixture.environment.crypto,
            "@example/tasks",
        ),
    );

    // hold the first release's pull until the second installation is served
    const served = await fixture.space;
    const pull = served.pull.bind(served);
    const reached = Promise.withResolvers<void>();
    const stalled = Promise.withResolvers<void>();
    served.pull = async (packageId, image, has) => {
        if (image === firstImage) {
            reached.resolve();
            await stalled.promise;
        }

        return await pull(packageId, image, has);
    };

    // install the first package and wait until its download hangs
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    const first = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "first",
        source: { kind: "release", version: "2026.9.0" },
        trust: "untrusted",
    });
    let secondId: Identifier<"installation">;
    let isSecondServedWhileFirstHangs = false;
    let isFirstStillPending = false;
    try {
        await fixture.simulation.wait(reached.promise);

        // install the second package and wait for it to be served while the first still hangs
        const second = await installer.installation.create({
            scope: ids.space,
            packageId: ids.homePackage,
            name: "second",
            source: { kind: "release", version: "2026.9.0" },
            trust: "untrusted",
        });
        secondId = second.id;
        await fixture.simulation.until(async () => {
            const row = await readInstalled(fixture.database, secondId);

            return row.current !== null && installation.progress(row) === "current";
        });
        const [firstWhileHanging, secondWhileHanging] = await Promise.all([
            readInstalled(fixture.database, first.id),
            readInstalled(fixture.database, secondId),
        ]);
        isSecondServedWhileFirstHangs =
            secondWhileHanging.current !== null &&
            installation.progress(secondWhileHanging) === "current";
        isFirstStillPending = firstWhileHanging.desired === null;
    } finally {
        stalled.resolve();
    }

    // verify the first installation converges too once its download finishes
    await fixture.simulation.idle();
    const firstAfter = await readInstalled(fixture.database, first.id);
    expect({
        isSecondServedWhileFirstHangs,
        isFirstStillPending,
        isFirstServedAfter:
            firstAfter.current !== null && installation.progress(firstAfter) === "current",
    }).toEqual({
        isSecondServedWhileFirstHangs: true,
        isFirstStillPending: true,
        isFirstServedAfter: true,
    });
});

test("read each release from the registry once per reconciliation pass", async () => {
    // publish one release of notes
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.publish(await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto));

    // count release.get calls sent by the machine during reconciliation
    let releaseGets = 0;
    const send = fixture.machine.send.bind(fixture.machine);
    fixture.machine.send = async (request) => {
        const { pathname } = new URL(request.url);
        if (request.method === "GET" && /\/releases\/release-[^/]+$/u.test(pathname)) {
            releaseGets += 1;
        }

        return await send(request);
    };

    // install notes and reconcile it in one pass
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "release", version: "2026.9.0" },
        trust: "untrusted",
    });
    await fixture.simulation.idle();

    expect(releaseGets).toBe(1);
});

test("start and plan a channel installation while the registry does not answer", async () => {
    // install notes on latest so its channel and release rows are replicated locally
    const fixture = await TestSpace.open();
    await fixture.serve();
    await publishNotes(fixture, "2026.12.1", ">=2026.1.0");
    const id = await installNotes(fixture, { kind: "channel", channel: "latest" });
    await fixture.approve(id);

    // restart the machine with registry release reads failing
    await fixture.start({});
    let releaseGets = 0;
    const send = fixture.machine.send.bind(fixture.machine);
    fixture.machine.send = async (request) => {
        const { pathname } = new URL(request.url);
        if (request.method === "GET" && /\/releases\/release-[^/]+$/u.test(pathname)) {
            releaseGets += 1;
            throw new Error("registry release read refused");
        }

        return await send(request);
    };

    // serve the restarted space and re-plan the installation without contacting the registry
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    await installer.installation.update({ scope: ids.space, id, trust: "trusted" });
    await fixture.approve(id);
    const installed = await readInstalled(fixture.database, id);

    expect({
        releaseGets,
        trust: installed.trust,
        isCurrent: installed.current !== null && installation.progress(installed) === "current",
    }).toEqual({
        releaseGets: 0,
        trust: "trusted",
        isCurrent: true,
    });
});

test("serve an installed release after its image is removed", async () => {
    // install notes on latest so its build row and pulled condition are already recorded
    const fixture = await TestSpace.open();
    await fixture.serve();
    await publishNotes(fixture, "2026.12.1", ">=2026.1.0");
    const id = await installNotes(fixture, { kind: "channel", channel: "latest" });
    await fixture.approve(id);

    // restart the space while the installed release's image is absent from this machine until pulled
    const before = (await fixture.installed()).find((entry) => entry.installation.id === id);
    const image = present(before, "the served installation before eviction").image;
    await fixture.start({});
    let isMissing = true;
    let pullCount = 0;
    // oxlint-disable-next-line typescript/unbound-method -- the spy delegates to the prototype method
    const { isLoadable, pull } = Space.prototype;
    using checking = vi.spyOn(Space.prototype, "isLoadable").mockImplementation(async function (
        this: Space,
        digest,
    ) {
        if (isMissing && digest === image) {
            return false;
        }

        return await isLoadable.call(this, digest);
    });
    using pulling = vi.spyOn(Space.prototype, "pull").mockImplementation(async function (
        this: Space,
        packageId,
        digest,
        has,
    ) {
        if (digest === image) {
            isMissing = false;
            pullCount += 1;
        }

        return await pull.call(this, packageId, digest, has);
    });
    void checking;
    void pulling;

    // start the space and expect pull to download the missing image and wake reconcile to serve it
    await fixture.serve();
    const installed = await readInstalled(fixture.database, id);
    const served = await fixture.installed();

    expect({
        isMissing,
        isPulled: pullCount >= 1,
        isCurrent: installed.current !== null && installation.progress(installed) === "current",
        isServed: served.some((entry) => entry.installation.id === id),
    }).toEqual({
        isMissing: false,
        isPulled: true,
        isCurrent: true,
        isServed: true,
    });
});

test("download a refused release again", async () => {
    // publish notes while the first download attempt is refused by the forge
    const fixture = await TestSpace.open();
    await fixture.serve();
    await publishNotes(fixture, "2026.12.1", ">=2026.1.0");
    let isRefusing = true;
    // oxlint-disable-next-line typescript/unbound-method -- the spy delegates to the prototype method
    const { pull } = Space.prototype;
    using refusing = vi.spyOn(Space.prototype, "pull").mockImplementation(async function (
        this: Space,
        packageId,
        digest,
        has,
    ) {
        if (isRefusing && packageId === ids.package) {
            throw InstallationError.of(
                "INSTALLATION_BLOCKED",
                "cannot pull release '2026.12.1': registry refused the release image",
            );
        }

        return await pull.call(this, packageId, digest, has);
    });
    void refusing;

    // install notes and expect a failed pulled condition with the refusal reason
    const id = await installNotes(fixture, { kind: "release", version: "2026.12.1" });
    await fixture.simulation.idle();
    const failed = await readInstalled(fixture.database, id);
    const failedCondition = failed.conditions[PULLED_CONDITION];

    // let the registry answer again and press reconcile as the owner
    isRefusing = false;
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    await installer.installation.reconcile({ scope: ids.space, id });
    await fixture.approve(id);
    const recovered = await readInstalled(fixture.database, id);
    const served = await fixture.installed();

    expect({
        failedProgress: installation.progress(failed),
        failedStatus: failedCondition?.status,
        failedReason: failedCondition?.reason,
        isRecovered: recovered.current !== null && installation.progress(recovered) === "current",
        isServed: served.some((entry) => entry.installation.id === id),
    }).toEqual({
        failedProgress: "failed",
        failedStatus: "false",
        failedReason: "INSTALLATION_BLOCKED",
        isRecovered: true,
        isServed: true,
    });
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "INSTALLATION_BLOCKED",
            "cannot pull release '2026.12.1': registry refused the release image",
        ],
    ]);
});
