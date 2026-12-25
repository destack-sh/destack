import { worldTelemetry } from "../test/world.ts";
import { testSimulation, testEvents, TestObjectStore } from "../test/index.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { defineServer } from "../server/index.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { asc, isNull } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { type ObjectConnection, Subscription } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { PackageVersion } from "@destack/package";
import { present, schema, type Identifier } from "@destack/schema";
import { ObjectCollection, type ClientOptions } from "@destack/object/client";
import { ObjectReference, RequestId, Scope } from "@destack/sync";
import {
    anyone,
    Contact,
    principal,
    type ExplanationNode,
    type ExplanationStep,
    Role,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { page, pageDatabase, pagesPackage } from "../../tests/fixture/page.ts";
import { role } from "../access/index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { testCallKey } from "@destack/object/test";
import { Environment, TaskGroup } from "@destack/environment";
import { ObjectStore } from "../server/store.ts";
import { testLocal } from "../test/server.ts";

/** An installation of the space that a person lets act for them. */
const APP_INSTALLATION = "installation-01996ab0-0000-7000-8000-0000000000b1";

/** The space with the pages. */
const spaceId = schema.identifier("space").parse(`space-01996ab0-0000-7000-8000-00000000a00b`);

/** The rows an include adds, read for their titles. */
const TITLED_ROWS = schema.array(schema.looseObject({ title: schema.string() }));

/** Serve a space's pages to bearer-identified users and anonymous readers. */
async function servePages(world: Environment) {
    const storage = await TestDatabase.create(pageDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);

    // serve the space's pages
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(pagesPackage, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(pagesPackage) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());
    const server = served.server(pagesPackage);

    // call the server with some headers
    const endpoint = (headers: Record<string, string>): ClientOptions => ({
        url: "https://page.test",
        headers,
        fetch: (request: Request) => server.fetch(request),
    });
    const connect = (headers: Record<string, string>) =>
        ObjectCollection.http(pagesPackage, endpoint(headers), world);

    return {
        as: (user: Identifier<"user">) => served.as(user),
        connect,
        endpoint,
        database,
        store: served.store,
    };
}

/** Replicate a user's pages on a device. */
async function openDevice(world: Environment, user: Identifier<"user">, remote: ObjectConnection) {
    // create the local database and replicate the space's pages in it
    const storage = await TestDatabase.create(DeviceReplica.tables({ page }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    await DeviceReplica.migrate(storage.database, spaceId, { page });
    const client = await DeviceReplica.open({
        environment: world,
        database: storage.database,
        objects: { page },
        scope: spaceId,
        caller: principal.user.reference("universe", user),
        remote,
    });

    // replicate every page of the space, pushing and following until the test finishes
    client.page.findMany({ deleted: "include" }).subscribe();
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$push(signal));
    tasks.run((signal) => client.$follow(signal));
    onTestFinished(async () => {
        await tasks.close();
        await storage.close();
    });

    // read the titles of the pages outside the trash under a parent in order, the roots by default
    const titles = async (parentId: string | null = null) => {
        const rows = await client.$database
            .select({ title: page.table.title, parentId: page.table.parentId })
            .from(page.table)
            .where(isNull(page.table.deletedAt))
            .orderBy(asc(page.table.position));

        return rows.filter((row) => row.parentId === parentId).map((row) => row.title);
    };

    return {
        client,
        titles,
        get errors() {
            return worldTelemetry(world).exceptions();
        },
    };
}

test("share page trees", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { as, connect, store, database } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);
    const bob = as(users.bob).client(pagesPackage);
    const carol = as(users.carol).client(pagesPackage);

    // check carol's access to the onboarding page as alice
    const check = (permission: string) =>
        store.check(userContext(users.alice, spaceId, { environment: world }).access(), {
            scope: spaceId,
            object: page.reference(spaceId, onboarding.id),
            permission,
            subject: principal.user.reference("universe", users.carol),
        });

    // build a tree of pages private to its owner
    const create = (title: string, parentId?: string) =>
        alice.page.create({
            spaceId,
            title,
            ...(parentId === undefined
                ? {}
                : { parent: { id: schema.identifier("page").parse(parentId) } }),
        });
    const handbook = await create("Handbook");
    const onboarding = await create("Onboarding", handbook.id);
    const week = await create("First week", onboarding.id);
    expect(await refusal(bob.page.get({ scope: spaceId, id: week.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `page '${week.id}' not found`,
    ]);
    expect(
        await refusal(
            bob.page.create({
                spaceId,
                parent: { id: week.id },
                title: "Spam",
            }),
        ),
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `page '${week.id}' not found`]);

    // share the tree's root: editors edit every subpage but may not delete or move them
    await alice.relationship.create({
        object: page.reference(spaceId, handbook.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });
    expect((await bob.page.get({ scope: spaceId, id: week.id })).title).toBe("First week");
    const tools = await bob.page.create({
        spaceId,
        parent: { id: onboarding.id },
        title: "Tools",
    });
    expect(tools.owner).toEqual(principal.user.reference("universe", users.bob));
    expect(
        await refusal(
            bob.page.move({
                spaceId,
                id: week.id,
                revision: week.revision,
                parent: null,
            }),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'page.manage' is forbidden: user 'universe/${users.bob}' cannot manage page '${spaceId}/${week.id}'`,
    ]);

    // move a subtree out of the shared tree, and refuse moving a page into its subtree
    await alice.page.move({
        spaceId,
        id: week.id,
        revision: week.revision,
        parent: null,
    });
    expect(await refusal(bob.page.get({ scope: spaceId, id: week.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `page '${week.id}' not found`,
    ]);
    expect(
        await refusal(
            alice.page.move({
                spaceId,
                id: handbook.id,
                revision: handbook.revision,
                parent: { id: onboarding.id },
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "MOVE_INVALID",
        "move of page is invalid: must stay outside its own subtree",
    ]);

    // publish the tree through a link anyone presenting its secret may read, signed in or not
    const granted = await alice.relationship.create({
        object: page.reference(spaceId, handbook.id),
        role: Role.VIEWER,
        subject: anyone.reference("*", "*"),
        isLink: true,
    });
    const { secret } = await alice.relationship.link({ scope: spaceId, id: granted.id });
    const visitor = connect({ "Destack-Link-Secret": secret });
    expect((await visitor.page.get({ scope: spaceId, id: tools.id })).title).toBe("Tools");
    expect(
        (await visitor.page.findMany({ scope: spaceId })).map((item) => item.title).toSorted(),
    ).toEqual(["Handbook", "Onboarding", "Tools"]);
    expect(await refusal(connect({}).page.get({ scope: spaceId, id: handbook.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `page '${handbook.id}' not found`,
    ]);
    expect(
        await refusal(
            visitor.page.update({
                spaceId,
                id: tools.id,
                revision: tools.revision,
                title: "Defaced",
            }),
        ),
    ).toEqual([
        "UNAUTHORIZED",
        "CREDENTIAL_UNAUTHENTICATED",
        "authentication required: caller credential is missing",
    ]);

    // change the link's role
    const changed = await alice.relationship.update({
        scope: spaceId,
        id: granted.id,
        role: Role.COMMENTER,
    });
    expect((await visitor.page.get({ scope: spaceId, id: tools.id })).title).toBe("Tools");

    // reset the link
    const reset = await alice.relationship.update({
        scope: spaceId,
        id: granted.id,
        role: Role.COMMENTER,
        isLink: true,
    });
    const fresh = await alice.relationship.link({ scope: spaceId, id: reset.id });
    const reader = connect({ "Destack-Link-Secret": fresh.secret });

    // keep the link's identifier
    expect([changed.id, reset.id, fresh.secret === secret]).toEqual([
        granted.id,
        granted.id,
        false,
    ]);
    expect([
        await refusal(visitor.page.get({ scope: spaceId, id: tools.id })),
        (await reader.page.get({ scope: spaceId, id: tools.id })).title,
    ]).toEqual([["NOT_FOUND", "OBJECT_NOT_FOUND", `page '${tools.id}' not found`], "Tools"]);

    // explain why a reader may not write: the link's role falls short, and the paths that grant it
    const why = await check("write");
    const direct = `write page ${onboarding.id} / write-direct page ${onboarding.id}`;
    const parent = `write page ${onboarding.id} / parent page ${handbook.id} / write-direct page ${handbook.id}`;
    const manage = `write page ${onboarding.id} / manage page ${onboarding.id}`;
    const managed = `${manage} / manage-direct page ${onboarding.id}`;
    const inherited = `${manage} / parent page ${handbook.id} / manage-direct page ${handbook.id}`;
    const link = `Commenter page ${handbook.id}`;
    const membership = `signed-in space ${spaceId}`;
    expect([why.isAllowed, nodeLines(why.tree), why.paths.map(pathLine)]).toEqual([
        false,
        [
            `role: ${direct} / ${link}`,
            `role: ${direct} / ${membership}`,
            `role: ${parent} / ${link}`,
            `role: ${parent} / ${membership}`,
            `role: ${managed} / ${link}`,
            `role: ${managed} / ${membership}`,
            `role: ${inherited} / ${link}`,
            `role: ${inherited} / ${membership}`,
            `role: ${manage} / ${link}`,
            `role: ${manage} / ${membership}`,
            `role: write page ${onboarding.id} / ${link}`,
            `role: write page ${onboarding.id} / ${membership}`,
        ],
        [
            `${direct} / owner page ${onboarding.id}`,
            `${direct} / Editor page ${handbook.id}`,
            `${direct} / Owner space ${spaceId}`,
            `${direct} / owner universe universe`,
            `${parent} / owner page ${handbook.id}`,
            `${parent} / Editor page ${handbook.id}`,
            `${parent} / Owner space ${spaceId}`,
            `${parent} / owner universe universe`,
            `${managed} / owner page ${onboarding.id}`,
            `${managed} / Editor page ${handbook.id}`,
            `${managed} / Owner space ${spaceId}`,
            `${managed} / owner universe universe`,
            `${inherited} / owner page ${handbook.id}`,
            `${inherited} / Editor page ${handbook.id}`,
            `${inherited} / Owner space ${spaceId}`,
            `${inherited} / owner universe universe`,
            `${manage} / Editor page ${handbook.id}`,
            `${manage} / Owner space ${spaceId}`,
            `${manage} / owner universe universe`,
            `write page ${onboarding.id} / Editor page ${handbook.id}`,
            `write page ${onboarding.id} / Owner space ${spaceId}`,
            `write page ${onboarding.id} / owner universe universe`,
        ],
    ]);

    // let a reader ask for editing, and edit once the owner accepts
    const request = await carol.invitation.create({
        object: page.reference(spaceId, handbook.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.carol),
    });
    await alice.invitation.accept({
        scope: spaceId,
        id: request.id,
    });
    const renamed = await carol.page.update({
        spaceId,
        id: onboarding.id,
        revision: onboarding.revision,
        title: "Welcome",
    });
    expect(renamed.title).toBe("Welcome");
    expect((await check("write")).isAllowed).toBe(true);

    // check alice's access through an app she lets read pages alone
    const app = principal.installation.reference(spaceId, APP_INSTALLATION);
    const access = new TestAccess(database, world);
    await access.replicateGrant(principal.user.reference(Scope.universe.id, users.alice), app, [
        { permission: page.permission("read"), scope: spaceId },
    ]);
    await access.approve(app);
    const through = (permission: string) =>
        store.check(userContext(users.alice, spaceId, { environment: world }).access(), {
            scope: spaceId,
            object: page.reference(spaceId, onboarding.id),
            permission,
            actor: app,
        });
    const [read, write] = [await through("read"), await through("write")];
    expect([read.isAllowed, read.gate, write.isAllowed, write.gate]).toEqual([
        true,
        undefined,
        false,
        "grant",
    ]);
});

test("limit a page and the pages below it", async () => {
    // build a tree of three pages and share it
    const world = testSimulation().environment("test");
    const { as, store } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);
    const bob = as(users.bob).client(pagesPackage);
    const create = (title: string, parentId?: Identifier<"page">) =>
        alice.page.create({
            spaceId,
            title,
            ...(parentId === undefined ? {} : { parent: { id: parentId } }),
        });
    const handbook = await create("Handbook");
    const onboarding = await create("Onboarding", handbook.id);
    const week = await create("First week", onboarding.id);
    const grant = (id: Identifier<"page">, given: ObjectReference, user: Identifier<"user">) =>
        alice.relationship.create({
            object: page.reference(spaceId, id),
            role: given,
            subject: principal.user.reference("universe", user),
        });
    await grant(handbook.id, Role.EDITOR, users.bob);
    await grant(onboarding.id, Role.VIEWER, users.carol);

    // read who reads each page
    const reads = async () => {
        const pages = { handbook, onboarding, week };
        const people = { bob: users.bob, carol: users.carol };
        const access = userContext(users.alice, spaceId, { environment: world }).access();
        const found: Record<string, Record<string, boolean>> = {};
        for (const [name, each] of Object.entries(pages)) {
            found[name] = {};
            for (const [person, user] of Object.entries(people)) {
                const decision = await store.check(access, {
                    scope: spaceId,
                    object: page.reference(spaceId, each.id),
                    permission: "read",
                    subject: principal.user.reference("universe", user),
                });
                found[name][person] = decision.isAllowed;
            }
        }

        return found;
    };
    const inherited = await reads();

    // limit the middle page, which an editor of the tree cannot do
    const current = await alice.page.get({ scope: spaceId, id: onboarding.id });
    const refused = await refusal(
        bob.page.update({
            spaceId,
            id: onboarding.id,
            revision: current.revision,
            inheritance: "limit",
        }),
    );
    const limited = await alice.page.update({
        spaceId,
        id: onboarding.id,
        revision: current.revision,
        inheritance: "limit",
    });
    const cut = await reads();
    const listed = (await bob.page.findMany({ scope: spaceId }))
        .map((each) => each.title)
        .toSorted();

    // open it again
    await alice.page.update({
        spaceId,
        id: onboarding.id,
        revision: limited.revision,
        inheritance: "inherit",
    });
    const reopened = await reads();

    // expect the limited page to keep its own sharing and pass it down, and nothing from above
    const all = { bob: true, carol: false };
    expect({ inherited, refused, cut, listed, reopened }).toEqual({
        inherited: {
            handbook: all,
            onboarding: { bob: true, carol: true },
            week: { bob: true, carol: true },
        },
        refused: ["FORBIDDEN", "FIELD_DENIED", "field 'inheritance' is forbidden: not writable"],
        cut: {
            handbook: all,
            onboarding: { bob: false, carol: true },
            week: { bob: false, carol: true },
        },
        listed: ["Handbook"],
        reopened: {
            handbook: all,
            onboarding: { bob: true, carol: true },
            week: { bob: true, carol: true },
        },
    });
});

test("share a page through a role giving only sharing", async () => {
    // let bob read and share alice's plan, without editing or managing it
    const world = testSimulation().environment("test");
    const { as, store, database } = await servePages(world);
    await new TestAccess(database, world).replicateOwner(
        space.reference(Scope.universe.id, spaceId),
        principal.user.reference("universe", users.alice),
        1,
    );
    const alice = as(users.alice).client(pagesPackage);
    const bob = as(users.bob).client(pagesPackage);
    const sharer = await alice.role.create({
        scope: spaceId,
        name: "sharer",
        description: "Reads and shares pages",
        permissions: [page.permission("read"), page.permission("share")],
    });
    const plan = await alice.page.create({ spaceId, title: "Plan" });
    const carol = principal.user.reference("universe", users.carol);
    await alice.relationship.create({
        object: page.reference(spaceId, plan.id),
        role: role.reference(sharer.scope, sharer.id),
        subject: principal.user.reference("universe", users.bob),
    });

    // share it on as bob: as a viewer, as an editor, and limit it
    const viewer = await bob.relationship.create({
        object: page.reference(spaceId, plan.id),
        role: Role.VIEWER,
        subject: carol,
    });
    const editor = await refusal(
        bob.relationship.create({
            object: page.reference(spaceId, plan.id),
            role: Role.EDITOR,
            subject: carol,
        }),
    );
    const limit = await refusal(
        bob.page.update({ spaceId, id: plan.id, revision: plan.revision, inheritance: "limit" }),
    );
    const reads = await store.check(
        userContext(users.alice, spaceId, { environment: world }).access(),
        {
            scope: spaceId,
            object: page.reference(spaceId, plan.id),
            permission: "read",
            subject: carol,
        },
    );

    // expect bob to give only what he has
    const denied = (permission: string) => [
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'page.${permission}' is forbidden: user 'universe/${users.bob}' cannot ${permission} page '${spaceId}/${plan.id}'`,
    ];
    expect({ viewer: viewer.id.length > 0, editor, limit, reads: reads.isAllowed }).toEqual({
        viewer: true,
        editor: denied("comment"),
        limit: denied("write"),
        reads: true,
    });
});

test("list a page shared through a wildcard role", async () => {
    // let bob read alice's plan through a role giving every type of the package `read`
    const world = testSimulation().environment("test");
    const { as, database } = await servePages(world);
    await new TestAccess(database, world).replicateOwner(
        space.reference(Scope.universe.id, spaceId),
        principal.user.reference("universe", users.alice),
        1,
    );
    const alice = as(users.alice).client(pagesPackage);
    const bob = as(users.bob).client(pagesPackage);
    const reader = await alice.role.create({
        scope: spaceId,
        name: "reader",
        description: "Reads everything in the pages package",
        permissions: [{ ...page.permission("read"), type: null }],
    });
    const plan = await alice.page.create({ spaceId, title: "Plan" });
    await alice.page.create({ spaceId, title: "Notes" });
    await alice.relationship.create({
        object: page.reference(spaceId, plan.id),
        role: role.reference(reader.scope, reader.id),
        subject: principal.user.reference("universe", users.bob),
    });

    // list as bob, who reads only the page the role is bound on
    const listed = (await bob.page.findMany({ scope: spaceId })).map((item) => item.title);
    expect(listed).toEqual(["Plan"]);
});

test("share a page with an email", async () => {
    // serve alice's pages
    const world = testSimulation().environment("test");
    const { as, store } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);
    const dana = Contact.subject(Contact.email("dana@example.test"));
    const plan = await alice.page.create({ spaceId, title: "Plan" });

    // check the email's access to the page
    const check = (permission: string) =>
        store.check(userContext(users.alice, spaceId, { environment: world }).access(), {
            scope: spaceId,
            object: page.reference(spaceId, plan.id),
            permission,
            subject: dana,
        });
    const before = (await check("read")).isAllowed;

    // grant the email edit access before it signs up
    await alice.relationship.create({
        object: page.reference(spaceId, plan.id),
        role: Role.EDITOR,
        subject: dana,
    });

    // expect the email to read and write the page once granted
    const read = (await check("read")).isAllowed;
    const write = (await check("write")).isAllowed;
    expect({ before, read, write }).toEqual({
        before: false,
        read: true,
        write: true,
    });
});

test("add a role on sharing again, and change one in place", async () => {
    // share a page with dana's email
    const world = testSimulation().environment("test");
    const { as } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);
    const dana = Contact.subject(Contact.email("dana@example.test"));
    const plan = await alice.page.create({ spaceId, title: "Plan" });
    const object = page.reference(spaceId, plan.id);
    const viewer = await alice.relationship.create({
        object,
        role: Role.VIEWER,
        subject: dana,
    });

    // list dana's roles on the page
    const roles = async () =>
        (
            await alice.relationship.findMany({
                scope: spaceId,
                where: { objectKey: ObjectReference.key(object) },
            })
        )
            .flatMap((row) =>
                row.subject.id === dana.id && row.roleId !== null ? [row.roleId] : [],
            )
            .toSorted((one, other) => one.localeCompare(other));

    // share it again as an editor, then change the viewer role to commenter
    await alice.relationship.create({ object, role: Role.EDITOR, subject: dana });
    const added = await roles();
    await alice.relationship.update({
        scope: spaceId,
        id: viewer.id,
        role: Role.COMMENTER,
    });
    const changed = await roles();

    // the roles add up, and a change replaces one role
    expect({ added, changed }).toEqual({
        added: [Role.VIEWER.id, Role.EDITOR.id].toSorted((one, other) => one.localeCompare(other)),
        changed: [Role.COMMENTER.id, Role.EDITOR.id].toSorted((one, other) =>
            one.localeCompare(other),
        ),
    });
});

test("call verbs taken off a collection", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const { as } = await servePages(world);

    // create and get a page through verbs taken off the collection by name, as generic callers do
    const collection = as(users.alice).client(pagesPackage).page;
    const create: unknown = Reflect.get(collection, "create");
    const get: unknown = Reflect.get(collection, "get");
    if (typeof create !== "function" || typeof get !== "function") {
        throw new TypeError("the page collection lacks create or get");
    }
    const made: unknown = await Reflect.apply(create, undefined, [{ spaceId, title: "Handbook" }]);
    const id = schema.string().parse(schema.jsonObject().parse(made)["id"]);
    const read: unknown = await Reflect.apply(get, undefined, [{ scope: spaceId, id }]);

    expect(schema.jsonObject().parse(read)["title"]).toBe("Handbook");
});

