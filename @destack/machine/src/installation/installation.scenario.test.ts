import {
    Installation,
    installation,
    installationRevision,
    SERVE_CONDITION,
} from "@destack/installation/object";
import { LASTING_FAILURE_ATTEMPTS, LASTING_FAILURE_MILLISECONDS } from "@destack/environment";
import { Plan } from "@destack/resource";
import { RequestId, Scope, Subject } from "@destack/sync";
import { testBuild, testIdentity } from "@destack/object/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { eq, TABLE } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { Identifier, present, Digest, nth, schema } from "@destack/schema";
import { InstallationId, principal, accessRelationship } from "@destack/access";
import { space } from "@destack/account/object";
import {
    defineObject,
    definePackage,
    field,
    type InstanceOf,
    PACKAGE_KIND,
    PACKAGE_EXPORT,
    Package,
    InstallationMount,
    PackageMount,
} from "@destack/object";
import { describePackage } from "@destack/object/inspect";
import { implementPackage } from "@destack/object/server";
import { MemoryBuild } from "@destack/package/manifest";
import { PackageVersion } from "@destack/package";
import { defineBucket } from "@destack/bucket";
import { describeBucket } from "@destack/bucket/inspect";
import { testHost } from "@destack/test/host";
import { BuildManifest } from "@destack/package/manifest";
import * as object from "@destack/installation/object";
import {
    fixtureBuild,
    ids,
    insertRelease,
    insertInstallation,
    readInstalled,
    TestSpace,
    TestPackage,
    VAULT,
    causeOf,
} from "../test/index.ts";
import installationPackage from "@destack/installation/package";
import { ObjectCollection, ObjectRemote } from "@destack/object/client";
import settingPackage from "@destack/setting/package";
import * as settingObject from "@destack/setting/object";
import { TestComputer, TestDistribution } from "../computer/test/index.ts";
import { journalHome } from "../scenario/index.ts";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";

/** The board package, linked into the machine, its cards referred to by other linked packages. */
const BOARD = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e3",
    name: "@example/board",
    version: "2026.9.0",
});

/** The pins package, linked into the machine, its pins referring to the board's cards. */
const PINS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e4",
    name: "@example/pins",
    version: "2026.9.0",
});

/** A card on the board. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { title: field.string(schema.string().min(1)) },
        access: { permissions: ["read"] },
    },
    (method) => ({ get: method.get() }),
    { package: BOARD },
);

/** A pin on one of the board's cards. */
const pin = defineObject(
    {
        name: "pin",
        plural: "pins",
        title: t`${plural(argument("count"), { one: "pin", other: "pins" })}`,
        scope: space,
        fields: { card: field.reference(card) },
        access: { permissions: ["read"] },
    },
    (method) => ({ get: method.get() }),
    { package: PINS },
);

/** The board's handle, serving its cards. */
const boardPackage = definePackage({ ...testIdentity, objects: [card] }, { package: BOARD });

/** The pins' handle, granted nothing of the board. */
const pinsPackage = definePackage({ ...testIdentity, objects: [pin] }, { package: PINS });

/** The pins' handle granted to read the space's cards, waiting for a space serving the board. */
const grantedPinsPackage = definePackage(
    {
        ...testIdentity,
        objects: [pin],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: { space: { space: [card.permission("read")] } },
            },
        ],
    },
    { package: PINS },
);

/** Open a space whose machine links the board and a pins handle, serving neither yet. */
async function openLinked(pins: typeof pinsPackage | typeof grantedPinsPackage) {
    // build both packages and run their servers in process
    const builds = {
        board: await testBuild(boardPackage, testHost().crypto),
        pins: await testBuild(pins, testHost().crypto),
    };
    const fixture = await TestSpace.open({
        servers: [
            implementPackage(boardPackage, { objects: [card] }),
            implementPackage(pins, { objects: [pin] }),
        ],
        builtins: [builds.board, builds.pins],
    });
    await fixture.serve();

    return { fixture, builds };
}

