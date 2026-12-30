import { principal, Role } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { TaskGroup } from "@destack/environment";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Identifier, PlainDate, TimeZone } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { createRouterClient } from "@orpc/server";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import {
    authored,
    comment,
    defineObject,
    definePackage,
    field,
    nested,
    searchable,
    shareable,
    templated,
} from "../index.ts";
import { role } from "../access/index.ts";
import { Subscription } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import objectPackage from "../package.ts";
import { defineServer } from "../server/implementation.ts";
import {
    installation,
    settleControl,
    testIdentity,
    testInstalled,
    testLocal,
    TestObjectStore,
    testServerContext,
    testSimulation,
} from "../test/index.ts";
import { userContext, users } from "../../tests/fixture/user.ts";

/** The package of the pages, as an app of its own. */
const WIKI = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-000000000901",
    name: "@example/wiki",
    version: "2026.9.0",
});

/** A page people copy, save as a template and revert, its sub-pages nested in it. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`Page`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        attachments: [comment.attach({ by: "comment" })],
        traits: [
            nested({ in: "self", optional: true, delete: "trash", add: "write", move: "write" }),
            authored({ by: "write" }),
            searchable({ text: ["title"] }),
            shareable({}),
            templated({ by: "read" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update(),
        copy: method.copy(),
    }),
    { package: WIKI },
);

/** A diary, which starts private to whoever writes it. */
const diary = defineObject(
    {
        name: "diary",
        plural: "diaries",
        title: t`Diary`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        traits: [shareable({ access: "private" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update({ permission: "manage" }),
    }),
    { package: WIKI },
);

/** The app of the pages and diaries. */
const wikiPackage = definePackage({ ...testIdentity, objects: [page, diary] }, { package: WIKI });

/** The platform's own types beside the installations of the space. */
const hostPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), installation],
});

/** The people of the space: its owner, a listed editor, a listed viewer and an unlisted editor. */
const PEOPLE = ["alice", "carol", "dave", "bob"] as const;