test("build trees offline", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { as } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);
    const device = await openDevice(world, users.alice, as(users.alice).connect(pagesPackage));

    // create a tree of three pages in one mutation, shown before the server executes it
    const tree = device.client.$mutation(async (mutation) => {
        const pages = mutation.collection(page);
        const handbook = await pages.create({ title: "Handbook" });
        const onboarding = await pages.create({ title: "Onboarding", parent: { id: handbook.id } });
        const week = await pages.create({ title: "First week", parent: { id: onboarding.id } });

        return { handbook, onboarding, week };
    });
    const { handbook, onboarding, week } = await tree.predicted;
    expect([await device.titles(), await device.titles(onboarding.id)]).toEqual([
        ["Handbook"],
        ["First week"],
    ]);
    await tree;
    expect(
        (await alice.page.findMany({ scope: spaceId })).map((item) => item.title).toSorted(),
    ).toEqual(["First week", "Handbook", "Onboarding"]);

    // move a page to the root, first there, and refuse a move into its subtree before queueing it
    const moved = device.client.page.move({ id: week.id, parent: null, after: null });
    await moved.predicted;
    expect(await device.titles()).toEqual(["First week", "Handbook"]);
    await moved;
    expect(await device.titles()).toEqual(["First week", "Handbook"]);
    const cycle = device.client.page.move({ id: handbook.id, parent: { id: onboarding.id } });
    expect(await refusal(cycle.predicted)).toEqual([
        "BAD_REQUEST",
        "MOVE_INVALID",
        "move of page is invalid: must stay outside its own subtree",
    ]);
    expect(await refusal(cycle)).toEqual([
        "BAD_REQUEST",
        "MOVE_INVALID",
        "move of page is invalid: must stay outside its own subtree",
    ]);
    expect(await device.client.$prediction.pending(device.client.$database)).toEqual([]);

    // trash and restore a page, shown at once and confirmed by the server
    const trashed = device.client.page.delete({ id: week.id });
    await trashed.predicted;
    expect(await device.titles()).toEqual(["Handbook"]);
    await trashed;
    expect(
        (await alice.page.findMany({ scope: spaceId, deleted: "only" })).map((item) => item.title),
    ).toEqual(["First week"]);
    const restored = device.client.page.restore({ id: week.id });
    await restored.predicted;
    expect(await device.titles()).toEqual(["First week", "Handbook"]);
    await restored;
    expect(device.errors).toEqual([]);
});

