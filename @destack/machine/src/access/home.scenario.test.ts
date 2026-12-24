import { accessRelationship, CONTAINED, principal } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { account } from "@destack/account/object";
import { eq } from "@destack/db";
import { installation } from "@destack/installation/object";
import { repository } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { JOTTER, TestRelease } from "../test/release.ts";
import { TestSpace } from "../test/space.ts";

/** The permissions by which a repository is read, cloned, pushed to and refreshed. */
const PERMISSIONS = ["read", "pull", "push", "refresh"] as const;

test("give an app in a home space nothing on the account's repositories", async () => {
    // keep a private repository in the home of ada's account, beside an app
    const space = await TestSpace.open();
    const ada = await space.universe.signIn("ada@example.org");
    const [personal] = await space.universe.storage.database
        .select()
        .from(account.table)
        .where(eq(account.table.scope, ada.subject.id));
    const { scope, id } = present(personal, "ada's account");
    const home = await space.home(id, ada);
    const jotter = await home.install(await TestRelease.of(JOTTER, space.environment.crypto));
    const { repository: repositories } = home.person(ada).client(registryPackage);
    const created = await repositories.create({
        spaceId: home.id,
        account: account.reference(scope, id),
        name: "site",
        hosting: "platform",
    });

    // decide what the app and the forge may do with it
    const store = await home.store();
    const installed = await home.database.select().from(installation.table);
    const forge = present(
        installed.find(({ name }) => name === "forge"),
        "the forge",
    );
    const permitted = async (installationId: string) => {
        const subject = principal.installation.reference(home.id, installationId);
        const decided = await Promise.all(
            PERMISSIONS.map(async (name) =>
                (await store.authorizer.permits(
                    home.database.snapshot(),
                    subject,
                    repository.permission(name),
                    repository.reference(home.id, created.id),
                    store.clock.now(),
                ))
                    ? [name]
                    : [],
            ),
        );

        return decided.flat();
    };
    const before = { app: await permitted(jotter), forge: await permitted(forge.id) };

    // decide it again with the access an account had stored for everything in its home
    const access = new TestAccess(space.universe.storage.database, space.universe.environment);
    const contained = { ...principal.space.reference("universe", home.id), relation: CONTAINED };
    const stored = await access.replicateRelationship(
        account.reference(scope, id),
        "home",
        contained,
    );
    await space.simulation.idle();
    const databases = [space.universe.storage.database, home.database];
    const found = await Promise.all(
        databases.map(
            async (database) =>
                await database
                    .select()
                    .from(accessRelationship)
                    .where(eq(accessRelationship.id, stored)),
        ),
    );
    expect({
        before,
        stored: found.map((rows) => rows.length),
        after: { app: await permitted(jotter), forge: await permitted(forge.id) },
    }).toEqual({
        before: { app: [], forge: [...PERMISSIONS] },
        stored: [1, 1],
        after: { app: [], forge: [...PERMISSIONS] },
    });
});