/** Open a space whose owner lists carol and dave on one page. */
async function openPrivate() {
    // serve the pages as an app installed in the space, beside the platform's types
    const simulation = testSimulation();
    const environment = simulation.environment("store");
    const space = principal.space.reference(
        Scope.universe.id,
        Identifier.create("space", environment),
    );
    const server = await testServerContext(wikiPackage, space.id, environment);
    const objects = await TestObjectStore.open({
        simulation,
        scope: space,
        packages: [
            hostPackage,
            ...testInstalled(server, [testLocal(defineServer(wikiPackage, {}))]),
        ],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const installed = Table.completeRow(installation.table, {
        id: server.installation,
        scope,
        createdAt: 0,
        updatedAt: 0,
        packageId: page.package.id,
        name: server.name,
    });
    await objects.database.transaction(async (transaction) => {
        await transaction.insert(installation.table).values(installed);
    });

    // give the app and each person their role on the space
    const access = new TestAccess(objects.database, objects.environment);
    for (const [subject, given] of [
        [principal.installation.reference(scope, server.installation), Role.EDITOR],
        [principal.user.reference(Scope.universe.id, users.bob), Role.EDITOR],
        [principal.user.reference(Scope.universe.id, users.carol), Role.EDITOR],
        [principal.user.reference(Scope.universe.id, users.dave), Role.VIEWER],
    ] as const) {
        await access.relate({
            id: Identifier.create("relationship", objects.environment),
            object: principal.space.reference(Scope.universe.id, scope),
            role: given.id,
            subject,
            createdAt: 0,
            expiresAt: null,
        });
    }

    // make a page with a sub-page private to carol, who edits it, and dave, who views it
    const as = (user: keyof typeof users) => {
        const caller = objects.as(users[user]);
        const { relationship, template } = caller.client(hostPackage);

        const { page: pages, diary: diaries } = caller.client(wikiPackage);

        return { page: pages, diary: diaries, relationship, template };
    };
    const alice = as("alice");
    const { id } = await alice.page.create({ scope, title: "secret", access: "private" });
    const parent = page.reference(scope, id);
    const child = await alice.page.create({ scope, parent, title: "secret child" });
    for (const [user, given] of [
        [users.carol, Role.EDITOR],
        [users.dave, Role.VIEWER],
    ] as const) {
        await alice.relationship.create({
            object: parent,
            role: role.reference(scope, given.id),
            subject: principal.user.reference(Scope.universe.id, user),
        });
    }

    // list and search the pages each person sees, templates left out
    const see = async () => {
        await settleControl(objects.store);
        const seen = await Promise.all(
            PEOPLE.map(async (user) => {
                const rows = await as(user).page.findMany({ scope, templates: "exclude" });
                const caller = userContext(users[user], scope, {
                    environment: objects.environment,
                }).access();
                const { hits } = await objects.store.search(caller, scope, "secret", { limit: 50 });

                return [
                    user,
                    { titles: rows.map(({ title }) => title).toSorted(), found: hits.length },
                ] as const;
            }),
        );

        return Object.fromEntries(seen);
    };

    return { objects, scope, id, childId: child.id, as, see };
}

/** Write the refusal of something the caller cannot see. */
function missing(type: string, id: string): readonly string[] {
    return ["NOT_FOUND", "OBJECT_NOT_FOUND", `${type} '${id}' not found`];
}

/** Write the refusal of a page a person of the space cannot write, dave by default. */
function refused(target: string, user: "dave" | "heidi" = "dave"): readonly string[] {
    return [
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'page.write' is forbidden: user 'universe/${users[user]}' cannot write ${target}`,
    ];
}

/** The refusal of a new page for a person who sees nothing at the top of the space. */
const hidden = ["NOT_FOUND", "OBJECT_NOT_FOUND", "page not found"];

/** What a person sees: the titles they list, and how many a search finds. */
const seen = (...titles: readonly string[]) => ({ titles, found: titles.length });

test("create a page only where the space or the parent page allows it", async () => {
    const { objects, scope, id, as, see } = await openPrivate();
    await using _objects = objects;
    const parent = page.reference(scope, id);

    // let heidi comment in the space, and grace edit the one page as its guest
    const access = new TestAccess(objects.database, objects.environment);
    await access.relate({
        id: Identifier.create("relationship", objects.environment),
        object: principal.space.reference(Scope.universe.id, scope),
        role: Role.COMMENTER.id,
        subject: principal.user.reference(Scope.universe.id, users.heidi),
        createdAt: 0,
        expiresAt: null,
    });
    await as("alice").relationship.create({
        object: parent,
        role: role.reference(scope, Role.EDITOR.id),
        subject: principal.user.reference(Scope.universe.id, users.grace),
    });

    // create an open page, a private one and a sub-page as each person, frank a stranger to the space
    const create = async (user: keyof typeof users) => {
        const { page: pages } = as(user);

        return [
            await refusal(pages.create({ scope, title: `secret of ${user}` })),
            await refusal(
                pages.create({ scope, title: `secret of ${user} alone`, access: "private" }),
            ),
            await refusal(pages.create({ scope, parent, title: `secret below by ${user}` })),
        ];
    };
    const created = {
        carol: await create("carol"),
        bob: await create("bob"),
        dave: await create("dave"),
        heidi: await create("heidi"),
        grace: await create("grace"),
        frank: await create("frank"),
    };

    // push two pages in one mutation as the viewer's device does
    const { environment } = objects;
    const context = userContext(users.dave, scope, { environment });
    const device = createRouterClient({ store: objects.store.procedures() }, { context });
    const calls = ["secret of a device", "secret of a device too"].map((title) => {
        const { type } = page.call("create", { scope, title });
        const release = page.package.version;

        return { type, method: "create", release, edition: 1, input: { scope, title } };
    });
    const mutations = [{ id: RequestId.create(environment), calls }];
    const { outcomes } = await device.store.push({ scope, mutations, isQueued: true });

    // expect the viewer refused, and the page and its type hidden from whoever cannot see them
    const [, , forbidden] = refused(`a new page in '${scope}'`);
    expect(
        outcomes.map(({ outcome }) => ("error" in outcome ? outcome.error.message : "done")),
    ).toEqual([forbidden]);
    expect(created).toEqual({
        carol: ["done", "done", "done"],
        bob: ["done", "done", missing("page", id)],
        dave: [
            refused(`a new page in '${scope}'`),
            refused(`a new page in '${scope}'`),
            refused(`page '${scope}/${id}'`),
        ],
        heidi: [
            refused(`a new page in '${scope}'`, "heidi"),
            refused(`a new page in '${scope}'`, "heidi"),
            missing("page", id),
        ],
        grace: [hidden, hidden, "done"],
        frank: [hidden, hidden, missing("page", id)],
    });
    expect((await see())["alice"]).toEqual(
        seen(
            "secret",
            "secret below by carol",
            "secret below by grace",
            "secret child",
            "secret of bob",
            "secret of bob alone",
            "secret of carol",
            "secret of carol alone",
        ),
    );
});

test("start a diary private to its writer", async () => {
    const { objects, scope, as } = await openPrivate();
    await using _objects = objects;

    // write a diary as an editor of the space, and read it before and after opening it to the space
    const see = async () =>
        await Promise.all(
            PEOPLE.map(async (user) => [
                user,
                (await as(user).diary.findMany({ scope })).map(({ title }) => title),
            ]),
        );
    const { id } = await as("bob").diary.create({ scope, title: "Monday" });
    const before = await see();
    await as("bob").diary.update({ scope, id, access: "open" });

    // expect the space's owner to see it always, and the others once it is open
    expect([before, await see()]).toEqual([
        [
            ["alice", ["Monday"]],
            ["carol", []],
            ["dave", []],
            ["bob", ["Monday"]],
        ],
        PEOPLE.map((user) => [user, ["Monday"]]),
    ]);
});

test("check on a device whether its person may create a page", async () => {
    const { objects, scope } = await openPrivate();
    await using _objects = objects;

    // follow the pages on a device of an editor, a viewer and a stranger
    const { environment } = objects;
    const open = async (user: "carol" | "dave" | "frank") => {
        const storage = await TestDatabase.create(DeviceReplica.tables({ page }), {
            environment,
            dialect: "sqlite",
            storage: "file",
        });
        await DeviceReplica.migrate(storage.database, scope, { page });
        const device = await DeviceReplica.open({
            environment,
            database: storage.database,
            objects: { page },
            scope,
            caller: principal.user.reference(Scope.universe.id, users[user]),
            remote: objects.as(users[user]).connect(wikiPackage),
        });
        const tasks = new TaskGroup();
        tasks.run((signal) => device.$push(signal));
        tasks.run((signal) => device.$follow(signal));
        onTestFinished(async () => {
            await tasks.close();
            await device.$close();
            await storage.close();
        });

        return device;
    };
    const [carol, dave, frank] = [await open("carol"), await open("dave"), await open("frank")];

    // check a new page in the space on each
    const checked = {
        carol: await carol.$check(page, null, "write").read(),
        dave: await dave.$check(page, null, "write").read(),
        frank: await frank.$check(page, null, "write").read(),
    };

    // follow the check of the viewer as they become an editor of the space
    const following = Subscription.watch(
        dave.$check(page, null, "write"),
        objects.clock.timeout(5000),
    );
    const first = await following.next();
    const before = first.done === true ? undefined : first.value.value;
    await new TestAccess(objects.database, environment).relate({
        id: Identifier.create("relationship", environment),
        object: principal.space.reference(Scope.universe.id, scope),
        role: Role.EDITOR.id,
        subject: principal.user.reference(Scope.universe.id, users.dave),
        createdAt: 0,
        expiresAt: null,
    });
    let after: boolean | undefined;
    for await (const { value } of following) {
        after = value;
        if (value) {
            break;
        }
    }

    // follow the check of a page before it is created
    const id = page.generateId(environment);
    const arriving = Subscription.watch(
        carol.$check(page, id, "write"),
        objects.clock.timeout(5000),
    );
    const early = await arriving.next();
    const reading = carol.page.findMany().subscribe();
    onTestFinished(() => reading.close());
    await reading.read();
    await objects.as(users.carol).client(wikiPackage).page.create({ id, scope, title: "Late" });
    let arrived: boolean | undefined;
    for await (const { value } of arriving) {
        arrived = value;
        if (value) {
            break;
        }
    }

    // expect the answers the home gives a creation, and the page's once it arrives
    expect({
        checked,
        before,
        after,
        missing: early.done === true ? undefined : early.value.value,
        arrived,
    }).toEqual({
        checked: { carol: true, dave: false, frank: false },
        before: false,
        after: true,
        missing: false,
        arrived: true,
    });
});

test("move a sub-page to the top only for a person who may create there", async () => {
    const { objects, scope, id, as, see } = await openPrivate();
    await using _objects = objects;

    // let grace edit an open page of the space and write a sub-page as its guest
    const { page: pages, relationship } = as("alice");
    const open = await pages.create({ scope, title: "secret plan" });
    await relationship.create({
        object: page.reference(scope, open.id),
        role: role.reference(scope, Role.EDITOR.id),
        subject: principal.user.reference(Scope.universe.id, users.grace),
    });
    const parent = page.reference(scope, open.id);
    const child = await as("grace").page.create({ scope, parent, title: "secret pay" });

    // move it to the top and into a page she cannot see as grace, then to the top as an editor
    const move = async (user: keyof typeof users, to: typeof parent | null) =>
        await refusal(as(user).page.move({ scope, id: child.id, parent: to }));
    const moved = {
        top: await move("grace", null),
        unseen: await move("grace", page.reference(scope, id)),
        editor: await move("bob", null),
    };

    // expect the space and the other page to refuse the guest
    expect({ moved, bob: (await see())["bob"] }).toEqual({
        moved: {
            top: hidden,
            unseen: missing("page", id),
            editor: "done",
        },
        bob: seen("secret pay", "secret plan"),
    });
});

test("copy a private page for the person who copies it alone", async () => {
    const { objects, scope, id, as, see } = await openPrivate();
    await using _objects = objects;

    // copy the page as an editor of the space who sees it, and manage the copy
    const { page: pages } = as("carol");
    const copy = await pages.copy({ scope, id, title: "secret of carol" });
    await pages.update({ scope, id: copy.id, access: "open" });
    await pages.update({ scope, id: copy.id, access: "private" });

    // copy it as a viewer of the space, and as an editor who cannot see it
    const viewer = await refusal(as("dave").page.copy({ scope, id, title: "secret of dave" }));
    const denied = await refusal(as("bob").page.copy({ scope, id, title: "secret of bob" }));

    // expect the copy with its sub-page to show to its owner and the space's owner alone
    const listed = ["secret", "secret child"];
    expect({ viewer, denied, seen: await see() }).toEqual({
        viewer: refused(`a new page in '${scope}'`),
        denied: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'page.read' is forbidden: user 'universe/${users.bob}' cannot read page '${scope}/${id}'`,
        ],
        seen: {
            alice: seen(...listed, "secret child", "secret of carol"),
            carol: seen(...listed, "secret child", "secret of carol"),
            dave: seen(...listed),
            bob: seen(),
        },
    });
});