test("follow a shared tree", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { as } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);

    // share a tree of four pages with bob as a viewer
    const create = (title: string, parentId?: string) =>
        alice.page.create({
            spaceId,
            title,
            ...(parentId === undefined
                ? {}
                : { parent: { id: schema.identifier("page").parse(parentId) } }),
        });
    const handbook = await create("Handbook");
    const onboarding = await create("Onboarding", handbook.id);
    const week = await create("First week", onboarding.id);
    await create("Day one", week.id);
    await alice.relationship.create({
        object: page.reference(spaceId, handbook.id),
        role: Role.VIEWER,
        subject: principal.user.reference("universe", users.bob),
    });

    // replicate the shared tree on bob's device
    const device = await openDevice(world, users.bob, as(users.bob).connect(pagesPackage));
    const titles = async () => {
        const rows = await device.client.$database
            .select({ title: page.table.title })
            .from(page.table);

        return rows.map((row) => row.title).toSorted();
    };
    await expect.poll(titles).toEqual(["Day one", "First week", "Handbook", "Onboarding"]);

    // drop and regain a subtree when it moves out of and into the shared tree
    await alice.page.move({
        spaceId,
        id: week.id,
        parent: null,
    });
    await expect.poll(titles).toEqual(["Handbook", "Onboarding"]);
    await alice.page.move({
        spaceId,
        id: week.id,
        parent: { id: onboarding.id },
    });
    await expect.poll(titles).toEqual(["Day one", "First week", "Handbook", "Onboarding"]);
    expect(device.errors).toEqual([]);
});

