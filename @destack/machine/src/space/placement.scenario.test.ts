import { UNIVERSE_NODE } from "@destack/universe/test";
import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import { BuildStore } from "@destack/build/store";
import { eq, isNotNull } from "@destack/db";
import { CONNECTION_PATH } from "@destack/object";
import { RequestId } from "@destack/sync";
import { expect, test } from "@destack/test";
import { fixtureBuild, ids, reconcile, TestSpace, imageOf, spaceDatabase } from "../test/index.ts";
import { installation, build, database, installationRevision } from "@destack/stack/object";
import { MAIN_DATABASE } from "@destack/stack/declare";
import { PackageVersion } from "@destack/package";
import { MemoryBuild } from "@destack/package/test";
import { Identifier, nth, present, schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { describeSetting } from "@destack/setting/inspect";
import settingPackage from "@destack/setting/package";
import { testSimulation } from "@destack/object/test";
import stackPackage from "@destack/stack/package";
import { t } from "@destack/locale";

test("delete a space", async () => {
    // serve the space its universe placed here, with an application installed and a build of its own
    const fixture = await TestSpace.open();
    await fixture.serve();
    const reader = await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto);
    await fixture.install(reader);
    await fixture.recordBuild(reader);
    const manifest = await BuildStore.digest(reader.manifest, fixture.environment.crypto);

    // request the deletion at the universe as the owner stepped up, and settle the space removing itself
    const builds = await fixture.builds();
    const isStored = await builds.contains(manifest);
    const owner = await fixture.universe.elevate(fixture.owner);
    const accounts = owner.client(accountPackage);
    await accounts.space.delete({
        accountId: ids.account,
        id: ids.space,
        requestId: RequestId.create(fixture.universe.environment),
    });
    await fixture.simulation.idle();

    // remove the space's volume here, and its placement and row at the universe, the account's home left
    const stored = await fixture.machine.storage.list();
    const placed = await accountObject.Placement.find(fixture.machine.directory.snapshot, [
        ids.space,
    ]);
    const listed = await accounts.space.list({ accountId: ids.account, limit: 10 });
    const isCleared = !(await fixture.machine.builds.roots()).has(`space:${ids.space}`);
    expect({
        removed: [stored.includes(ids.space), placed, listed.items.map((item) => item.id)],
        builds: [isStored, isCleared],
    }).toEqual({
        removed: [false, [], [accountObject.Account.home(ids.account)]],
        builds: [true, true],
    });
});

test("finish removing a deleted space", async () => {
    // serve the space, its replicas following the universe until paused
    const fixture = await TestSpace.open();
    await fixture.serve();

    // request the deletion as the owner stepped up, and pause the universe's pages on its connection once it arrives here
    const owner = await fixture.universe.elevate(fixture.owner);
    await owner.client(accountPackage).space.delete({
        accountId: ids.account,
        id: ids.space,
        requestId: RequestId.create(fixture.universe.environment),
    });
    const replicated = async () => {
        const [row] = await fixture.database
            .select({ deletedAt: accountObject.space.table.deletedAt })
            .from(accountObject.space.table)
            .where(eq(accountObject.space.table.id, ids.space));

        return row;
    };
    await fixture.database.log.waitUntil(
        async () => (await replicated())?.deletedAt !== null,
        new AbortController().signal,
    );
    const paused = fixture.simulation.network.pause(
        UNIVERSE_NODE,
        fixture.machine.id,
        (sent) => sent.includes(CONNECTION_PATH) && sent.includes('"changes":'),
    );

    // remove the space and its row at the universe, then look again while its replica still has the row
    await fixture.simulation.idle();
    const again = await reconcile(await fixture.store(), "destack.space.limit", {
        id: ids.space,
    }).then(
        () => "removed",
        (error: unknown) => (error instanceof Error ? error.message : "unknown"),
    );
    const homed = await fixture.universe.storage.database
        .select({ id: accountObject.space.table.id })
        .from(accountObject.space.table)
        .where(eq(accountObject.space.table.id, ids.space));
    const replica = await replicated();
    paused.resume();

    expect({ again, homed, isReplicated: replica !== undefined }).toEqual({
        again: "removed",
        homed: [],
        isReplicated: true,
    });
});

/** The stack package the spaces install. */
const stacked = PackageVersion.parse({
    id: ids.stackPackage,
    name: "@example/stack",
    version: "2026.9.0",
});

/** The color a space's stack sets, which its package declares. */
const color = defineSetting({
    name: "color",
    title: t`Color`,
    description: t`The space's color.`,
    schema: schema.string(),
    default: "blue",
    scope: "space",
});

