import { Account, account } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import bridgePackage from "@destack/bridge/package";
import installationPackage from "@destack/installation/package";
import { ObjectCollection } from "@destack/object/client";
import { BuildManifest } from "@destack/package/manifest";
import { packageObject } from "@destack/registry/object";
import { present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { TestDistribution } from "@destack/machine/computer/test";
import * as scenarios from "../scenario/home.ts";
import { HOME, TestWorld } from "../test/world.ts";

test("bridge an accredited bridge until the space has it", async () => {
    // install an app that reads events
    await using world = await TestWorld.open(scenarios.home);
    const computer = await world.computer(HOME);
    await world.act({ install: "agenda" });
    const { packageId } = await fixture("agenda");

    // ask as the owner
    const session = await computer.device.session(world.login);
    const space = world.owner.home;
    const client = ObjectCollection.http(
        bridgePackage,
        session.endpoint(bridgePackage.id, await computer.device.host({ space })),
        computer.environment,
    );
    const read = async () => {
        const { bridges } = await client.source.bridges({
            spaceId: space,
            definition: { packageId, name: "agenda" },
        });

        return bridges;
    };

    // publish the bridge, then accredit its publisher
    const before = await read();
    await world.act({ publish: "feeds" });
    const published = await read();
    const operator = await world.universe.elevate(await world.universe.operator());
    const publisher = present(await computer.machine.directory.account("example"), "@example");
    await operator
        .client(accountPackage)
        .accreditation.create({ account: account.reference(Scope.universe.id, publisher) });
    const accredited = await read();

    // install the bridge
    await world.act({ install: "feeds" });
    const { packageId: feeds } = await fixture("feeds");
    const installed = await read();

    // uninstall it
    const stacks = ObjectCollection.http(
        installationPackage,
        session.endpoint(installationPackage.id, await computer.device.host({ space })),
        computer.environment,
    );
    const [found] = await stacks.installation.findMany({
        scope: space,
        where: { packageId: feeds },
    });
    await stacks.installation.delete({ scope: space, id: present(found, "the bridge").id });
    const uninstalled = await read();

    // list it only while it is accredited and not installed
    const bridge = {
        package: packageObject.reference(Account.home(publisher), feeds),
        title: { package: feeds, id: "p9b0qqdae99k", source: "Feeds", values: {} },
        description: {
            package: feeds,
            id: "13byy7hfkrx01",
            source: "Events of public feeds.",
            values: {},
        },
        publisher: "example",
        icon: { icon: "rss" },
        color: "orange",
        isPublic: true,
    };
    expect({ before, published, accredited, installed, uninstalled }).toEqual({
        before: [],
        published: [],
        accredited: [bridge],
        installed: [],
        uninstalled: [bridge],
    });
});

/** Read the package of a fixture. */
async function fixture(name: string) {
    const build = await TestDistribution.fixture(name);

    return { packageId: BuildManifest.package(build.manifest).id };
}
