import { principal, Role } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { Table } from "@destack/db";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Identifier, PlainDate, TimeZone } from "@destack/schema";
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

/** What a person sees: the titles they list, and how many a search finds. */
const seen = (...titles: readonly string[]) => ({ titles, found: titles.length });

test("copy a limited page for the person who copies it alone", async () => {
    const { objects, scope, id, as, see } = await openLimited();
    await using _objects = objects;

    // copy the page as each person who sees it, and manage the copy
    for (const user of ["carol", "dave"] as const) {
        const { page: pages } = as(user);
        const copy = await pages.copy({ scope, id, title: `secret of ${user}` });
        await pages.update({ scope, id: copy.id, inheritance: "inherit" });
        await pages.update({ scope, id: copy.id, inheritance: "limit" });
    }
    const denied = await refusal(as("bob").page.copy({ scope, id, title: "secret of bob" }));

    // expect each copy with its sub-page to show to its owner and the space's owner alone
    const listed = ["secret", "secret child", "secret child"];
    expect({ denied, seen: await see() }).toEqual({
        denied: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'page.read' is forbidden: user 'universe/${users.bob}' cannot read page '${scope}/${id}'`,
        ],
        seen: {
            alice: seen(...listed, "secret child", "secret of carol", "secret of dave"),
            carol: seen(...listed, "secret of carol"),
            dave: seen(...listed, "secret of dave"),
            bob: seen(),
        },
    });
});

test("copy a page without the limited sub-page the person cannot see", async () => {
    const { objects, scope, as, see } = await openLimited();
    await using _objects = objects;
    const { page: pages } = as("alice");

    // copy an open page with a limited sub-page, as its owner and as another editor
    const { id } = await pages.create({ scope, title: "secret plan" });
    const parent = page.reference(scope, id);
    await pages.create({ scope, parent, title: "secret pay", inheritance: "limit" });
    await pages.copy({ scope, id, title: "secret copy" });
    await as("bob").page.copy({ scope, id, title: "secret other" });

    // expect both limited sub-pages to show to the space's owner alone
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

test("limit a template saved in a limited page", async () => {
    const { objects, scope, childId, as, see } = await openLimited();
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
            dave: missing("template", saved.id),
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

test("repeat a limited page for the person who repeats it", async () => {
    const { objects, scope, id, as, see } = await openLimited();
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
    const { objects, scope, as, see } = await openLimited();
    await using _objects = objects;
    const { page: pages, relationship } = as("alice");

    // limit a page carol edits after it was open
    const { id } = await pages.create({ scope, title: "secret plan" });
    await relationship.create({
        object: page.reference(scope, id),
        role: role.reference(scope, Role.EDITOR.id),
        subject: principal.user.reference(Scope.universe.id, users.carol),
    });
    const at = await objects.database.log.position();
    await pages.update({ scope, id, title: "secret pay", inheritance: "limit" });

    // revert it as its editor, then delete and restore it
    await as("carol").page.revert({ scope, id, at });
    const reverted = await see();
    await pages.delete({ scope, id });
    await pages.restore({ scope, id });

    // expect the earlier title, still for the listed people alone
    const listed = ["secret", "secret child"];
    const limited = {
        alice: seen(...listed, "secret plan"),
        carol: seen(...listed, "secret plan"),
        dave: seen(...listed),
        bob: seen(),
    };
    expect({ reverted, restored: await see() }).toEqual({ reverted: limited, restored: limited });
});

test("refuse a page created in another person's name", async () => {
    const { objects, scope, id, as } = await openLimited();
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
        mutations: [{ id: RequestId.create(environment), calls: [call] }],
    });

    // expect each to refuse the owner
    const message = 'invalid input: unrecognized key: "owner"';
    const refused = ["BAD_REQUEST", "INPUT_INVALID", message];
    expect({
        create: await refusal(pages.create(created)),
        copy: await refusal(pages.copy(copied)),
        push: outcomes.map(({ outcome }) => ("error" in outcome ? outcome.error.message : "done")),
    }).toEqual({ create: refused, copy: refused, push: [message] });
});
