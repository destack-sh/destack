import { region, account, group, user } from "../object/index.ts";
import { RequestId, Scope, Subject, type ObjectReference } from "@destack/sync";
import { Account } from "../object/account.ts";
import { expect, refusal, test } from "@destack/test";
import { eq } from "@destack/db";
import accountPackage from "../package.ts";
import { ANY_STRING } from "../test/fixture.ts";
import { placement } from "../object/placement.ts";
import { PackageId } from "@destack/package";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import {
    ids,
    ISSUER,
    SIGN_UP,
    TestAccount,
    TestJwt,
    type TestPerson,
    OWNER_EMAIL,
    STACKS,
    STRANGER_EMAIL,
} from "../test/index.ts";
import { Identifier, present, schema } from "@destack/schema";
import { space } from "../object/space.ts";
import { AccessContext, Caller, type Permission, principal } from "@destack/access";
import objectPackage from "@destack/object/package";

test("rename a user", async () => {
    // sign the user up and rename them at a clock standing still
    await using fixture = await TestAccount.open();
    const signedUpAt = fixture.clock.now();
    const owner = await fixture.signIn("newcomer@example.test");
    const client = owner.client(accountPackage);
    const person = await client.user.get({ id: owner.id });
    const renamed = await client.user.update({
        id: owner.id,
        requestId: RequestId.create(fixture.environment),
        revision: person.revision,
        name: "Florian",
    });

    // record the sign-up on the store's clock, and store the new name in a new revision
    expect([person.createdAt, person.updatedAt]).toEqual([signedUpAt, signedUpAt]);
    expect(renamed).toEqual({
        ...person,
        updatedBy: Subject.object(owner.subject),
        name: "Florian",
        revision: person.revision + 1,
        updatedAt: fixture.clock.now(),
    });
});

test("change a user's time zone", async () => {
    // change the time zone to an unknown one, then to a known one with a locale
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const users = owner.client(accountPackage).user;
    const current = await users.get({ id: owner.id });
    const change = { id: owner.id, revision: current.revision };
    const unknown = await refusal(
        users.update({
            ...change,
            requestId: RequestId.create(fixture.environment),
            timeZone: "Mars/Olympus",
        }),
    );
    const changed = await users.update({
        ...change,
        requestId: RequestId.create(fixture.environment),
        timeZone: "Europe/London",
        locale: "en-GB",
    });

    // store the known one alone
    expect({ unknown, changed }).toEqual({
        unknown: [
            "BAD_REQUEST",
            "TIME_ZONE_INVALID",
            "time zone 'Mars/Olympus' is invalid: it is unknown",
        ],
        changed: {
            ...current,
            updatedBy: Subject.object(owner.subject),
            timeZone: "Europe/London",
            locale: "en-GB",
            revision: current.revision + 1,
            updatedAt: fixture.clock.now(),
        },
    });
});

test("create a shared account", async () => {
    // create a shared account, and another personal one
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const client = owner.client(accountPackage);
    const creation = {
        scope: owner.id,
        requestId: RequestId.create(fixture.environment),
        handle: "florian",
        name: "Personal",
        region: region.reference(Scope.universe.id, (await fixture.region("eu")).id),
        kind: "shared" as const,
    };
    const shared = await client.account.create(creation);
    const personal = await refusal(
        client.account.create({
            ...creation,
            requestId: RequestId.create(fixture.environment),
            handle: "second",
            kind: "personal",
        }),
    );

    // list both accounts, and store the shared one as created
    const { items } = await client.account.list({ scope: owner.id, limit: 10 });
    expect({
        shared,
        personal,
        listed: items.map((item) => [item.handle, item.kind]),
    }).toEqual({
        shared: {
            id: shared.id,
            createdAt: shared.createdAt,
            createdBy: Subject.object(owner.subject),
            updatedAt: shared.createdAt,
            updatedBy: Subject.object(owner.subject),
            managerInstallationId: null,
            managerPackageId: null,
            managerName: null,
            detachedAt: null,
            detachedFields: [],
            deletedBy: null,
            revision: 1,
            labels: {},
            handle: "florian",
            name: "Personal",
            region: region.reference(Scope.universe.id, (await fixture.region("eu")).id),
            kind: "shared",
            deletedAt: null,
            scope: owner.id,
        },
        personal: ["CONFLICT", "OBJECT_EXISTS", "'account' with the same 'scope' already exists"],
        listed: [
            [owner.handle, "personal"],
            ["florian", "shared"],
        ],
    });
});