test("list ancestors and descendants", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { as } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);

    // nest a guide under a handbook, and a chapter under the guide
    const create = async (title: string, parentId?: string) =>
        alice.page.create({
            spaceId,
            title,
            ...(parentId === undefined
                ? {}
                : { parent: { id: schema.identifier("page").parse(parentId) } }),
        });
    const handbook = await create("Handbook");
    const guide = await create("Guide", handbook.id);
    const chapter = await create("Chapter", guide.id);

    // list the top page with every page below it, and the deepest with every page above it
    const tops = await alice.page.findMany({
        scope: spaceId,
        where: { parent: { isNull: true } },
        with: { descendants: { orderBy: { title: "asc" } as const } },
    });
    const deepest = await alice.page.findMany({
        scope: spaceId,
        where: { title: "Chapter" },
        with: { ancestors: {} },
    });
    expect([
        tops.map((item) => item.title),
        includedTitles(tops, "descendants", handbook.id),
        includedTitles(deepest, "ancestors", chapter.id).toSorted(),
    ]).toEqual([["Handbook"], ["Chapter", "Guide"], ["Guide", "Handbook"]]);

    // list the pages by a condition on their parent, each with its parent
    const below = await alice.page.findMany({
        scope: spaceId,
        where: { parent: { title: { in: ["Handbook", "Guide"] } } },
        orderBy: { title: "asc" },
        with: { parent: true },
    });
    expect(below.map((item) => [item.title, item.parent?.title])).toEqual([
        ["Chapter", "Guide"],
        ["Guide", "Handbook"],
    ]);
});