/** Read an installation's status, its rollout's revisions, and how its served package looks. */
async function readRolled(fixture: TestSpace, id: Identifier<"installation">) {
    // read the installation with its rollout
    const rolled = await readInstalled(fixture.database, id);
    const { reason, message } = causeOf(installation, rolled);

    return {
        status: [installation.progress(rolled), reason, message],
        target: present(rolled.desired?.id, "the desired revision"),
        applied: object.Installation.isApplied(rolled) ? (rolled.desired?.id ?? null) : null,
        served: rolled.current?.id ?? null,
        presented: [rolled.title, rolled.icon, rolled.view],
    };
}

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

    // expect a refusal at once with its cause, as waiting does not end it
    await expect(opened).rejects.toMatchObject({
        reason: "RELEASE_UNAVAILABLE",
        message: "installation 'notes' is unavailable: waiting for a release on channel 'beta'",
        retryAfter: undefined,
    });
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

    // let it deploy, then wait the second the refusal asks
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
        await fixture.simulation.idle();
        const waiting = await readInstalled(fixture.database, id);
        if (waiting.plan !== null) {
            await installer.installation.approve({
                scope: ids.space,
                id,
                plan: await Plan.digest(waiting.plan, fixture.environment.crypto),
            });
            await fixture.simulation.idle();
        }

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

    expect(applied).toEqual({ release: "2026.12.2", image: next });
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
    const owner = fixture.as(fixture.owner.subject).client(installationPackage);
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
        const waiting = await readInstalled(fixture.database, id);
        if (waiting.plan !== null) {
            await owner.installation.approve({
                scope: ids.space,
                id,
                plan: await Plan.digest(waiting.plan, fixture.environment.crypto),
            });
            await fixture.simulation.idle();
        }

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

test("relate an installation to its bucket", async () => {
    // ship a server binding a bucket, and install it in the space
    const { fixture, reader } = await openBoxes([]);
    await fixture.serve();
    const installed = await fixture.install(reader);

    // read the installation's consumer relationships, by the bucket its binding targets
    const consumed = async () => await consumedBy(fixture, installed);
    const [applied] = await fixture.database
        .select()
        .from(object.installation.table)
        .where(eq(object.installation.table.id, installed));
    const [revision] = await fixture.database
        .select()
        .from(object.installationRevision.table)
        .where(
            eq(
                object.installationRevision.table.id,
                present(present(applied, "the installation").desiredId, "its revision"),
            ),
        );
    const bound = { target: nth(present(revision, "its revision").bindings, 0).target };
    const serving = await consumed();

    // uninstall it to stop serving it
    await fixture
        .person(fixture.owner)
        .client(installationPackage)
        .installation.delete({ scope: fixture.id, id: installed });
    await fixture.simulation.idle();
    expect({ bound, serving, uninstalled: await consumed() }).toEqual({
        bound: { target: present(bound, "the box binding").target },
        serving: [{ object: present(bound, "the box binding").target, subject: installed }],
        uninstalled: [],
    });
});

test("keep an installation's relations while objects it does not use arrive", async () => {
    // relate the boxes to their bucket on a machine shipping the vault
    const { fixture, reader } = await openBoxes([VAULT]);
    await fixture.serve();
    const installed = await fixture.install(reader);
    await fixture.simulation.idle();
    const relating = await consumedBy(fixture, installed);

    // install the vault and bind its secrets, unused by the boxes
    await fixture.install(VAULT.build);
    await fixture.simulation.idle();
    const serving = await consumedBy(fixture, installed);

    // uninstall the boxes
    await fixture
        .person(fixture.owner)
        .client(installationPackage)
        .installation.delete({ scope: fixture.id, id: installed });
    await fixture.simulation.idle();

    // keep what the boxes related while the vault arrives, and clear it once they use nothing
    expect({
        consumed: serving,
        uninstalled: await consumedBy(fixture, installed),
    }).toEqual({
        consumed: relating,
        uninstalled: [],
    });
    expect(relating).toHaveLength(1);
});

