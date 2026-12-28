import { InstallationFollow } from "@destack/installation/client";
import installationPackage from "@destack/installation/package";
import objectPackage from "@destack/object/package";
import { DEPLOYED_CONDITION, installation } from "@destack/installation/object";
import { placement } from "@destack/account/object";
import { eq } from "@destack/db";
import { ObjectCollection } from "@destack/object/client";
import { BuildManifest } from "@destack/package/manifest";
import { type Identifier, present, Version } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import type { Login } from "@destack/account/native";
import { FIXTURE_RELEASE, TestComputer, TestDistribution } from "@destack/machine/computer/test";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";

/** The milliseconds a follow waits for an install, the same as TestComputer.install. */
const INSTALL_MILLISECONDS = 45_000;

/** Open a space's stack client as a person, and follow one of its installations. */
async function openFollow(
    computer: TestComputer,
    login: Login["row"],
    spaceId: Identifier<"space">,
) {
    // connect to the space's installations as the person
    const { device } = computer;
    const session = await device.session(login.id);
    const host = await device.host({ space: spaceId });
    const connection = session.connection(installationPackage, spaceId, async () => host);
    onTestFinished(() => connection.close("the test finished"));
    const stacks = ObjectCollection.connection(installationPackage, connection);

    // connect to the space's approvals as the person
    const decisions = session.connection(objectPackage, spaceId, async () => host);
    onTestFinished(() => decisions.close("the test finished"));
    const objects = ObjectCollection.connection(objectPackage, decisions);

    // follow an installation on a replica of the space's installations
    const stack = new AsyncDisposableStack();
    onTestFinished(() => stack.disposeAsync());
    const replica = await device.open(session, { space: spaceId }, { installation }, stack);
    const follow = (id: Identifier<"installation">) => new InstallationFollow(id, spaceId, replica);

    return { session, stacks, objects, replica, follow };
}

test("follow an installation until served, refusing a waiting plan", async () => {
    // install the journal in the owner's space
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const {
        computer,
        login,
        space: spaceId,
    } = await TestComputer.serve(world, world.owner.account, "journal");
    const { stacks, objects, follow } = await openFollow(computer, login, spaceId);
    const build = await TestDistribution.fixture("journal");
    await home.publish(TestDistribution.imageOf("journal"));
    const created = await stacks.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "journal",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    await world.simulation.wait(
        follow(created.id).served(computer.clock.timeout(INSTALL_MILLISECONDS)),
    );

    // publish an update that asks for the camera, whose plan waits for the owner
    const next = Version.next(FIXTURE_RELEASE);
    await home.publish(await TestDistribution.asking("journal", next));
    const find = () => stacks.installation.plan({ scope: spaceId, id: created.id });
    const { database } = await computer.machine.space(spaceId);
    await computer.waitUntil(database, async () => (await find()) !== null);
    const waiting = await refusal(
        world.simulation.wait(
            follow(created.id).served(computer.clock.timeout(INSTALL_MILLISECONDS)),
        ),
    );

    // approve the plan, then follow it until served
    const planned = present(
        await stacks.installation.plan({ scope: spaceId, id: created.id }),
        "the waiting plan",
    );
    await objects.approval.approve({
        scope: spaceId,
        id: present(planned.approval, "the plan's approval").id,
    });
    const served = await world.simulation.wait(
        follow(created.id).served(computer.clock.timeout(INSTALL_MILLISECONDS)),
    );
    const read = await stacks.installation.get({ scope: spaceId, id: created.id });
    expect({ waiting, served }).toEqual({
        waiting: [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            `cannot follow 'journal': plan '${planned.digest}' awaits approval`,
        ],
        served: read,
    });
});

test("wait for the replica of a followed channel", async () => {
    // open the owner's space, whose replica has no channel yet
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const {
        computer,
        login,
        space: spaceId,
    } = await TestComputer.serve(world, world.owner.account, "journal");
    const { stacks, replica, follow } = await openFollow(computer, login, spaceId);

    // record why the space's installations wait, in order
    const reasons: string[] = [];
    const installed = replica.installation.findMany({ where: { name: "journal" } }).subscribe();
    onTestFinished(() => installed.close());
    installed.listen({
        next: ({ value: [row] }) => {
            const reason = row?.conditions?.[DEPLOYED_CONDITION]?.reason;
            if (reason !== undefined && reasons.at(-1) !== reason) {
                reasons.push(reason);
            }
        },
        error: () => undefined,
        complete: () => undefined,
    });

    // install the journal from its channel, and follow it until served
    const build = await TestDistribution.fixture("journal");
    await home.publish(TestDistribution.imageOf("journal"));
    const created = await stacks.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "journal",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    await world.simulation.wait(
        follow(created.id).served(computer.clock.timeout(INSTALL_MILLISECONDS)),
    );

    // wait for the replica, never for a release the channel has
    expect(reasons).toEqual(["WaitingForReplica", "WaitingForMachine", "Synced"]);
});

test("refuse a failed installation in a follow", async () => {
    // open the owner's space and follow it
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const {
        computer,
        login,
        space: spaceId,
    } = await TestComputer.serve(world, world.owner.account, "binder");
    const { stacks, follow } = await openFollow(computer, login, spaceId);

    // install the binders, with sheets that need binder history
    const build = await TestDistribution.fixture("binder");
    await home.publish(TestDistribution.imageOf("binder"));
    const created = await stacks.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "binder",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });

    // refuse the follow with the rollout's failure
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
            `cannot serve revision '${present(installed.desired, "the desired revision").id}': ${message}`,
        ],
    });
});

test("refuse a follow whose signal aborts", async () => {
    // open the owner's space and follow it
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const {
        computer,
        login,
        space: spaceId,
    } = await TestComputer.serve(world, world.owner.account, "journal");
    const { stacks, follow } = await openFollow(computer, login, spaceId);

    // install the journal, and stop the follow before it is served
    const build = await TestDistribution.fixture("journal");
    await home.publish(TestDistribution.imageOf("journal"));
    const created = await stacks.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "journal",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    const controller = new AbortController();
    const following = follow(created.id).served(controller.signal);
    controller.abort();

    // refuse the follow once its signal aborts
    const [status, code] = await refusal(world.simulation.wait(following));
    expect([status, code]).toEqual(["SERVICE_UNAVAILABLE", "FOLLOW_UNAVAILABLE"]);
});

test("report a space once its last installation waits for its channel", async () => {
    // open the owner's space
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const {
        computer,
        login,
        space: spaceId,
    } = await TestComputer.serve(world, world.owner.account, "journal");
    const { stacks } = await openFollow(computer, login, spaceId);

    // record it as starting again at the universe
    const { database } = world.universe.storage;
    const where = eq(placement.table.spaceId, spaceId);
    await database.transaction(async (transaction) => {
        await transaction.update(placement.table).set({ status: "starting" }).where(where);
    });

    // follow a channel the published journal does not have
    const build = await TestDistribution.fixture("journal");
    await home.publish(TestDistribution.imageOf("journal"));
    await stacks.installation.create({
        scope: spaceId,
        packageId: BuildManifest.package(build.manifest).id,
        name: "journal",
        source: { kind: "channel", channel: "canary" },
        trust: "untrusted",
    });
    await world.simulation.idle();

    // expect the space reported, as the installation is decided after its replica arrives
    const [row] = await database.select().from(placement.table).where(where);
    expect(row?.status).toBe("serving");
});