test("follow a growing tree", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { as } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);
    const { client: device } = await openDevice(
        world,
        users.alice,
        as(users.alice).connect(pagesPackage),
    );
    const handbook = await alice.page.create({
        spaceId,
        title: "Handbook",
    });

    // follow the top pages with every page below them, read once and live
    const tops = device.page
        .findMany({
            where: { parent: { id: { isNull: true } } },
            with: { descendants: { orderBy: { title: "asc" } } },
        })
        .subscribe();
    await tops.ready;
    const controller = new AbortController();
    const watched = Subscription.watch(tops, controller.signal);
    const next = async () => {
        const read = await watched.next();
        if (read.done === true) {
            throw new TypeError("the watched pages ended");
        }

        return shelf(read.value.value);
    };
    expect(await next()).toEqual([["Handbook", []]]);

    // grow the tree two levels, watching until both show
    const guide = await device.page.create({
        parent: { id: schema.identifier("page").parse(handbook.id) },
        title: "Guide",
    }).predicted;
    await watched.next();
    await device.page.create({ parent: { id: guide.id }, title: "Chapter" }).predicted;
    let shown = await next();
    while (shown[0]?.[1].length !== 2) {
        shown = await next();
    }
    expect([shown, shelf(await tops.read())]).toEqual([
        [["Handbook", ["Chapter", "Guide"]]],
        [["Handbook", ["Chapter", "Guide"]]],
    ]);
    controller.abort();
});

