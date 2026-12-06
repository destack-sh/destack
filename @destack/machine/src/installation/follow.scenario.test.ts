import accountPackage from "@destack/account/package";
import { InstallationFollow } from "@destack/installation/client";
import { bucket, database, installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { approval } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import { BuildManifest } from "@destack/package/manifest";
import { type Identifier, present } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { vault } from "@destack/vault/object";
import type { Login } from "@destack/account/native";
import { TestComputer, TestDistribution } from "@destack/machine/computer/test";

/** The milliseconds a follow waits for an install, as TestComputer.install waits for one. */
const INSTALL_MILLISECONDS = 45_000;

/** Open a space's installations as a person, and follow one of them until the stack closes. */
async function openFollow(
    computer: TestComputer,
    login: Login["row"],
    spaceId: Identifier<"space">,
    stack: AsyncDisposableStack,
) {
    // open the space's installations, approvals and resources as the person
    const { device } = computer;
    const session = await device.session(login.id);
    const resources = { database, bucket, vault };
    const replica = await device.open(
        session,
        { space: spaceId },
        { installation, approval, ...resources },
        stack,
    );
    const host = await device.host({ space: spaceId });
    const stacks = ObjectCollection.http(
        installationPackage,
        session.endpoint(installationPackage.id, host),
        device.environment,
    );

    // follow an installation through them
    const follow = (id: Identifier<"installation">) =>
        new InstallationFollow(id, spaceId, replica, stacks, Object.values(resources));

    return { session, stacks, follow };
}

// build the home world the tests copy before they run
TestComputer.prepare();

test("follow an installation until served, refusing a waiting plan", async () => {
    // let every plan of the owner's space wait for approval
    const { home } = await TestComputer.home();
    const { world } = home;
    const {
        computer,
        login,
        space: spaceId,
    } = await TestComputer.serve(world, world.owner.account, "journal");
    await using stack = new AsyncDisposableStack();
    const { session, stacks, follow } = await openFollow(computer, login, spaceId, stack);
    await session
        .client(accountPackage)
        .space.update({ accountId: world.owner.account, id: spaceId, approval: "safe" });

    // install the journal, whose plan waits for the owner
    const build = await TestDistribution.fixture("journal");
    await home.publish(TestDistribution.imageOf("journal"));
    const created = await stacks.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "journal",
        source: { kind: "channel", channel: "latest" },
    });
    const waiting = await refusal(
        world.simulation.wait(
            follow(created.id).served(computer.clock.timeout(INSTALL_MILLISECONDS)),
        ),
    );

    // approve the plan, then follow it until served
    const planned = await stacks.installation.plan({ scope: spaceId, id: created.id });
    await stacks.installation.approve({ scope: spaceId, id: created.id, plan: planned.digest });
    const served = await world.simulation.wait(
        follow(created.id).served(computer.clock.timeout(INSTALL_MILLISECONDS)),
    );
    const read = await stacks.installation.get({ scope: spaceId, id: created.id });
    expect({ waiting, served }).toEqual({
        waiting: [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            `cannot follow 'journal': waits on plan '${planned.digest}', which a person approves`,
        ],
        served: read,
    });
});

test("refuse a failed installation in a follow", async () => {
    // open the owner's space and follow it
    const { home } = await TestComputer.home();
    const { world } = home;
    const {
        computer,
        login,
        space: spaceId,
    } = await TestComputer.serve(world, world.owner.account, "binder");
    await using stack = new AsyncDisposableStack();
    const { stacks, follow } = await openFollow(computer, login, spaceId, stack);

    // install the binders, whose sheets read through binders keeping no history
    const build = await TestDistribution.fixture("binder");
    await home.publish(TestDistribution.imageOf("binder"));
    const created = await stacks.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "binder",
        source: { kind: "channel", channel: "latest" },
    });

    // refuse the follow with the reason its rollout failed, which the space captured
    const followed = await refusal(
        world.simulation.wait(
            follow(created.id).served(computer.clock.timeout(INSTALL_MILLISECONDS)),
        ),
    );
    const installed = await stacks.installation.get({ scope: spaceId, id: created.id });
    const message =
        "object 'sheet' records history but reads through 'binder', which has no history";
    expect({
        followed,
        captured: world.telemetry.take().map((captured) => captured.message),
    }).toEqual({
        followed: [
            "PRECONDITION_FAILED",
            "INSTALLATION_BLOCKED",
            `cannot follow 'binder': failed with ${message}`,
        ],
        captured: [
            `cannot serve revision '${present(installed.targetRevision, "the targeted revision").id}': ${message}`,
        ],
    });
});

test("refuse a follow whose replica closed", async () => {
    // open the owner's space and follow it
    const { home } = await TestComputer.home();
    const { world } = home;
    const {
        computer,
        login,
        space: spaceId,
    } = await TestComputer.serve(world, world.owner.account, "journal");
    const stack = new AsyncDisposableStack();
    const { stacks, follow } = await openFollow(computer, login, spaceId, stack);

    // install the journal, and close the replica while following it
    const build = await TestDistribution.fixture("journal");
    await home.publish(TestDistribution.imageOf("journal"));
    const created = await stacks.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "journal",
        source: { kind: "channel", channel: "latest" },
    });
    const following = follow(created.id).served(computer.clock.timeout(INSTALL_MILLISECONDS));
    await stack.disposeAsync();

    // refuse the follow, which its replica ended before the space served it
    expect(await refusal(world.simulation.wait(following))).toEqual([
        "PRECONDITION_FAILED",
        "REPLICA_BLOCKED",
        `cannot follow '${created.id}': the replica closed before it was served`,
    ]);
});