test("give every home the home stack", async () => {
    // sign a person up, then create a shared account
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const shared = await owner.client(accountPackage).account.create({
        scope: owner.id,
        requestId: RequestId.create(fixture.environment),
        handle: "shared-home",
        name: "Shared",
        region: region.reference(Scope.universe.id, (await fixture.region("eu")).id),
        kind: "shared",
    });

    // read the stack each account's home was created with
    const stackOf = async (accountId: Identifier<"account">) => {
        const home = await fixture.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { id: Account.home(accountId) } });

        return present(home, `the home of ${accountId}`).stack;
    };
    expect([await stackOf(shared.id), await stackOf(owner.account)]).toEqual([
        STACKS.home,
        STACKS.home,
    ]);
});

test("find accounts by profile", async () => {
    // create a shared account of the owner
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const shared = await fixture.createAccount(owner);
    const outsider = await fixture.signIn(STRANGER_EMAIL);
    const outsiders = outsider.client(accountPackage);

    // read, rename, create in and find the owner's accounts as the outsider
    const hidden = await Promise.all(
        [
            outsiders.user.get({ id: owner.id }),
            outsiders.account.get({ scope: owner.id, id: shared.id }),
            outsiders.account.update({
                scope: owner.id,
                requestId: RequestId.create(fixture.environment),
                id: shared.id,
                revision: shared.revision,
                name: "Home",
            }),
            outsiders.account.create({
                scope: owner.id,
                requestId: RequestId.create(fixture.environment),
                handle: "intruder",
                name: "Intruder",
                region: region.reference(Scope.universe.id, (await fixture.region("eu")).id),
                kind: "shared",
            }),
        ].map((attempt) => refusal(attempt)),
    );
    const listed = await outsiders.account.list({ scope: owner.id, limit: 10 });
    const profile = (id: string, handle: string, name: string, kind: string) => ({
        id,
        scope: owner.id,
        handle,
        name,
        kind,
        region: shared.region,
        revision: 1,
        deletedAt: null,
    });

    // show the outsider each account's profile, its region, revision and trash state alone
    expect({ hidden, listed: listed.items }).toEqual({
        hidden: [
            "done",
            ["NOT_FOUND", "NOT_FOUND", `account '${shared.id}' not found`],
            ["NOT_FOUND", "NOT_FOUND", `account '${shared.id}' not found`],
            ["NOT_FOUND", "NOT_FOUND", "account not found"],
        ],
        listed: [
            profile(ids.other, "rival", "rival", "shared"),
            profile(Account.personal(owner.id), "example", "example", "personal"),
            profile(shared.id, shared.handle, shared.name, "shared"),
        ],
    });
});

test("refuse a revoked client's exchange", async () => {
    // revoke the client the owner signed in on
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    await owner.client(accountPackage).client.revoke({
        scope: owner.id,
        id: owner.clientId,
        requestId: RequestId.create(fixture.environment),
    });

    // refuse the next exchange
    expect(
        await refusal(fixture.issuer.exchange(await owner.token(), accountPackage.id, {})),
    ).toEqual([
        "BAD_REQUEST",
        "GRANT_INVALID",
        "the token endpoint refused the request: invalid_grant: cannot use client: it is revoked",
    ]);
});

