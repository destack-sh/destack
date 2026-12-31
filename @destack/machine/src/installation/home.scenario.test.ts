import { AccessContext, Caller, principal } from "@destack/access";
import * as accountObject from "@destack/account/object";
import { eq } from "@destack/db";
import installationPackage from "@destack/installation/package";
import { BuildManifest } from "@destack/package/manifest";
import { Version } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { VAULT } from "../test/deployment.ts";
import { readHome } from "../test/install.ts";
import { TestSpace } from "../test/space.ts";

/** Report whether the Home a space installed approves for a person. */
async function canApprove(fixture: TestSpace, person: string): Promise<boolean> {
    // act as the person through the installation
    const home = await readHome(fixture.database);
    const caller = {
        ...Caller.of(principal.user.reference(Scope.universe.id, person)),
        actors: [principal.installation.reference(fixture.id, home.id)],
    };
    const space = await fixture.space;

    return await space.canApprove(AccessContext.of(caller, fixture.machine.clock.now()));
}

/** Update the Home of a space to a build of its next version, as its owner. */
async function updateHome(fixture: TestSpace, person: Parameters<TestSpace["person"]>[0]) {
    // build the version after the shipped one
    const home = await readHome(fixture.database);
    const shipped = await fixture.machine.cache.build(home.packageId);
    const { version } = BuildManifest.package(shipped.manifest);
    const build = shipped.rewrite(
        (manifest) => ({
            ...manifest,
            package: { ...BuildManifest.package(manifest), version: Version.next(version) },
        }),
        fixture.machine.builds.fileCache,
    );

    // run it in the space
    const source = await fixture.recordBuild(build);
    await fixture
        .person(person)
        .client(installationPackage)
        .installation.update({ scope: fixture.id, id: home.id, source });
    await fixture.simulation.idle();
}

test("approve through the release of Home", async () => {
    // open a work space beside a person's own
    const work = await TestSpace.open();
    const ada = await work.universe.signIn("ada@example.org");
    const own = await work.home(accountObject.Account.personal(ada.id), ada);
    const { owner } = work;
    const read = async () => ({
        work: await canApprove(work, owner.subject.id),
        own: await canApprove(own, ada.id),
    });
    expect(await read()).toEqual({ work: true, own: true });

    // run a build of Home in both
    await updateHome(work, owner);
    await updateHome(own, ada);
    expect(await read()).toEqual({ work: false, own: true });
});

test("require the package of Home", async () => {
    // open a space with its Home
    const work = await TestSpace.open();
    const { database, owner } = work;
    const before = await canApprove(work, owner.subject.id);

    // state another package as the Home of the space
    const { space, Space } = accountObject;
    const row = await Space.read(database.snapshot(), work.id);
    const installations = row.installations.map((entry) =>
        entry.name === "home" ? { ...entry, packageId: VAULT.id } : entry,
    );
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(space.table)
                .set({ installations })
                .where(eq(space.table.id, work.id)),
    );
    expect([before, await canApprove(work, owner.subject.id)]).toEqual([true, false]);
});