test("deploy across linked packages", async () => {
    // install the pins alone, while the space serves no board
    const { fixture, builds } = await openLinked(pinsPackage);
    const installed = await fixture.install(builds.pins);

    // apply and serve the pins' revision, reading the board's card from its linked release
    const { target, ...rolled } = await readRolled(fixture, installed);
    expect(rolled).toEqual({
        status: ["current", null, ""],
        applied: target,
        served: target,
        // present it as its package declares itself, a service without a main view
        presented: [testIdentity.title, { icon: "box" }, null],
    });
});

test("deploy each installation once at space start", async () => {
    // open the home computer and record its telemetry
    const world = await TestWorld.open(scenarios.universe);
    await world.open(HOME);
    const recording = await Recording.read(world.simulation.telemetry);

    // deploy each installation once
    const deploys = recording.spans
        .filter((span) => span.name === "destack.space.apply.deploy")
        .map((span) => span.attributes["destack.installation.stale"]);
    expect([...new Set(deploys)]).toEqual(["unapplied"]);

    // plan without lost races on the main database
    const spans = new Map(recording.spans.map((span) => [span.spanContext().spanId, span]));
    const isPlanning = (span: (typeof recording.spans)[number] | undefined): boolean =>
        span !== undefined &&
        (span.name === "destack.installation.plan" ||
            isPlanning(spans.get(span.parentSpanContext?.spanId ?? "")));
    const lost = recording.spans
        .filter((span) => span.attributes["destack.conflict.table"] === "database")
        .filter((span) => isPlanning(span));
    expect(lost).toEqual([]);
});

test("observe databases from their provisioner alone", async () => {
    // install the pins and record the telemetry
    const { fixture, builds } = await openLinked(pinsPackage);
    await fixture.install(builds.pins);
    const recording = await Recording.read(fixture.simulation.telemetry);
    const spans = new Map(recording.spans.map((span) => [span.spanContext().spanId, span]));

    // walk from each database observation to its starting span
    const observers = recording.logs
        .filter(
            (log) =>
                log.eventName === "destack.status.observed" &&
                String(log.attributes["destack.state"]).startsWith("database "),
        )
        .map((log) => {
            let span = spans.get(present(log.spanContext, "the observation's span").spanId);
            while (
                span?.parentSpanContext !== undefined &&
                spans.has(span.parentSpanContext.spanId)
            ) {
                span = spans.get(span.parentSpanContext.spanId);
            }

            return present(span, "the observation's outermost span").attributes[
                "destack.controller.name"
            ];
        });

    // observe the databases from the space converge controller alone
    expect([...new Set(observers)]).toEqual(["destack.space.reconcile"]);
});

test("wait for a granted type", async () => {
    // install the pins granted the board's cards, waiting for a space serving the board
    const { fixture, builds } = await openLinked(grantedPinsPackage);
    const installed = await fixture.install(builds.pins);
    const waiting = await readRolled(fixture, installed);
    const { waits } = await readInstalled(fixture.database, installed);

    // install the board beside them as an application, touching nothing of the pins
    await fixture
        .as(fixture.owner.subject)
        .client(installationPackage)
        .installation.create({
            scope: ids.space,
            packageId: BOARD.id,
            source: { kind: "distribution" },
            name: "board",
            trust: "untrusted",
        });
    await fixture.simulation.idle();

    // wake the waiting pins once the space serves the board, and deploy them
    const deployed = await readRolled(fixture, installed);
    const { target } = waiting;
    expect({ waiting, waits, deployed }).toEqual({
        // wait for the board's installation to serve a revision with the cards
        waits: [
            {
                table: object.installation.table[TABLE].sqlName,
                condition: {
                    scope: ids.space,
                    packageId: { in: [BOARD.id] },
                    current: { isNotNull: true },
                },
            },
        ],
        waiting: {
            status: [
                "waiting",
                "WaitingForSpace",
                `waiting for the space to serve ${BOARD.id}/card`,
            ],
            target,
            applied: null,
            served: target,
            // present nothing until a build is applied
            presented: [null, null, null],
        },
        deployed: {
            status: ["current", null, ""],
            target,
            applied: target,
            served: target,
            presented: [testIdentity.title, { icon: "box" }, null],
        },
    });
});