test("exchange tokens as a user", async () => {
    await using fixture = await TestAccount.open();
    let administrator = await fixture.signIn("administrator@example.com");
    let member = await fixture.signIn("member@example.com");
    let assistant = await fixture.signIn("assistant@example.com");

    // create an account with a space and make the member belong to it
    const { accountId, spaceId } = await fixture.createSpace(administrator);
    await administrator.client(accountPackage).account.grant({
        scope: administrator.id,
        id: accountId,
        requestId: RequestId.create(fixture.store.environment),
        relation: "editor",
        subject: member.subject,
    });

    // read who a token represents and who acts in it
    const exchange = async (acting: TestPerson, partition = spaceId) => {
        const token = await fixture.issuer.exchange(await acting.token(), accountPackage.id, {
            partition,
            subject: member.subject,
        });
        const claimed = TestJwt.claims(token.accessToken);

        return [claimed.caller.subject, claimed.act];
    };
    const acting = (who: TestPerson) => [member.subject, [who.subject]];

    // let the administrator act as the member only once elevated
    const refused = [
        "BAD_REQUEST",
        "GRANT_INVALID",
        "the token endpoint refused the request: invalid_grant: impersonation is forbidden: it needs permission 'impersonate'",
    ];
    expect(await refusal(exchange(administrator))).toEqual(refused);
    administrator = await fixture.elevate(administrator);
    expect(await exchange(administrator)).toEqual(acting(administrator));

    // refuse the administrator acting as the member in another account's space
    const elsewhere = await fixture.createSpace(administrator);
    expect(await refusal(exchange(administrator, elsewhere.spaceId))).toEqual(refused);

    // let the assistant act as the member only with lent authority and elevation
    expect(await refusal(exchange(assistant))).toEqual(refused);
    const lending = {
        id: member.id,
        requestId: RequestId.create(fixture.store.environment),
        relation: "delegate",
        subject: assistant.subject,
        expiresAt: fixture.store.clock.now() + 60_000,
    };
    expect(await refusal(member.client(accountPackage).user.grant(lending))).toEqual([
        "UNAUTHORIZED",
        "ASSURANCE_UNAUTHENTICATED",
        "authentication required: authentication assurance is too low",
    ]);
    member = await fixture.elevate(member);
    const lent = await member.client(accountPackage).user.grant(lending);
    assistant = await fixture.elevate(assistant);
    expect(await exchange(assistant)).toEqual(acting(assistant));
    await member.client(accountPackage).user.revoke({
        id: member.id,
        requestId: RequestId.create(fixture.store.environment),
        relationshipId: schema.identifier("relationship").parse(lent.id),
    });
    expect(await refusal(exchange(assistant))).toEqual(refused);
});

test("exchange tokens as a member", async () => {
    await using fixture = await TestAccount.open();
    let administrator = await fixture.signIn("administrator@example.com");
    const member = await fixture.signIn("member@example.com");

    // create an account's space and make the member belong to it
    const { accountId, spaceId } = await fixture.createSpace(administrator);
    await administrator.client(accountPackage).account.grant({
        scope: administrator.id,
        id: accountId,
        requestId: RequestId.create(fixture.store.environment),
        relation: "editor",
        subject: member.subject,
    });
    administrator = await fixture.elevate(administrator);

    // exchange the administrator's session for a token acting as the member in the space
    const stampedAt = await fixture.store.watermark(Scope.universe.id);
    const acting = await fixture.issuer.exchange(await administrator.token(), accountPackage.id, {
        partition: spaceId,
        subject: member.subject,
    });
    const signedIn = TestJwt.claims((await administrator.token()).token).caller.credential;
    const assurance = present(signedIn.assurance, "the administrator's assurance");

    // read the member, their memberships, the administrator's assurance and the administrator acting
    const issuedAt = Math.floor(fixture.clock.now() / 1000);
    expect(TestJwt.claims(acting.accessToken)).toEqual({
        iss: ISSUER,
        sub: member.id,
        aud: PackageId.resource(accountPackage.id),
        client_id: administrator.clientId,
        azp: administrator.clientId,
        scope: "",
        jti: ANY_STRING,
        iat: issuedAt,
        exp: issuedAt + TOKEN_LIFETIME_MILLISECONDS / 1000,
        partition: spaceId,
        act: [administrator.subject],
        caller: {
            subject: member.subject,
            groups: [
                { ...account.reference(administrator.id, accountId), relation: "editor" },
                { ...account.reference(administrator.id, accountId), relation: "member" },
            ],
            contacts: [],
            credential: {
                kind: "session",
                id: signedIn.id,
                assurance: { level: 2, authenticatedAt: assurance.authenticatedAt },
                watermarks: [stampedAt],
            },
        },
    });
});

