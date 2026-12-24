import { anyone, principal, Role } from "@destack/access";
import { Account, account, space } from "@destack/account/object";
import { eq } from "@destack/db";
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
import { connection, loan } from "../object/index.ts";
import connectionPackage from "../package.ts";

/** The key of ada's account at an external API. */
const KEY = "key-of-ada-0123456789";

/** Install an app in a company's space, and connect an account of ada's in their own. */
async function open() {
    // install the app, and let ada into the space
    const company = await TestSpace.open();
    const release = await TestRelease.of(JOTTER, company.environment.crypto);
    const app = principal.installation.reference(company.scope, await company.install(release));
    const ada = await company.universe.signIn("ada@example.org");
    const { relationship } = company.owner.client(objectPackage);
    const object = space.reference(company.accountReference.id, company.scope);
    const enter = async (subject: Subject = ada.subject) =>
        await relationship.create({ object, role: Role.VIEWER, subject });

    // connect the account by a key
    const { database } = company.universe.storage;
    const [personal] = await database
        .select()
        .from(account.table)
        .where(eq(account.table.scope, ada.subject.id));
    const scope = present(personal, "ada's account").id;
    const home = await company.home(scope, ada);
    await home.install(CONNECTION.build);
    const own = home.person(ada, scope).client(connectionPackage);
    const { id } = await own.connection.create({
        scope,
        definitionPackageId: JOTTER.id,
        definitionVersion: JOTTER.version,
        definitionName: "calendar",
        spec: { resource: "https://api.calendar.test/v1", scopes: [] },
        name: "ada@example.org",
        protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
    });
    await own.connection.rotate({ scope, id, material: { kind: "key", key: KEY } });
    await home.settle();

    // call the connections of ada's home as any principal, signed by the space that serves it
    const as = async (from: TestSpace, caller: Subject) => {
        const served = await from.space;
        const session = served.session(served.identityOf(caller));

        return session.client(connectionPackage, {
            partition: Account.home(scope),
            url: served.machine.directory,
        });
    };
    const lend = async (scopes: string[] = []) =>
        await own.loan.create({
            scope,
            parent: connection.reference(scope, id),
            borrower: app,
            object: app,
            scopes,
        });
    const lease = async (lent: string, client = as(company, app)) =>
        await (await client).loan.lease({ scope, id: loan.identifier(lent) }).then(
            ({ credential }) => credential.material,
            (error: unknown) => refusal(Promise.reject(error)),
        );

    return { company, app, home, own, scope, id, relationship, enter, as, lend, lease };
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
    const owner = home.person(company.owner, Account.home(scope)).client(connectionPackage);
    const neighbor = await as(home, beside);
    const borrower = await as(company, app);
    const hidden = [
        await refusal(owner.loan.lease({ scope, id: lent.id })),
        await refusal(neighbor.loan.lease({ scope, id: lent.id })),
        await refusal(neighbor.connection.lease({ scope, id })),
        await refusal(neighbor.connection.disconnect({ scope, id })),
        await refusal(borrower.connection.disconnect({ scope, id })),
    ];

    // take ada's role away, then give it back before an hour passed
    await relationship.delete({ scope: company.accountReference.id, id: role.id });
    const left = await lease(lent.id);
    const again = await refusal(lend());

    // end the loan by the hourly check
    const loans = async () => (await home.database.select().from(loan.table)).length;
    const before = await loans();
    await company.simulation.jump(company.environment.clock.now() + 61 * 60_000);
    await home.settle();
    const after = await loans();
    await enter();
    const returned = await lease(lent.id);
    const unseen = [
        "NOT_FOUND",
        "SCOPE_OUTSIDE_REQUEST_NOT_FOUND",
        `scope '${scope}' in the request's scope not found`,
    ];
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
            unseen,
            unseen,
        ],
        left: denied,
        again: denied,
        rows: [1, 0],
        returned: ["NOT_FOUND", "OBJECT_NOT_FOUND", `loan '${lent.id}' not found`],
    });
    expect((await own.connection.findMany({ scope })).length).toBe(1);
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
        spec: { resource: "https://api.calendar.test/v1", scopes: [] },
        name: "team@example.org",
        protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
    });

    // refuse to lend it, even to an app of the same space
    const lending = client.loan.create({
        scope: company.scope,
        parent: connection.reference(company.scope, id),
        borrower: app,
        object: app,
        scopes: [],
    });
    expect(await refusal(lending)).toEqual([
        "FORBIDDEN",
        "LOAN_DENIED",
        "loan is forbidden: its connection is not in the person's own account",
    ]);
});

test("refuse a loan that its account does not cover", async () => {
    // lend for a scope that the account was not granted, then disconnect and delete the account
    const { home, own, scope, id, enter, lend, lease } = await open();
    await enter();
    const wide = await lease((await lend(["calendar.events"])).id);
    const lent = await lend();
    await own.connection.disconnect({ scope, id });
    const disconnected = await lease(lent.id);
    await own.connection.delete({ scope, id });
    await home.settle();
    expect({
        wide,
        disconnected,
        rows: (await home.database.select().from(loan.table)).length,
    }).toEqual({
        wide: [
            "BAD_REQUEST",
            "SCOPES_REQUIRED",
            `scope 'calendar.events' of connection '${id}' is required`,
        ],
        disconnected: [
            "PRECONDITION_FAILED",
            "CONNECTION_BLOCKED",
            `cannot use connection '${id}': not authorized`,
        ],
        rows: 0,
    });
});