test("install a package with its settings in one mutation", async () => {
    // open a space of the owner's, and publish the regional fixture that requires a region
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const regional = await TestComputer.serve(world, world.owner.account, "regional");
    const { computer: owned, login: ownerLogin, space: regionalSpace } = regional;
    const regionalBuild = await TestDistribution.fixture("regional");
    await home.publish(TestDistribution.imageOf("regional"));
    const released = BuildManifest.package(regionalBuild.manifest);
    const { device } = owned;

    // connect to the space's store as the owner, pushing each mutation to the space
    const session = await device.session(ownerLogin.id);
    const host = await device.host({ space: regionalSpace });
    const connection = session.connection(installationPackage, regionalSpace, async () => host);
    onTestFinished(() => connection.close("the test finished"));
    const installations = async () =>
        (
            await session
                .client(installationPackage, host)
                .installation.findMany({ scope: regionalSpace })
        )
            .filter((each) => each.packageId === released.id)
            .map((each) => each.name);
    const mutate = async (calls: Parameters<typeof ObjectRemote.mutate>[2]["calls"]) =>
        await ObjectRemote.mutate(connection, regionalSpace, {
            id: RequestId.create(device.environment),
            calls,
        });
    const install = installation.call("create", {
        scope: regionalSpace,
        packageId: released.id,
        source: { kind: "release", version: released.version },
        name: "regional",
        trust: "untrusted",
    });
    const region = (value: string) =>
        settingObject.setting.call("create", {
            scope: regionalSpace,
            packageId: released.id,
            name: "region",
            mode: "set",
            value,
            edition: 1,
        });

    // place a region alone, then install with a region the release refuses, then with one it reads
    const alone = await refusal(mutate([region("eu")]));
    const refused = await refusal(mutate([install, region("")]));
    const refusedInstallations = await installations();
    await mutate([install, region("eu")]);
    const installed = await installations();

    // refuse a value for a package the space neither runs nor installs, and one its release refuses
    expect({ alone, refused, refusedInstallations, installed }).toEqual({
        alone: [
            "NOT_FOUND",
            "INSTALLATION_NOT_FOUND",
            `release of '${released.id}' in this space not found`,
        ],
        refused: [
            "BAD_REQUEST",
            "VALUE_INVALID",
            "setting 'region' value is invalid: 'too small: expected string to have >=1 characters'",
        ],
        refusedInstallations: [],
        installed: ["regional"],
    });
});

