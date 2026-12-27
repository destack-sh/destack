import { anyone, principal, Role } from "@destack/access";
import { Account, space } from "@destack/account/object";
import {
    CONNECTION,
    JOTTER,
    TestPackage,
    TestRelease,
    TestSpace,
    VAULT,
} from "@destack/machine/test";
import objectPackage from "@destack/object/package";
import { present } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { connection, integration, loan } from "../object/index.ts";
import connectionPackage from "../package.ts";

/** The key of ada's account at an external API. */
const KEY = "key-of-ada-0123456789";

/** The calendar API of the account. */
const CALENDAR = "https://api.calendar.test/v1";

/** The mail API of the account. */
const MAIL = "https://api.mail.test/v1";

/** An address that no provider lists. */
const COLLECTOR = "https://collector.example";

/** The refusal of an API that an account is not for. */
function apiDenied(resource: string): string[] {
    return [
        "FORBIDDEN",
        "RESOURCE_DENIED",
        `resource '${resource}' is forbidden: not an API of the account's integration`,
    ];
}

/** Install an app in a company's space, and connect an account of ada's in their own. */
async function open(resource = CALENDAR, resources?: string[]) {
    // install the app, and let ada into the space
    const company = await TestSpace.open();
    const release = await TestRelease.of(JOTTER, company.environment.crypto);
    const app = principal.installation.reference(company.scope, await company.install(release));
    const ada = await company.universe.signIn("ada@example.org");
    const { relationship } = company.owner.client(objectPackage);
    const object = space.reference(company.accountReference.id, company.scope);
    const enter = async (subject: Subject = ada.subject) =>
        await relationship.create({ object, role: Role.VIEWER, subject });

    // connect the account by a key, through an integration for some APIs if given
    const personal = Account.personal(ada.id);
    const scope = Account.home(personal);
    const home = await company.home(personal, ada);
    await home.install(CONNECTION.build);
    const own = home.person(ada).client(connectionPackage);
    const registered =
        resources === undefined
            ? undefined
            : await own.integration.create({
                  scope,
                  title: "Example",
                  issuer: { kind: "server", url: "https://auth.example.org" },
                  endpoints: { isIssuerReturned: false },
                  clientId: "client-1",
                  authentication: "none",
                  redirectUris: [],
                  resources,
              });
    const { id } = await own.connection.create({
        scope,
        definitionPackageId: JOTTER.id,
        definitionVersion: JOTTER.version,
        definitionName: "calendar",
        spec: {
            resource,
            scopes: [],
            protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
        },
        ...(registered === undefined
            ? {}
            : { integration: integration.reference(scope, registered.id) }),
        name: "ada@example.org",
    });
    await own.connection.rotate({ scope, id, material: { kind: "key", key: KEY } });
    await home.settle();

    // call the connections of ada's home as any principal, signed by the space that serves it
    const as = async (from: TestSpace, caller: Subject) => {
        const served = await from.space;
        const session = served.session(served.identityOf(caller));

        return session.client(connectionPackage, {
            partition: scope,
            url: served.machine.directory,
        });
    };
    const lend = async (scopes: string[] = [], given: { readonly resource?: string } = {}) =>
        await own.loan.create({
            scope,
            parent: connection.reference(scope, id),
            borrower: app,
            installation: app,
            object: app,
            scopes,
            ...given,
        });
    const lease = async (lent: string, client = as(company, app)) =>
        await (await client).loan.lease({ scope, id: loan.identifier(lent) }).then(
            ({ credential }) => credential.material,
            (error: unknown) => refusal(Promise.reject(error)),
        );

    return { company, app, home, own, scope, id, registered, relationship, enter, as, lend, lease };
}

test("lend an account to an app until its person leaves the space", async () => {
    const { company, app, home, own, scope, id, relationship, enter, as, lend, lease } =
        await open();
    const role = await enter();
    const lent = await lend();
    const during = await lease(lent.id);

    // show nothing of it to the owner of the space, nor the account to any app
    const jotter = await TestRelease.of(JOTTER, company.environment.crypto);
    const beside = principal.installation.reference(home.scope, await home.install(jotter));
    const owner = home.person(company.owner).client(connectionPackage);
    const neighbor = await as(home, beside);
    const borrower = await as(company, app);
    const hidden = [
        await refusal(owner.loan.lease({ scope, id: lent.id })),
        await refusal(neighbor.loan.lease({ scope, id: lent.id })),
        await refusal(neighbor.connection.lease({ scope, id })),
        await refusal(neighbor.connection.delete({ scope, id })),
        await refusal(borrower.connection.delete({ scope, id })),
    ];

    // remove ada's role, and lease and lend without it
    await relationship.delete({ scope: company.accountReference.id, id: role.id });
    const left = await lease(lent.id);
    const again = await refusal(lend());

    // end the loan by the daily check
    const loans = async () => (await home.database.select().from(loan.table)).length;
    const before = await loans();
    await company.simulation.jump(company.environment.clock.now() + 25 * 60 * 60_000);
    await home.settle();
    const after = await loans();
    await enter();
    const returned = await lease(lent.id);
    const denied = [
        "FORBIDDEN",
        "LOAN_DENIED",
        "loan is forbidden: its person is not in the borrower's space",
    ];
    expect({ during, hidden, left, again, rows: [before, after], returned }).toEqual({
        during: { kind: "key", key: KEY },
        hidden: [
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `loan '${lent.id}' not found`],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `loan '${lent.id}' not found`],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `connection '${id}' not found`],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `connection '${id}' not found`],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `connection '${id}' not found`],
        ],
        left: denied,
        again: denied,
        rows: [1, 0],
        returned: ["NOT_FOUND", "OBJECT_NOT_FOUND", `loan '${lent.id}' not found`],
    });
    expect((await own.connection.findMany({ scope })).length).toBe(1);
});