test("resolve the paying account", async () => {
    await using fixture = await TestAccount.open();
    const founder = await fixture.signIn("founder@example.com");

    // create an organization paying through its account, with a second account in it
    const example = await founder.client(accountPackage).organization.create({
        requestId: RequestId.create(fixture.store.environment),
        name: "Example",
        handle: "example-pays",
        regionId: "us",
    });
    const second = await founder.client(accountPackage).account.create({
        scope: example.id,
        requestId: RequestId.create(fixture.store.environment),
        handle: "example-second",
        name: "Example",
        kind: "shared",
        region: region.reference(Scope.universe.id, (await fixture.region("us")).id),
    });

    // charge the organization and both its accounts to its payer, the person's account and home space to the account
    const snapshot = fixture.database.snapshot();
    expect([
        await Account.payer(snapshot, example.id),
        await Account.payer(snapshot, second.id),
        await Account.payer(snapshot, example.payer),
        await Account.payer(snapshot, founder.account),
        await Account.payer(snapshot, founder.home),
    ]).toEqual([example.payer, example.payer, example.payer, founder.account, founder.account]);
});

test("create organization accounts", async () => {
    await using fixture = await TestAccount.open();
    let founder = await fixture.signIn("founder@example.com");
    const partner = await fixture.signIn("partner@example.com");

    // create an organization with its account, and another account in it
    const example = await founder.client(accountPackage).organization.create({
        requestId: RequestId.create(fixture.store.environment),
        name: "Example",
        handle: "example-inc",
        regionId: "us",
    });
    const created = await founder.client(accountPackage).account.create({
        scope: example.id,
        requestId: RequestId.create(fixture.store.environment),
        handle: "initech",
        name: "Example",
        kind: "shared",
        region: region.reference(Scope.universe.id, (await fixture.region("us")).id),
    });
    expect(created).toEqual({
        id: created.id,
        createdAt: created.createdAt,
        createdBy: Subject.object(founder.subject),
        updatedAt: created.createdAt,
        updatedBy: Subject.object(founder.subject),
        managerInstallationId: null,
        managerPackageId: null,
        managerName: null,
        detachedAt: null,
        detachedFields: [],
        deletedBy: null,
        revision: 1,
        labels: {},
        handle: "initech",
        name: "Example",
        region: region.reference(Scope.universe.id, (await fixture.region("us")).id),
        kind: "shared",
        deletedAt: null,
        scope: example.id,
    });

    // hide the account from the partner until the partner is an owner
    const rename = (person: TestPerson) =>
        person.client(accountPackage).account.update({
            scope: example.id,
            id: created.id,
            requestId: RequestId.create(fixture.store.environment),
            revision: created.revision,
            name: "Example Inc",
        });
    expect(await refusal(rename(partner))).toEqual([
        "NOT_FOUND",
        "NOT_FOUND",
        `account '${created.id}' not found`,
    ]);
    founder = await fixture.elevate(founder);
    await founder.client(accountPackage).organization.update({
        id: example.id,
        requestId: RequestId.create(fixture.store.environment),
        payer: created.id,
    });
    await fixture.join(founder, partner, example.id, "owner");
    const renamed = await rename(partner);
    expect(renamed).toEqual({
        ...created,
        name: "Example Inc",
        revision: 2,
        updatedAt: renamed.updatedAt,
        updatedBy: Subject.object(partner.subject),
    });
});