test("copy a page without the private sub-page the person cannot see", async () => {
    const { objects, scope, as, see } = await openPrivate();
    await using _objects = objects;
    const { page: pages } = as("alice");

    // copy an open page with a private sub-page, as its owner and as another editor
    const { id } = await pages.create({ scope, title: "secret plan" });
    const parent = page.reference(scope, id);
    await pages.create({ scope, parent, title: "secret pay", access: "private" });
    await pages.copy({ scope, id, title: "secret copy" });
    await as("bob").page.copy({ scope, id, title: "secret other" });

    // expect both private sub-pages to show to the space's owner alone
    const open = ["secret copy", "secret other", "secret plan"];
    const own = ["secret", "secret child"];
    expect(await see()).toEqual({
        alice: seen(
            ...own,
            "secret copy",
            "secret other",
            "secret pay",
            "secret pay",
            "secret plan",
        ),
        carol: seen(...own, ...open),
        dave: seen(...own, ...open),
        bob: seen(...open),
    });
});

test("save a private template in a private page", async () => {
    const { objects, scope, childId, as, see } = await openPrivate();
    await using _objects = objects;

    // save the sub-page as a template, and create from it as its owner and as others
    const saved = await as("carol").page.saveTemplate({ scope, id: childId, title: "plan" });
    const use = async (user: (typeof PEOPLE)[number]) =>
        await refusal(as(user).page.create({ scope, title: `secret of ${user}`, template: saved }));
    const used = { carol: await use("carol"), dave: await use("dave"), bob: await use("bob") };

    // list the titles of the templates each person sees
    const templates = await Promise.all(
        PEOPLE.map(async (user) => {
            const rows = await as(user).template.findMany({ scope });

            return [user, rows.map(({ title }) => title)];
        }),
    );

    // expect the template and what it creates to show to their owner and the space's owner alone
    const listed = ["secret", "secret child"];
    expect({ used, templates, seen: await see() }).toEqual({
        used: {
            carol: "done",
            dave: refused(`a new page in '${scope}'`),
            bob: missing("template", saved.id),
        },
        templates: [
            ["alice", ["plan"]],
            ["carol", ["plan"]],
            ["dave", []],
            ["bob", []],
        ],
        seen: {
            alice: seen(...listed, "secret of carol"),
            carol: seen(...listed, "secret of carol"),
            dave: seen(...listed),
            bob: seen(),
        },
    });
});

