import { installation } from "@destack/installation/object";
import { RequestId } from "@destack/sync";
import { testBuild, testIdentity } from "@destack/object/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { eq, TABLE } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { Identifier, present, nth, schema } from "@destack/schema";
import { accessRelationship } from "@destack/access";
import { space } from "@destack/account/object";
import {
    defineObject,
    definePackage,
    field,
    PACKAGE_KIND,
    PACKAGE_EXPORT,
    Package,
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
import { ids, readInstalled, TestSpace, TestPackage, VAULT, causeOf } from "../test/index.ts";
import installationPackage from "@destack/installation/package";
import { ObjectRemote } from "@destack/object/client";
import * as settingObject from "@destack/setting/object";
import { TestComputer, TestDistribution } from "../computer/test/index.ts";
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
        presented: [rolled.title, rolled.icon, rolled.color, rolled.view],
    };
}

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
        presented: [testIdentity.title, { icon: "box" }, testIdentity.color, null],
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

    // walk from each database observation and state update to its starting span
    const observed = recording.logs
        .filter(
            (log) =>
                log.eventName === "destack.status.observed" &&
                String(log.attributes["destack.state"]).startsWith("database "),
        )
        .map((log) => spans.get(present(log.spanContext, "the observation's span").spanId));
    const settled = recording.spans.filter(
        (span) =>
            span.name === "destack.object.call" &&
            span.attributes["destack.object.type"] === "database-state" &&
            span.attributes["destack.object.method"] === "update",
    );
    const observers = [...observed, ...settled].map((start) => {
        let span = start;
        while (span?.parentSpanContext !== undefined && spans.has(span.parentSpanContext.spanId)) {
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
            presented: [null, null, null, null],
        },
        deployed: {
            status: ["current", null, ""],
            target,
            applied: target,
            served: target,
            presented: [testIdentity.title, { icon: "box" }, testIdentity.color, null],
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