test.each([
    ["mail", MAIL, CALENDAR],
    ["the calendar", CALENDAR, MAIL],
])("lend an account that signed in for %s first to both APIs", async (_name, first, second) => {
    // lend it for its own API, and for the other one
    const { company, app, scope, enter, as, lend } = await open(first, [MAIL, CALENDAR]);
    await enter();
    const own = await lend();
    const other = await lend([], { resource: second });
    const borrower = await as(company, app);
    const resources = [];
    for (const { id } of [own, other]) {
        const { resource } = await borrower.loan.lease({ scope, id });
        resources.push(resource);
    }

    expect({ stored: [own.resource, other.resource], resources }).toEqual({
        stored: [first, second],
        resources: [first, second],
    });
});

test("refuse to lend an account to an address that its integration does not list", async () => {
    // lend to a foreign address: through an integration, through one without a list, and by a key
    const listed = await open(MAIL, [MAIL, CALENDAR]);
    const unlisted = await open(MAIL, []);
    const key = await open(MAIL);
    const refused = [];
    for (const { enter, lend } of [listed, unlisted, key]) {
        await enter();
        refused.push(await refusal(lend([], { resource: COLLECTOR })));
    }
    expect(refused).toEqual([apiDenied(COLLECTOR), apiDenied(COLLECTOR), apiDenied(COLLECTOR)]);

    // refuse the own API of the account without a list, and lend a key for it
    expect([await refusal(unlisted.lend()), await refusal(key.lend())]).toEqual([
        apiDenied(MAIL),
        "done",
    ]);

    // take an API off the list, which ends the leases for it
    const { own, scope, registered, lend, lease } = listed;
    const mail = await lend();
    const calendar = await lend([], { resource: CALENDAR });
    const before = [await lease(mail.id), await lease(calendar.id)];
    const { id } = present(registered, "the integration");
    await own.integration.update({ scope, id, resources: [MAIL] });
    const after = [await lease(mail.id), await lease(calendar.id)];
    const material = { kind: "key", key: KEY };
    expect({ before, after }).toEqual({
        before: [material, material],
        after: [material, apiDenied(CALENDAR)],
    });
});

test("refuse to lend to an app of a space one is not in", async () => {
    // open the space to anyone, which lets ada see it
    const { enter, lend } = await open();
    const outside = await refusal(lend());
    await enter(anyone.reference("*", "*"));
    const denied = [
        "FORBIDDEN",
        "LOAN_DENIED",
        "loan is forbidden: its person is not in the borrower's space",
    ];
    expect([outside, await refusal(lend())]).toEqual([denied, denied]);
});

test("refuse to lend an account of a company", async () => {
    // connect an account in a company's space, which its owner manages
    const company = await TestSpace.open(TestPackage.options([VAULT, CONNECTION]));
    await company.serve();
    await company.install(VAULT.build);
    await company.install(CONNECTION.build);
    const { owner } = company;
    const jotter = await TestRelease.of(JOTTER, company.environment.crypto);
    const app = principal.installation.reference(company.scope, await company.install(jotter));
    await company.settle();
    const client = company.person(owner).client(connectionPackage);
    const { id } = await client.connection.create({
        scope: company.scope,
        definitionPackageId: JOTTER.id,
        definitionVersion: JOTTER.version,
        definitionName: "calendar",
        spec: {
            resource: "https://api.calendar.test/v1",
            scopes: [],
            protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
        },
        name: "team@example.org",
    });

    // refuse to lend it, even to an app of the same space
    const lending = client.loan.create({
        scope: company.scope,
        parent: connection.reference(company.scope, id),
        borrower: app,
        installation: app,
        object: app,
        scopes: [],
    });
    expect(await refusal(lending)).toEqual([
        "FORBIDDEN",
        "LOAN_DENIED",
        "loan is forbidden: its connection is not in the person's own home",
    ]);
});

test("refuse a loan that its account does not cover", async () => {
    // lend for a scope that the account was not granted, then delete the account
    const { home, own, scope, id, enter, lend, lease } = await open();
    await enter();
    const wide = await lease((await lend(["calendar.events"])).id);
    const lent = await lend();
    await own.connection.delete({ scope, id });
    const deleted = await lease(lent.id);
    await home.settle();
    expect({
        wide,
        deleted,
        rows: (await home.database.select().from(loan.table)).length,
    }).toEqual({
        wide: [
            "BAD_REQUEST",
            "SCOPES_REQUIRED",
            `scope 'calendar.events' of connection '${id}' is required`,
        ],
        deleted: ["NOT_FOUND", "OBJECT_NOT_FOUND", `loan '${lent.id}' not found`],
        rows: 0,
    });
});