test("serve around failing installations", async () => {
    // open a home computer
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);

    // install the regional fixture in a space of the owner's with the region it requires
    const regional = await TestComputer.serve(world, world.owner.account, "regional");
    const { computer: owned, login: ownerLogin, space: regionalSpace } = regional;
    const regionalBuild = await TestDistribution.fixture("regional");
    await home.publish(TestDistribution.imageOf("regional"));
    const released = BuildManifest.package(regionalBuild.manifest);
    const { device } = owned;
    const settings = ObjectCollection.http(
        settingPackage,
        (await device.session(ownerLogin.id)).endpoint(
            settingPackage.id,
            await device.host({ space: regionalSpace }),
        ),
        device.environment,
    );
    await owned.install(ownerLogin.id, regionalSpace, regionalBuild, "regional", [
        { name: "region", mode: "set", value: "eu", edition: 1 },
    ]);

    // remove the region, unreadable at the installation's start
    const [region] = await settings.setting.findMany({
        scope: regionalSpace,
        where: { packageId: released.id, name: "region" },
    });
    await settings.setting.delete({
        ...settingObject.setting.target(present(region, "the placed region")),
    });

    // refuse the removed setting at the running computer's next reconcile
    await world.simulation.idle();
    const removed = world.telemetry.take().map((captured) => captured.message);

    // restart the computer, then wait until it serves the rest without the installation
    const restarted = await owned.restart();
    await world.simulation.wait(restarted.machine.health.waitUp());
    const started = await world.simulation.wait(restarted.machine.space(regionalSpace));
    const settled = await world.simulation.wait(
        (async () => {
            for await (const state of started.health.watch()) {
                if (state.status === "up") {
                    return state;
                }
            }

            throw new Error("the space's health stopped before its reconcile");
        })(),
    );

    // wait until the installation reads the failure and its pass ends
    const read = async () =>
        present(
            await started.database
                .snapshot()
                .read(installation.table)
                .findFirst({ where: { scope: regionalSpace, packageId: released.id } }),
            "the regional installation",
        );
    await restarted.waitUntil(
        started.database,
        async () => installation.progress(await read()) === "failed",
    );
    await world.simulation.idle();
    const installed = await read();

    // ask the installation, answering at once that it serves nothing, with when to retry
    const asked = world.simulation.clock.now();
    const answered = await world.simulation.wait(
        restarted.machine.serve(
            new Request(
                `${InstallationMount.url("http://127.0.0.1", regionalSpace, "regional")}${PackageMount.path(released.id)}/`,
            ),
        ),
    );

    // serve the rest, naming the installation that fails to start and refuses calls with a retry
    expect({
        removed,
        status: settled.status,
        progress: installation.progress(installed),
        serving: installed.conditions[SERVE_CONDITION]?.reason,
        reported: (await restarted.refused()).attributes["exception.message"],
        answered: [answered.status, answered.headers.get("retry-after")],
        waited: world.simulation.clock.now() - asked,
        captured: world.telemetry.take().map((captured) => captured.message),
    }).toEqual({
        removed: [`cannot read setting '${released.id}/region': missing default and value`],
        status: "up",
        progress: "failed",
        serving: "StartFailed",
        reported: "installation 'regional' serves nothing: its server did not start",
        answered: [503, "1"],
        waited: 0,
        // capture the failed start at the machine, the removed setting refused once before the restart
        captured: ["installation 'regional' serves nothing: its server did not start"],
    });

    // count the starts of the failed installation and of the space's others
    const starts = (isFailed: boolean) =>
        world.simulation.telemetry.spans.filter(
            (span) =>
                span.name === "destack.space.serve.start" &&
                span.attributes["destack.space.id"] === regionalSpace &&
                (span.attributes["destack.id"] === installed.id) === isFailed,
        ).length;
    const [failedBefore, healthyBefore] = [starts(true), starts(false)];

    // start it again inside the lasting window, with nothing changed
    await world.simulation.jump(world.simulation.clock.now() + LASTING_FAILURE_MILLISECONDS / 2);
    await world.simulation.idle();
    const inside = { restarted: starts(true) - failedBefore, captured: world.telemetry.take() };

    // report it once past the lasting minute and attempts, restarting nothing that serves
    await world.simulation.jump(world.simulation.clock.now() + LASTING_FAILURE_MILLISECONDS);
    await world.simulation.idle();
    expect({
        inside: { restarted: inside.restarted, captured: inside.captured.length },
        lasting: world.telemetry.take().map((captured) => captured.message),
        isPastAttempts: starts(true) - failedBefore > LASTING_FAILURE_ATTEMPTS,
        healthy: starts(false) - healthyBefore,
    }).toEqual({
        inside: { restarted: 4, captured: 0 },
        lasting: [
            `space '${regionalSpace}' is unavailable: installations 'regional' did not start`,
        ],
        isPastAttempts: true,
        healthy: 0,
    });
});