test("repeat a private page for the person who repeats it", async () => {
    const { objects, scope, id, as, see } = await openPrivate();
    await using _objects = objects;

    // repeat the page every day from tomorrow, and reach the first day
    const today = TimeZone.date("UTC", objects.environment.clock.now());
    const startsOn = PlainDate.add(today, { days: 1 });
    await as("carol").page.repeat({
        scope,
        id,
        title: "secret daily",
        timing: {
            timing: "calendar",
            rule: { frequency: "daily" },
            startsOn,
            at: "09:00",
            timezone: "UTC",
        },
    });
    await settleControl(objects.store);
    await objects.simulation.jump(TimeZone.instant("UTC", startsOn, "09:00"));

    // expect the new page with its sub-page to show to carol and the space's owner alone
    const listed = ["secret", "secret child"];
    expect(await see()).toEqual({
        alice: seen(...listed, "secret child", "secret daily"),
        carol: seen(...listed, "secret child", "secret daily"),
        dave: seen(...listed),
        bob: seen(),
    });
});

test("revert and restore a page without opening it", async () => {
    const { objects, scope, as, see } = await openPrivate();
    await using _objects = objects;
    const { page: pages, relationship } = as("alice");

    // make a page carol edits private after it was open
    const { id } = await pages.create({ scope, title: "secret plan" });
    await relationship.create({
        object: page.reference(scope, id),
        role: role.reference(scope, Role.EDITOR.id),
        subject: principal.user.reference(Scope.universe.id, users.carol),
    });
    const at = await objects.database.log.position();
    await pages.update({ scope, id, title: "secret pay", access: "private" });

    // revert it as its editor, then delete and restore it
    await as("carol").page.revert({ scope, id, at });
    const reverted = await see();
    await pages.delete({ scope, id });
    await pages.restore({ scope, id });

    // expect the earlier title, still for the listed people alone
    const listed = ["secret", "secret child"];
    const expected = {
        alice: seen(...listed, "secret plan"),
        carol: seen(...listed, "secret plan"),
        dave: seen(...listed),
        bob: seen(),
    };
    expect({ reverted, restored: await see() }).toEqual({ reverted: expected, restored: expected });
});

