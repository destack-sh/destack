import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import { GRANT_DETAIL } from "@destack/account/authentication";
import { TestBrowser, type TestPerson } from "@destack/account/test";
import { TEST_UNIVERSE } from "@destack/universe/test";
import { accessGrant, principal, Role } from "@destack/access";
import {
    draft,
    EVERY_SCOPE,
    AccessPresentation,
    type ObjectType,
    relationship,
} from "@destack/object";
import { eq } from "@destack/db";
import { Identifier, type JsonObject, present, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import objectPackage from "@destack/object/package";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { MOUNT_ELEMENT, ViewAddress } from "@destack/view/declare";
import {
    MEMBER_EMAIL,
    configuredTasksPackage,
    tasksBuild,
    openHome,
    openWork,
    spaceOriginOf,
    DOCUMENT,
    openShared,
    install,
    openPage,
    header,
    firstCookie,
    TestHome,
} from "./test/origin.ts";

/** A list of objects. */
const Listed = schema.looseObject({ items: schema.array(schema.unknown()) });

/** Open a space's Home as a person in their browser, up to a page of it or of the universe. */
async function visitHome(opened: Awaited<ReturnType<typeof openHome>>, person: TestPerson) {
    // sign the person in at the universe
    const { world, computer: listener } = opened.computer;
    const { universe } = world;
    const environment = world.simulation.environment("browser");
    const browser = new TestBrowser(
        TEST_UNIVERSE.issuer,
        (request) => environment.network.fetch(request),
        "en",
        environment,
        world.simulation,
    );
    await browser.signIn(
        person.email,
        async () => present((await universe.mail.codes()).at(-1), "the mailed code").otp,
    );

    // follow Home's sign-in until it answers a page of its own, or the universe asks
    const origin = await spaceOriginOf(opened);
    let response = await listener.fetch(new Request(`${origin}/`, { headers: DOCUMENT }));
    let location = header(response, "location");
    while (URL.canParse(location)) {
        const cookie = firstCookie(response);
        const next = header(await browser.navigate(location), "location");
        if (new URL(next).origin !== origin) {
            return { browser, asked: new URL(next) };
        }
        response = await listener.fetch(new Request(next, { headers: { cookie } }));
        location = header(response, "location");
    }

    return { browser, asked: undefined };
}

test("open a space's Home without a question", async () => {
    // open the owner's home and a space on their own computer, and the home as a guest
    const home = await openHome();
    const work = await openWork(home);
    const { owner, universe } = home.computer.world;
    const guest = await universe.signIn("guest@example.test");
    const visits = [
        await visitHome(home, owner),
        await visitHome(work, owner),
        await visitHome(home, guest),
    ];

    // read what each person gave Home
    const grants = await universe.storage.database
        .select({ person: accessGrant.scope, permissions: accessGrant.permissions })
        .from(accessGrant);
    const given = (person: { readonly id: string; readonly home: string }) =>
        grants
            .filter((each) => each.person === person.id)
            .flatMap(({ permissions }) => permissions)
            .filter(({ permission }) => permission === "*")
            .map(({ scope, objectId }) => {
                const isHome = scope === person.id || scope === person.home;

                return isHome ? "home" : objectId === undefined ? "space" : "space itself";
            });

    // expect everything in a home from its owner alone
    expect({
        asked: visits.map((each) => each.asked),
        owner: [...new Set(given(owner))].toSorted(),
        guest: given(guest),
    }).toEqual({
        asked: [undefined, undefined, undefined],
        owner: ["home", "space"],
        guest: ["space", "space itself"],
    });
});

test("manage an organization's space from its Home", async () => {
    // found an organization, and invite a person into each role
    const home = await openHome();
    const { universe, owner } = home.computer.world;
    const founded = await owner.client(accountPackage).organization.create({
        name: "Acme",
        handle: "acme",
        regionId: "eu",
    });
    const accountId = founded.payer;
    const spaceId = accountObject.Account.home(accountId);
    const opened = { ...home, spaceId, address: "@acme" };
    const address = { space: "@acme", installation: accountObject.HOME_INSTALLATION, path: "/" };
    const itself = accountObject.space.reference(accountId, spaceId);
    const friend = await universe.signIn("friend@example.test");
    const join = async (relation: "admin" | "member" | "guest") => {
        const login = await home.computer.signIn(`${relation}@example.test`);
        const person = await universe.signIn(`${relation}@example.test`);
        const invitation = await owner.client(objectPackage).invitation.create({
            object: accountObject.organization.reference(Scope.universe.id, founded.id),
            relation,
            subject: person.subject,
        });
        await person.client(objectPackage).invitation.accept({
            scope: Scope.universe.id,
            id: invitation.id,
        });

        return { login: login.id, person };
    };
    const people = {
        owner: { login: home.login, person: owner },
        admin: await join("admin"),
        member: await join("member"),
        guest: await join("guest"),
    };
    await universe.simulation.idle();

    // read, rename, share and delete the space from its Home as each of them
    const manage = async ({ login, person }: (typeof people)["owner"]) => {
        const { asked } = await visitHome(opened, person);
        const page = await openPage({ ...opened, login }, ViewAddress.of(address));
        const remote = page.connect(accountId);
        const act = async (type: ObjectType, name: string, input: JsonObject) => {
            const refused = await refusal(remote.run(type, name, input));

            return typeof refused === "string" ? refused : refused[1];
        };
        const list = async (type: ObjectType) =>
            Listed.parse(await remote.run(type, "list", {})).items.length;
        const everywhere = accountObject.space.callFrom(
            "list",
            { where: { id: spaceId } },
            EVERY_SCOPE,
            home.computer.environment,
        );
        if (everywhere.kind !== "query") {
            throw new TypeError("the space's list reads");
        }
        const universal = page.connect(Scope.universe.id);
        const target = { accountId, id: spaceId };

        return {
            asked: asked?.pathname,
            rows: await list(accountObject.space),
            railed: Listed.parse(await universal.call(EVERY_SCOPE, everywhere.call)).items.length,
            rename: await act(accountObject.space, "update", { ...target, title: "Acme" }),
            share: await act(relationship, "touch", {
                object: itself,
                role: Role.VIEWER,
                subject: friend.subject,
            }),
            edit: await act(relationship, "touch", {
                object: itself,
                role: Role.EDITOR,
                subject: friend.subject,
            }),
            isSeeingAccess: (await list(relationship)) > 0,
            delete: await act(accountObject.space, "delete", target),
            account: await act(accountObject.account, "update", {
                scope: founded.id,
                id: accountId,
                name: "Taken",
            }),
        };
    };
    const managed = {
        owner: await manage(people.owner),
        admin: await manage(people.admin),
        member: await manage(people.member),
        guest: await manage(people.guest),
    };

    // expect the owner and the admin to manage it, a fresh sign-in before its deletion, and nothing
    //  of its account
    const seen = { asked: undefined, rows: 1, railed: 1, isSeeingAccess: true };
    const outside = { account: "SCOPE_OUTSIDE_REQUEST_NOT_FOUND" };
    const manager = {
        ...seen,
        ...outside,
        rename: "done",
        share: "done",
        edit: "done",
        delete: "ASSURANCE_UNAUTHENTICATED",
    };
    const reader = {
        ...seen,
        ...outside,
        share: "PERMISSION_DENIED",
        edit: "PERMISSION_DENIED",
    };
    expect(managed).toEqual({
        owner: manager,
        admin: manager,
        member: { ...reader, rename: "PERMISSION_DENIED", delete: "PERMISSION_DENIED" },
        guest: { ...reader, rename: "OBJECT_NOT_FOUND", delete: "OBJECT_NOT_FOUND" },
    });
});

test("open Home at an app that its guest has not consented to", async () => {
    // install a trusted app that asks each person to change its settings in a shared space
    const opened = await openShared(await openHome());
    const { computer, spaceId } = opened;
    const build = await tasksBuild(computer.environment.crypto, configuredTasksPackage);
    const { id } = await install(opened, build, "tasks");
    const { installation } = await computer.installations(opened.login, spaceId);
    await installation.update({ scope: spaceId, id, trust: "trusted" });

    // open the app at the space's address as the guest
    const guest = await computer.world.universe.signIn(MEMBER_EMAIL);
    const home = await TestHome.signIn(opened, guest);
    const document = await home.fetch("/tasks/board", { headers: DOCUMENT });
    const page = await document.text();

    // expect Home's page without the app in it, which the app's frame asks for
    expect({
        status: document.status,
        mounts: page.split(`id="${MOUNT_ELEMENT}">`).length - 1,
        exchange: await refusal(home.exchange("tasks", "/board")),
    }).toEqual({
        status: 200,
        mounts: 0,
        exchange: [
            "FORBIDDEN",
            "VIEW_GRANT_DENIED",
            "view of 'tasks' is forbidden: its person has not granted it",
        ],
    });
});

test("ask a guest for what an installation requests, whatever it says of itself", async () => {
    // open a space's Home as a guest, and act as the space with the identifier
    //  of an installation of the guest
    const opened = await openHome();
    const { universe } = opened.computer.world;
    const person = await universe.signIn("guest@example.test");
    await visitHome(opened, person);
    const space = await opened.computer.computer.machine.space(opened.spaceId);
    const own = Identifier.create("installation", opened.computer.environment);
    const delegate = principal.installation.reference(opened.spaceId, own);
    const sessions = await universe.storage.database
        .select({ id: accountObject.session.table.id })
        .from(accountObject.session.table)
        .where(eq(accountObject.session.table.userId, person.id));

    // request a permission in the guest's home, their account and everywhere
    const { user } = accountObject;
    const permission = user.permission("write");
    const access = AccessPresentation.of({ permission }, () => user);
    const entries = {
        everywhere: { permission },
        home: { permission, scope: person.home },
        package: {
            permission: setting.permission("write"),
            scope: person.home,
            where: { "package-id": setting.package.id },
        },
        installation: {
            permission: draft.permission("read"),
            scope: person.id,
            where: { installation: own },
        },
        wildcard: { permission: "*" as const, scope: person.id },
    };
    const outcomes = [];
    for (const [name, entry] of Object.entries(entries)) {
        for (const within of ["space", "home", "universe"] as const) {
            for (const installation of [accountObject.HOME_INSTALLATION, "notes"]) {
                const request = space.identityOf(delegate).exchange(accountPackage.id, {
                    subject: person.subject,
                    credential: present(sessions.at(-1), "the guest's session").id,
                    requested: {
                        type: GRANT_DETAIL,
                        delegate,
                        installation,
                        package: setting.package.name,
                        packageId: setting.package.id,
                        space: opened.address,
                        permissions: [{ entry, within, access }],
                    },
                });
                outcomes.push([name, within, installation, (await refusal(request))[1]]);
            }
        }
    }

    // expect the universe to ask each time, and to refuse what is the guest's own alone
    const reasons = Object.groupBy(outcomes, ([name]) => String(name));
    expect(
        Object.entries(reasons).map(([name, each = []]) => [
            name,
            each.length,
            [...new Set(each.map(([, , , reason]) => reason))],
        ]),
    ).toEqual([
        ["everywhere", 6, ["CLIENT_INVALID"]],
        ["home", 6, ["CLIENT_INVALID"]],
        ["package", 6, ["CLIENT_INVALID"]],
        ["installation", 6, ["CONSENT_REQUIRED"]],
        ["wildcard", 6, ["CLIENT_INVALID"]],
    ]);
});