test("restart with a channel's release installed", async () => {
    // serve the home with the journal's channel, and a space of the owner's on another computer
    const world = await TestWorld.open(journalHome);
    await world.computer(HOME);
    const served = await TestComputer.serve(world, world.owner.account, "journal");
    const { computer, login, space: spaceId } = served;

    // install the journal in the space following its latest channel
    const build = await TestDistribution.fixture("journal");
    const installer = ObjectCollection.http(
        installationPackage,
        (await computer.device.session(login.id)).endpoint(
            installationPackage.id,
            await computer.device.host({ space: spaceId }),
        ),
        computer.device.environment,
    );
    const created = await installer.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "journal",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    await computer.waitUntil((await computer.machine.space(spaceId)).database, async () => {
        const row = await installer.installation.get({ scope: spaceId, id: created.id });

        return installation.progress(row) === "current";
    });

    // restart the computer, then wait until the space serves every installation again
    const restarted = await computer.restart();
    await restarted.ready(spaceId);
    await world.simulation.idle();
    const started = await restarted.machine.space(spaceId);

    // serve its release again, reconciled on both starts without a failure
    const restored = await started.database
        .snapshot()
        .read(installation.table)
        .findFirst({ where: { id: created.id } });
    expect({
        progress: restored === undefined ? undefined : installation.progress(restored),
        refusals: restarted.takeRefusals(),
    }).toEqual({ progress: "current", refusals: [] });
});

test("restart beside the forge of an installed release", async () => {
    // install a published app in the owner's home, on the computer serving the forge
    const world = await TestWorld.open(scenarios.home);
    await world.act({ publish: "apps" });
    await world.act({ install: "apps" });

    // restart that computer, then wait until the home serves every installation again
    await world.act({ restart: {} });
    const restarted = await world.computer(HOME);
    await world.simulation.idle();
    const started = await restarted.machine.space(world.owner.home);

    // deploy the installed release again on the start, reading it from the forge beside it
    const rows = await started.database.snapshot().read(installation.table).findMany();
    const behind = rows
        .filter((row) => installation.progress(row) !== "current")
        .map((row) => [row.name, installation.cause(row)?.condition?.message]);
    expect({
        installed: rows.some((row) => row.name === "apps"),
        behind,
        refusals: restarted.takeRefusals(),
    }).toEqual({ installed: true, behind: [], refusals: [] });
});

/** Open a space shipping the boxes, a server binding a bucket, beside some test packages. */
async function openBoxes(packages: readonly TestPackage[]) {
    // describe the boxes package and its bucket
    const released = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e1",
        name: "@example/boxes",
        version: "2026.9.0",
    });
    const box = defineBucket({ name: "box", spec: {} }, { package: released });
    const boxes = Package.of(released, { objects: [], resources: [box] });
    const reader = await MemoryBuild.of(
        PackageVersion.of(boxes),
        [
            {
                ...PACKAGE_KIND.identity,
                name: PACKAGE_EXPORT,
                description: describePackage({ ...boxes, ...testIdentity }),
            },
            {
                ...box.kind.identity,
                provisioned: true,
                name: box.name,
                description: describeBucket(box),
            },
        ],
        testHost().crypto,
    );

    // ship it beside the packages
    const shipped = TestPackage.options(packages);
    const fixture = await TestSpace.open({
        ...shipped,
        servers: [implementPackage(boxes, { objects: [] }), ...shipped.servers],
        builtins: [reader, ...shipped.builtins],
    });

    return { fixture, reader };
}

/** Read the objects an installation consumes, by its consumer relationships. */
async function consumedBy(fixture: TestSpace, installed: Identifier<"installation">) {
    const rows = await fixture.database
        .select({ object: accessRelationship.objectId, subject: accessRelationship.subjectId })
        .from(accessRelationship)
        .where(eq(accessRelationship.relation, "consumer"));

    return rows.filter((row) => row.subject === installed);
}
