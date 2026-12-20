import { installation, READY_CONDITION } from "@destack/installation/object";
import { LASTING_FAILURE_MILLISECONDS } from "@destack/environment";
import { expect, test } from "@destack/test";
import { present } from "@destack/schema";
import { InstallationMount, PackageMount } from "@destack/object";
import { BuildManifest } from "@destack/package/manifest";
import installationPackage from "@destack/installation/package";
import { ObjectCollection } from "@destack/object/client";
import settingPackage from "@destack/setting/package";
import * as settingObject from "@destack/setting/object";
import { TestComputer, TestDistribution } from "../computer/test/index.ts";
import { journalHome } from "../scenario/index.ts";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";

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
        serving: installed.conditions[READY_CONDITION]?.reason,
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

    // start it again within the lasting minute
    await world.simulation.jump(world.simulation.clock.now() + LASTING_FAILURE_MILLISECONDS / 2);
    await world.simulation.idle();
    const inside = { restarted: starts(true) - failedBefore, captured: world.telemetry.take() };

    // report it once lasting, restarting nothing that serves
    await world.simulation.jump(world.simulation.clock.now() + LASTING_FAILURE_MILLISECONDS);
    await world.simulation.idle();
    expect({
        inside: { restarted: inside.restarted, captured: inside.captured.length },
        lasting: world.telemetry.take().map((captured) => captured.message),
        restarted: starts(true) - failedBefore,
        healthy: starts(false) - healthyBefore,
    }).toEqual({
        inside: { restarted: 4, captured: 0 },
        lasting: [
            `space '${regionalSpace}' is unavailable: installations 'regional' did not start`,
        ],
        restarted: 8,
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