test("create a home at sign-up", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { machine } = await fixture.createSpace(owner);

    // read the home as a machine and find it placed on the region's cloud machine
    const read = await machine.client(accountPackage).user.get({ id: owner.id });
    const placed = await fixture.database
        .select({
            spaceId: placement.table.spaceId,
            scope: placement.table.scope,
            machineId: placement.table.machineId,
            epoch: placement.table.epoch,
            targetId: placement.table.targetId,
            transferId: placement.table.transferId,
        })
        .from(placement.table)
        .where(eq(placement.table.spaceId, read.home.id));
    expect([read.home.id, placed]).toEqual([
        Account.home(owner.account),
        [
            {
                spaceId: Account.home(owner.account),
                scope: owner.account,
                machineId: ids.machine,
                epoch: 1,
                targetId: null,
                transferId: null,
            },
        ],
    ]);
});

test("show public and private profiles", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const stranger = await fixture.signIn(STRANGER_EMAIL);

    // read the owner as themselves and as a stranger
    const self = await owner.client(accountPackage).user.get({ id: owner.id });
    const shown = await stranger.client(accountPackage).user.get({ id: owner.id });
    const { email, emailVerified, login, timeZone, suspendedAt, ...profile } = self;
    expect({
        private: { email, emailVerified, login, timeZone, suspendedAt },
        shown,
    }).toEqual({
        private: {
            email: "person@example.com",
            emailVerified: true,
            login: null,
            timeZone: SIGN_UP.timeZone,
            suspendedAt: null,
        },
        shown: { ...profile, name: "Person", locale: SIGN_UP.locale },
    });
});

test("guard notification homes", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const other = await fixture.signIn(STRANGER_EMAIL);

    // act as the other person's home, whose identity its machine started
    const home = await fixture.personalHome(other);
    await fixture.startIdentity(home.spaceId, home.machine);
    const stranger = fixture.as(home.spaceId).client(accountPackage);

    // refuse the recipient to another person's home and to the other person
    expect({
        stranger: await refusal(stranger.user.recipient({ id: owner.id })),
        other: await refusal(other.client(accountPackage).user.recipient({ id: owner.id })),
    }).toEqual({
        stranger: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'user.recipient' is forbidden: space 'universe/space-01996ab0-0000-7000-8000-00000000000b' cannot recipient user 'universe/user-01996ab0-0000-7000-8000-00000000000a'",
        ],
        other: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'user.recipient' is forbidden: user 'universe/user-01996ab0-0000-7000-8000-00000000000b' cannot recipient user 'universe/user-01996ab0-0000-7000-8000-00000000000a'",
        ],
    });
});

test("let the serving machine read spaces", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, spaceId, machine } = await fixture.personalHome(owner);

    // read the home as the cloud machine serving it, as its owner reads it
    const read = await machine.client(accountPackage).space.get({ accountId, id: spaceId });
    expect(read).toEqual(await owner.client(accountPackage).space.get({ accountId, id: spaceId }));
});