test("refuse a page created in another person's name", async () => {
    const { objects, scope, id, as } = await openPrivate();
    await using _objects = objects;

    // give an owner to a creation and a copy, as a client past its types would
    const { page: pages } = as("carol");
    const owner = principal.user.reference(Scope.universe.id, users.alice);
    const created = { scope, title: "secret", owner };
    const copied = { scope, id, title: "secret", owner };

    // push the creation as a device does
    const { environment } = objects;
    const context = userContext(users.carol, scope, { environment });
    const device = createRouterClient({ store: objects.store.procedures() }, { context });
    const { type } = page.call("create", { scope, title: "secret" });
    const call = {
        type,
        method: "create",
        release: page.package.version,
        edition: 1,
        input: created,
    };
    const { outcomes } = await device.store.push({
        scope,
        isQueued: true,
        mutations: [{ id: RequestId.create(environment), calls: [call] }],
    });

    // expect each to refuse the owner
    const message = 'invalid input: unrecognized key: "owner"';
    const invalid = ["BAD_REQUEST", "INPUT_INVALID", message];
    expect({
        create: await refusal(pages.create(created)),
        copy: await refusal(pages.copy(copied)),
        push: outcomes.map(({ outcome }) => ("error" in outcome ? outcome.error.message : "done")),
    }).toEqual({ create: invalid, copy: invalid, push: [message] });
});