/** Read the titles of the rows a found row includes under a name. */
function includedTitles(
    found: readonly Readonly<Record<string, unknown>>[],
    name: string,
    id: string,
): string[] {
    const item = found.find((each) => each["id"] === id);

    return TITLED_ROWS.parse(present(item, `the found row ${id}`)[name]).map((row) => row.title);
}

/** Read the top pages' titles, each with the titles of the pages below it. */
function shelf(
    rows: readonly {
        readonly title: string;
        readonly descendants: readonly { readonly title: string }[];
    }[],
): [string, string[]][] {
    return rows.map((row) => [row.title, row.descendants.map((below) => below.title)]);
}

/** Write each failed tuple of an explanation on one line, after why it failed. */
function nodeLines(node: ExplanationNode): string[] {
    switch (node.kind) {
        case "tuple":
            return [`${node.failure ?? "allowed"}: ${pathLine(node.steps)}`];
        case "some":
        case "all":
            return node.nodes.flatMap((each) => nodeLines(each));
        case "except":
            return [...nodeLines(node.include), ...nodeLines(node.exclude)];
        case "condition":
            return [`condition: ${node.on}`];
    }
}

/** Write an explained path on one line, a step by its name and object. */
function pathLine(steps: readonly ExplanationStep[]): string {
    return steps.map((step) => `${step.name} ${step.object.type} ${step.object.id}`).join(" / ");
}