test("decide account access", async () => {
    // create two accounts as their owner, and make the member an editor of the first
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(OWNER_EMAIL);
    const member = await accounts.signIn("member@example.com");
    const { id: accountId } = await accounts.createAccount(owner);
    const { id: otherAccountId } = await accounts.createAccount(owner);
    const onAccount = account.reference(owner.id, accountId);
    await owner.client(objectPackage).relationship.create({
        scope: onAccount.scope,
        requestId: RequestId.create(accounts.environment),
        object: onAccount,
        relation: "editor",
        subject: member.subject,
    });

    // make a group in each account
    const createGroup = async (scope: Identifier<"account">, name: string) => {
        const created = await owner.client(accountPackage).group.create({
            scope,
            requestId: RequestId.create(accounts.environment),
            name,
        });

        return group.reference(scope, created.id);
    };
    const readers = await createGroup(accountId, "readers");
    const others = await createGroup(otherAccountId, "elsewhere");

    // decide reading and updating a group inside each account as each person
    const { authorizer } = accounts.store;
    const decide = async (subject: Subject, permission: Permission, target: ObjectReference) => {
        const time = accounts.clock.now();
        const credential = {
            kind: "test",
            id: "test-1",
            audience: accountPackage.id,
            verifiedAt: time,
            expiresAt: time + 60_000,
        };
        const snapshot = accounts.database.snapshot();
        const context = AccessContext.of(Caller.of(subject), time, { credential });
        const access = await authorizer.resolve(snapshot, target.scope, context);
        const decision = await authorizer.check(snapshot, permission, target, access);

        return decision.isAllowed ? "allowed" : "denied";
    };
    const decided = await Promise.all(
        [owner.subject, member.subject].map(async (subject) => [
            await decide(subject, group.permission("read"), readers),
            await decide(subject, group.permission("update"), readers),
            await decide(subject, group.permission("read"), others),
            await decide(subject, account.permission("read"), onAccount),
        ]),
    );
    expect(decided).toEqual([
        ["allowed", "allowed", "allowed", "allowed"],
        ["denied", "denied", "denied", "allowed"],
    ]);
});

test("let a home act for people", async () => {
    // sign a person up, their home on their user row
    await using accounts = await TestAccount.open();
    const person = await accounts.signIn("person@example.com");
    const { authorizer } = accounts.store;

    // decide `follow` and `recipient` on the person as their home and as another space
    const decide = async (spaceId: string, permission: "follow" | "recipient") => {
        const subject = principal.space.reference(Scope.universe.id, spaceId);
        const context = AccessContext.of(Caller.of(subject), accounts.store.clock.now());
        const snapshot = accounts.database.snapshot();
        const access = await authorizer.resolve(snapshot, "universe", context);
        const decision = await authorizer.check(
            snapshot,
            user.permission(permission),
            person.subject,
            access,
        );

        return decision.isAllowed;
    };
    const other = Identifier.create("space", accounts.environment);
    expect([
        await decide(person.home, "follow"),
        await decide(other, "follow"),
        await decide(person.home, "recipient"),
        await decide(other, "recipient"),
    ]).toEqual([true, false, true, false]);
});

test("let publishers publish", async () => {
    // create an account as its owner, make one person its publisher and another an editor
    await using accounts = await TestAccount.open();
    const owner = await accounts.signIn(OWNER_EMAIL);
    const publisher = await accounts.signIn("publisher@example.com");
    const editor = await accounts.signIn("editor@example.com");
    const { id: accountId } = await accounts.createAccount(owner);
    const onAccount = account.reference(owner.id, accountId);
    for (const [person, relation] of [
        [publisher, "publisher"],
        [editor, "editor"],
    ] as const) {
        await owner.client(objectPackage).relationship.create({
            scope: onAccount.scope,
            requestId: RequestId.create(accounts.environment),
            object: onAccount,
            relation,
            subject: person.subject,
        });
    }

    // decide publishing and managing the account as each person
    const { authorizer } = accounts.store;
    const decide = async (subject: Subject, permission: Permission) => {
        const time = accounts.clock.now();
        const credential = {
            kind: "test",
            id: "test-1",
            audience: accountPackage.id,
            verifiedAt: time,
            expiresAt: time + 60_000,
        };
        const snapshot = accounts.database.snapshot();
        const context = AccessContext.of(Caller.of(subject), time, { credential });
        const access = await authorizer.resolve(snapshot, onAccount.scope, context);
        const decision = await authorizer.check(snapshot, permission, onAccount, access);

        return decision.isAllowed ? "allowed" : "denied";
    };
    const decided = await Promise.all(
        [owner.subject, publisher.subject, editor.subject].map(async (subject) => [
            await decide(subject, account.permission("publish")),
            await decide(subject, account.permission("manage")),
        ]),
    );
    expect(decided).toEqual([
        ["allowed", "allowed"],
        ["allowed", "denied"],
        ["denied", "denied"],
    ]);
});
