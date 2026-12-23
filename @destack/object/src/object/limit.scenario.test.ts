import { principal, Role } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { Table } from "@destack/db";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Identifier } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { createRouterClient } from "@orpc/server";
import { expect, refusal, test } from "@destack/test";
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
import objectPackage from "../package.ts";
import { implementPackage } from "../server/implementation.ts";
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

/** The app of the pages. */
const wikiPackage = definePackage({ ...testIdentity, objects: [page] }, { package: WIKI });

/** The platform's own types beside the installations of the space. */
const hostPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), installation],
});

/** The people of the space: its owner, a listed editor, a listed viewer and an unlisted editor. */
const PEOPLE = ["alice", "carol", "dave", "bob"] as const;

/** Open a space whose owner lists carol and dave on one page. */
async function openLimited() {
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
            ...testInstalled(server, [testLocal(implementPackage(wikiPackage, {}))]),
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

    // limit a page with a sub-page to carol, who edits it, and dave, who views it
    const as = (user: keyof typeof users) => {
        const caller = objects.as(users[user]);
        const { relationship, template } = caller.client(hostPackage);

        return { page: caller.client(wikiPackage).page, relationship, template };
    };
    const alice = as("alice");
    const { id } = await alice.page.create({ scope, title: "secret", inheritance: "limit" });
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

/** What a person sees: the titles they list, and how many a search finds. */
const seen = (...titles: readonly string[]) => ({ titles, found: titles.length });

test("create a page only where the space or the parent page allows it", async () => {
    const { objects, scope, id, as, see } = await openLimited();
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

    // create an open page, a limited one and a sub-page as each person, frank a stranger to the space
    const create = async (user: keyof typeof users) => {
        const { page: pages } = as(user);

        return [
            await refusal(pages.create({ scope, title: `secret of ${user}` })),
            await refusal(
                pages.create({ scope, title: `secret of ${user} alone`, inheritance: "limit" }),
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
    const { outcomes } = await device.store.push({ scope, mutations });

    // expect the viewer refused, and the page and its type hidden from whoever cannot see them
    const hidden = ["NOT_FOUND", "OBJECT_NOT_FOUND", "page not found"];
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