test("place spaces from their rows", async () => {
    // publish a stack without main and one declaring it, built in a world of its own
    const { crypto } = testSimulation().environment("test");
    const main = spaceDatabase.provision({ placement: { provider: "postgresql" } });
    const stackBuild = await MemoryBuild.of(
        stacked,
        [
            {
                kind: "stack",
                kindPackageId: stackPackage.id,
                name: "home",
                description: { installations: {} },
            },
            {
                kind: "stack",
                kindPackageId: stackPackage.id,
                name: "placed",
                description: { databases: { main }, installations: {} },
            },
        ],
        crypto,
    );
    const carrying = (name: string) => ({
        packageId: stacked.id,
        version: { kind: "release" as const, version: stacked.version },
        export: name,
        settings: {},
        routes: {},
    });

    // create a space carrying each stack at the universe, home on the region's machine
    const home = await TestSpace.open({ stack: carrying("home"), releases: [stackBuild] });
    const refused = await TestSpace.refusals(
        TestSpace.open({
            world: home,
            owner: home.owner,
            account: ids.account,
            id: Identifier.create("space", home.environment),
            name: "placed",
            stack: carrying("placed"),
            releases: [stackBuild],
        }),
    );

    // forget the home's submission as a crash before it would, and give birth to it again
    await home.database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set({ targetRevisionId: null, appliedStack: null })
            .where(eq(installation.table.scope, home.id));
    });
    await home.serve();

    // read the home's main placement and its stack installation
    const mains = await home.database
        .select({ placement: database.table.placement })
        .from(database.table)
        .where(eq(database.table.name, MAIN_DATABASE));
    const stacks = await home.database
        .select({
            scope: installation.table.scope,
            revisionId: installation.table.targetRevisionId,
        })
        .from(installation.table)
        .where(isNotNull(installation.table.export));
    expect({
        mains: mains.map((entry) => entry.placement),
        stacks: stacks.map((entry) => [entry.scope, entry.revisionId !== null]),
        refused,
    }).toEqual({
        // store main in the space's own storage
        mains: [{ provider: "space" }],
        // install the home's stack once, submitting it again after the crash
        stacks: [[home.id, true]],
        // refuse the stack declaring main
        refused: [
            [
                "BAD_REQUEST",
                "DEFINITION_INVALID",
                "stack 'placed' is invalid: it declares 'main', but every space already has it",
            ],
        ],
    });
});

test("resubmit a changed stack", async () => {
    // publish two releases of the stack declaring its color
    const { crypto } = testSimulation().environment("test");
    const next = { ...stacked, version: "2026.9.1" };
    const declaring = (version: PackageVersion, names: readonly string[]) =>
        MemoryBuild.of(
            version,
            [
                {
                    kind: "setting",
                    kindPackageId: settingPackage.id,
                    name: color.name,
                    // declare it as the stack package's own
                    description: { ...describeSetting(color), package: stacked },
                },
                ...names.map((name) => ({
                    kind: "stack",
                    kindPackageId: stackPackage.id,
                    name,
                    description: { installations: {} },
                })),
            ],
            crypto,
        );
    const builds = [await declaring(stacked, ["home"]), await declaring(next, ["home", "studio"])];
    const first = await imageOf(nth(builds, 0), crypto);
    const second = await imageOf(nth(builds, 1), crypto);
    const carried = {
        packageId: stacked.id,
        version: { kind: "release" as const, version: stacked.version },
        export: "home",
        settings: {},
        routes: {},
    };
    const fixture = await TestSpace.open({ stack: carried, releases: builds });

    // serve the space, its machine's placement submitting its stack
    await fixture.serve();

    // read the space's stack installation and the revision it follows
    const stack = async () => {
        const [row] = await fixture.database
            .select({ installed: installation.table, revision: installationRevision.table })
            .from(installation.table)
            .innerJoin(
                installationRevision.table,
                eq(installationRevision.table.id, installation.table.targetRevisionId),
            )
            .where(eq(installation.table.scope, fixture.id));

        return present(row, "the space's stack");
    };

    // read the image of a pulled release build
    const pulledImage = async (buildId: Identifier<"build">) => {
        const [row] = await fixture.database
            .select({ source: build.table.source, image: build.table.image })
            .from(build.table)
            .where(eq(build.table.id, buildId));
        const found = present(row, `build ${buildId}`);

        return found.source.kind === "release" ? found.image : "build";
    };

    // read the build and settings the space's stack follows once the space settles
    const colorKey = `${ids.stackPackage}/${color.name}`;
    const followed = async () => {
        await fixture.simulation.idle();
        const { revision } = await stack();

        return {
            image: await pulledImage(revision.buildId),
            settings: present(revision.definition, "the definition")["settings"],
        };
    };

    // apply the second build as the space's owner does, without the space's stack
    const apply = async () => {
        const { installed } = await stack();
        const owner = fixture.as(fixture.owner.subject).client(stackPackage);
        const id = installed.id;
        const current = await owner.installation.get({ scope: fixture.id, id });
        await owner.installation.update({
            scope: fixture.id,
            id,
            requestId: RequestId.create(fixture.machine.environment),
            revision: current.revision,
            selection: { kind: "release", version: next.version },
            export: "home",
            parameters: {},
        });
    };

    // move the space's stack to a setting value as the platform does
    const move = () =>
        fixture.universe.upgrade(
            { accountId: ids.account, id: fixture.id },
            { ...carried, settings: { [colorKey]: "teal" } },
        );

    // follow the first build, apply the second, then move the space's stack to a setting value
    const steps = [await followed()];
    await apply();
    steps.push(await followed());
    await move();
    steps.push(await followed());
    steps.push(await followed());
    const revisions = await fixture.database
        .select({ id: installationRevision.table.id })
        .from(installationRevision.table)
        .where(eq(installationRevision.table.scope, fixture.id));

    const placed = {
        [colorKey]: { packageId: ids.stackPackage, name: color.name, mode: "set", value: "teal" },
    };
    expect({ steps, revisions: revisions.length }).toEqual({
        steps: [
            // follow the space's first release
            { image: first, settings: {} },
            // retain the owner's apply of the second release
            { image: second, settings: {} },
            // submit the space's stack again once it places a setting value
            { image: first, settings: placed },
            // retain the revision of an unchanged stack
            { image: first, settings: placed },
        ],
        // record one revision per submission, and one of the owner's build as the placed setting value reaches it first
        revisions: 4,
    });
});