test("undo an editor's update of a shared page", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const { as } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);

    // share a page with bob as an editor
    const handbook = await alice.page.create({ spaceId, title: "Handbook" });
    await alice.relationship.create({
        object: page.reference(spaceId, handbook.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });

    // rename it on bob's device, then undo the rename there
    const device = await openDevice(world, users.bob, as(users.bob).connect(pagesPackage));
    const title = async () => (await alice.page.get({ scope: spaceId, id: handbook.id })).title;
    await expect.poll(() => device.titles()).toEqual(["Handbook"]);
    await device.client.page.update({ id: handbook.id, title: "Guide" });
    const renamed = await title();
    await device.client.$undoStack.undo();
    await expect.poll(title).toBe("Handbook");

    expect({ renamed, titles: await device.titles(), errors: device.errors }).toEqual({
        renamed: "Guide",
        titles: ["Handbook"],
        errors: [],
    });
});

test("refuse undoing another caller's request", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const { as, store } = await servePages(world);
    const alice = as(users.alice).client(pagesPackage);

    // create a page as alice under a known request
    const request = RequestId.create(world);
    const caller = (user: Identifier<"user">) =>
        userContext(user, spaceId, { environment: world }).access();
    const [created] = await store.mutate(caller(users.alice), {
        id: request,
        calls: [page.call("create", { spaceId, title: "Handbook" })],
    });
    const { id } = schema.looseObject({ id: schema.identifier("page") }).parse(created);
    await alice.relationship.create({
        object: page.reference(spaceId, id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });

    // undo it as bob, then as alice, who made the request
    const undo = (user: Identifier<"user">) =>
        store.mutate(caller(user), {
            id: RequestId.create(world),
            calls: [page.record("undo", { id, request }, spaceId)],
        });
    const refused = await refusal(undo(users.bob));
    await undo(users.alice);
    const trashed = await alice.page.findMany({ scope: spaceId, deleted: "only" });

    expect({ refused, trashed: trashed.map((row) => row.id) }).toEqual({
        refused: ["NOT_FOUND", "REQUEST_NOT_FOUND", `request '${request}' not found`],
        trashed: [id],
    });
});
