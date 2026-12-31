import { region, account, agent, group, user } from "../object/index.ts";
import { sudo } from "../authentication/sudo.ts";
import { Scope, Subject, type ObjectReference } from "@destack/sync";
import { Account } from "../object/account.ts";
import { Animal } from "../object/animal.ts";
import { Hue } from "@destack/style";
import { expect, refusal, test } from "@destack/test";
import { eq } from "@destack/db";
import accountPackage from "../package.ts";
import { UserIdentity } from "../client/user.ts";
import { ANY_STRING } from "../test/fixture.ts";
import { placement } from "../object/placement.ts";
import { PackageId } from "@destack/package";
import { TOKEN_LIFETIME_MILLISECONDS, TokenCache } from "@destack/access/token";
import {
    ids,
    ISSUER,
    SIGN_UP,
    TestAccount,
    TestJwt,
    type TestPerson,
    OPERATOR_EMAIL,
    OWNER_EMAIL,
    INSTALLATIONS,
    STRANGER_EMAIL,
} from "../test/index.ts";
import { Identifier, present } from "@destack/schema";
import { COLLABORATOR, space } from "../object/space.ts";
import {
    accessRelationship,
    AccessContext,
    anyone,
    Caller,
    type Permission,
    principal,
    Role,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import objectPackage from "@destack/object/package";
import { grant } from "@destack/object";

test("rename a user", async () => {
    // sign the user up and rename them at a clock standing still
    await using fixture = await TestAccount.open();
    const signedUpAt = fixture.clock.now();
    const owner = await fixture.signIn("newcomer@example.test");
    const client = owner.client(accountPackage);
    const person = await client.user.get({ id: owner.id });
    const renamed = await client.user.update({
        id: owner.id,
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
            timeZone: "Mars/Olympus",
        }),
    );
    const changed = await users.update({
        ...change,
        timeZone: "Europe/London",
        locale: "en-GB",
    });

    // store the known one alone
    expect({ unknown, changed }).toEqual({
        unknown: [
            "BAD_REQUEST",
            "TIME_ZONE_INVALID",
            "time zone 'Mars/Olympus' is invalid: unknown",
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
        handle: "florian",
        name: "Personal",
        region: region.reference(Scope.universe.id, (await fixture.region("eu")).id),
        kind: "shared" as const,
    };
    const shared = await client.account.create(creation);
    const personal = await refusal(
        client.account.create({
            ...creation,
            handle: "second",
            kind: "personal",
        }),
    );

    // list both accounts, and store the shared one as created
    const items = await client.account.findMany({ scope: owner.id, limit: 10 });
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
            managerObject: null,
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
                id: shared.id,
                revision: shared.revision,
                name: "Home",
            }),
            outsiders.account.create({
                scope: owner.id,
                handle: "intruder",
                name: "Intruder",
                region: region.reference(Scope.universe.id, (await fixture.region("eu")).id),
                kind: "shared",
            }),
        ].map((attempt) => refusal(attempt)),
    );
    const listed = await outsiders.account.findMany({ scope: owner.id, limit: 10 });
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

    // refuse the outsider, and list only profiles
    expect({ hidden, listed: listed }).toEqual({
        hidden: [
            "done",
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `account '${shared.id}' not found`],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `account '${shared.id}' not found`],
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                `permission 'account.create' is forbidden: user 'universe/${outsider.id}' cannot create a new account in '${owner.id}'`,
            ],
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
    });

    // refuse the next exchange and end the person's session
    const token = await owner.token();
    const identity = new UserIdentity(
        owner.id,
        fixture.issuer,
        { cache: new TokenCache(), issue: () => Promise.resolve(token.token) },
        fixture.environment,
    );
    expect([
        await refusal(fixture.issuer.exchange(token, accountPackage.id, {})),
        await refusal(identity.token(objectPackage.id, { partition: owner.home })),
    ]).toEqual([
        ["BAD_REQUEST", "GRANT_INVALID", "cannot use client: revoked"],
        [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's grant or sign-in ended",
        ],
    ]);
});

test("exchange tokens as a user", async () => {
    await using fixture = await TestAccount.open();
    let administrator = await fixture.signIn("administrator@example.com");
    let member = await fixture.signIn("member@example.com");
    let assistant = await fixture.signIn("assistant@example.com");

    // create an account with a space and make the member belong to it
    const { accountId, spaceId } = await fixture.createSpace(administrator);
    for (const given of [{ relation: "member" }, { role: Role.EDITOR }] as const) {
        await administrator.client(objectPackage).relationship.create({
            object: account.reference(administrator.id, accountId),
            ...given,
            subject: member.subject,
        });
    }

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

    // let the administrator act as the member only once confirmed again
    await fixture.simulation.jump(fixture.clock.now() + sudo.maxAge);
    const refused = [
        "BAD_REQUEST",
        "CLIENT_INVALID",
        "impersonation is forbidden: needs permission 'impersonate'",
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
        object: user.reference(Scope.universe.id, member.id),
        relation: "delegate",
        subject: assistant.subject,
        expiresAt: fixture.store.clock.now() + 60_000,
    };
    expect(await refusal(member.client(objectPackage).relationship.create(lending))).toEqual([
        "UNAUTHORIZED",
        "ASSURANCE_UNAUTHENTICATED",
        "authentication required: authentication assurance is too low",
    ]);
    member = await fixture.elevate(member);
    const lent = await member.client(objectPackage).relationship.create(lending);
    assistant = await fixture.elevate(assistant);
    expect(await exchange(assistant)).toEqual(acting(assistant));
    await member.client(objectPackage).relationship.delete({
        scope: Scope.universe.id,
        id: lent.id,
    });
    expect(await refusal(exchange(assistant))).toEqual(refused);
});

test("restore an account", async () => {
    // delete an account, then let the confirmation lapse
    await using fixture = await TestAccount.open();
    const owner = await fixture.elevate(await fixture.signIn(OWNER_EMAIL));
    const { id } = await fixture.createAccount(owner);
    const client = owner.client(accountPackage).account;
    const target = { id, scope: owner.id };
    await client.delete(target);
    await fixture.simulation.jump(fixture.clock.now() + sudo.maxAge);

    // refuse its purge, and restore it
    const refused = await refusal(client.purge(target));
    const { deletedAt } = await client.restore(target);
    expect({ refused, deletedAt }).toEqual({
        refused: [
            "UNAUTHORIZED",
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: authentication assurance is too low",
        ],
        deletedAt: null,
    });
});

test("resume a user", async () => {
    // suspend a person, then let the operator's confirmation lapse
    await using fixture = await TestAccount.open();
    const { id } = await fixture.signIn(OWNER_EMAIL);
    const operator = await fixture.elevate(await fixture.signIn(OPERATOR_EMAIL));
    const client = operator.client(accountPackage).user;
    await client.suspend({ id });
    await fixture.simulation.jump(fixture.clock.now() + sudo.maxAge);

    // resume the person, and refuse to suspend them again
    await client.resume({ id });
    const refused = await refusal(client.suspend({ id }));
    const [row] = await fixture.database
        .select({ suspendedAt: user.table.suspendedAt })
        .from(user.table)
        .where(eq(user.table.id, id));
    expect({ row, refused }).toEqual({
        row: { suspendedAt: null },
        refused: [
            "UNAUTHORIZED",
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: authentication assurance is too low",
        ],
    });
});

test("give an agent a robot in the hue of its id unless the caller picks", async () => {
    await using fixture = await TestAccount.open();
    const administrator = await fixture.signIn("administrator@example.com");
    const { accountId } = await fixture.createSpace(administrator);
    const client = administrator.client(accountPackage);

    // create one agent by name alone, and one with its own icon and color
    const plain = await client.agent.create({ scope: accountId, name: "Release Manager" });
    const picked = await client.agent.create({
        scope: accountId,
        name: "Night Watch",
        icon: { icon: "owl" },
        color: "gray",
    });

    expect([plain, picked].map(({ icon, color }) => [icon, color])).toEqual([
        [{ icon: "bot" }, Hue.of(plain.id)],
        [{ icon: "owl" }, "gray"],
    ]);
});

test("exchange tokens as an agent", async () => {
    await using fixture = await TestAccount.open();
    const administrator = await fixture.signIn("administrator@example.com");
    const member = await fixture.signIn("member@example.com");

    // create an account's space and agent
    const { accountId, spaceId } = await fixture.createSpace(administrator);
    const created = await administrator
        .client(accountPackage)
        .agent.create({ scope: accountId, name: "Release Manager" });
    const writer = principal.agent.reference(accountId, created.id);

    // read who a token represents and who acts in it
    const exchange = async (acting: TestPerson) => {
        const token = await fixture.issuer.exchange(await acting.token(), accountPackage.id, {
            partition: spaceId,
            subject: writer,
        });
        const claimed = TestJwt.claims(token.accessToken);

        return [claimed.caller.subject, claimed.act];
    };

    // let the owner act as the agent, and the member once an editor
    const owned = await exchange(administrator);
    const before = await refusal(exchange(member));
    await administrator.client(objectPackage).relationship.create({
        object: agent.reference(accountId, created.id),
        role: Role.EDITOR,
        subject: member.subject,
    });
    const after = await exchange(member);

    expect({ owned, before, after }).toEqual({
        owned: [writer, [administrator.subject]],
        before: [
            "BAD_REQUEST",
            "CLIENT_INVALID",
            "impersonation is forbidden: needs permission 'impersonate'",
        ],
        after: [writer, [member.subject]],
    });
});

test("exchange tokens as a member", async () => {
    await using fixture = await TestAccount.open();
    let administrator = await fixture.signIn("administrator@example.com");
    const member = await fixture.signIn("member@example.com");

    // create an account's space and make the member belong to it
    const { accountId, spaceId } = await fixture.createSpace(administrator);
    for (const given of [{ relation: "member" }, { role: Role.EDITOR }] as const) {
        await administrator.client(objectPackage).relationship.create({
            object: account.reference(administrator.id, accountId),
            ...given,
            subject: member.subject,
        });
    }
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
        scope: "",
        jti: ANY_STRING,
        iat: issuedAt,
        exp: issuedAt + TOKEN_LIFETIME_MILLISECONDS / 1000,
        partition: spaceId,
        act: [administrator.subject],
        caller: {
            subject: member.subject,
            groups: [],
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
        name: "Example",
        handle: "example-pays",
        regionId: "us",
    });
    const second = await founder.client(accountPackage).account.create({
        scope: example.id,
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
        name: "Example",
        handle: "example-inc",
        regionId: "us",
    });
    const created = await founder.client(accountPackage).account.create({
        scope: example.id,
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
        managerObject: null,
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
            revision: created.revision,
            name: "Example Inc",
        });
    expect(await refusal(rename(partner))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `account '${created.id}' not found`,
    ]);
    founder = await fixture.elevate(founder);
    await founder.client(accountPackage).organization.update({
        id: example.id,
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
    // sign a person up, and read their home as the machine serving it
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { machine } = await fixture.createSpace(owner);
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

    // read the home's space as the managed machine serving it, and as its owner
    const { accountId, spaceId, machine: serving } = await fixture.personalHome(owner);
    const asMachine = await serving
        .client(accountPackage)
        .space.get({ scope: accountId, id: spaceId });
    const asOwner = await owner.client(accountPackage).space.get({ scope: accountId, id: spaceId });

    // create a shared account, then read the stack each account's home was created with
    const shared = await owner.client(accountPackage).account.create({
        scope: owner.id,
        handle: "shared-home",
        name: "Shared",
        region: region.reference(Scope.universe.id, (await fixture.region("eu")).id),
        kind: "shared",
    });
    const homeOf = async (id: Identifier<"account">) =>
        present(
            await fixture.database
                .snapshot()
                .read(space.table)
                .findFirst({ where: { id: Account.home(id) } }),
            `the home of ${id}`,
        ).installations;

    expect({
        home: read.home.id,
        placed,
        isSame: JSON.stringify(asMachine) === JSON.stringify(asOwner),
        homes: [await homeOf(owner.account), await homeOf(shared.id)],
    }).toEqual({
        home: Account.home(owner.account),
        // place the home on the region's managed machine
        placed: [
            {
                spaceId: Account.home(owner.account),
                scope: owner.account,
                machineId: ids.machine,
                epoch: 1,
                targetId: null,
                transferId: null,
            },
        ],
        isSame: true,
        // give every home the platform's installations
        homes: [INSTALLATIONS, INSTALLATIONS],
    });
});

test("sign a person up with their personal account", async () => {
    // sign a person up in the eu region at the universe's home
    await using fixture = await TestAccount.open();
    const userId = Identifier.create("user", fixture.store.environment);
    const now = fixture.clock.now();
    const person = {
        id: userId,
        name: "Alice",
        email: "alice@example.test",
        timeZone: "Europe/Zurich",
        locale: "en",
    };
    await fixture.database.commit(
        async (transaction) =>
            await Account.signUp(
                fixture.store,
                transaction,
                person,
                { handle: "alice", region: "eu" },
                now,
            ),
    );

    // read their row, their personal account, its home and the home's follow grant
    const accountId = Account.personal(userId);
    const read = fixture.database.snapshot();
    const row = await read.read(user.table).findFirst({ where: { id: userId } });
    const personal = await read.read(account.table).findFirst({ where: { id: accountId } });
    const home = await read.read(space.table).findFirst({ where: { id: Account.home(accountId) } });
    const grants = await read.read(grant.table).findMany({ where: { scope: userId } });

    // picture the person by their id, and home them at their account's home, which follows them
    expect({
        icon: row?.icon,
        color: row?.color,
        home: row?.home.id,
        account: [
            personal?.scope,
            personal?.kind,
            personal?.handle,
            personal?.name,
            personal?.region.id,
        ],
        space: [home?.scope, home?.name],
        grants: grants.map((each) => [each.delegate, each.permissions]),
    }).toEqual({
        icon: { icon: Animal.of(userId) },
        color: Hue.of(userId),
        home: Account.home(accountId),
        account: [userId, "personal", "alice", "alice", (await fixture.region("eu")).id],
        space: [accountId, "home"],
        grants: [
            [
                principal.space.reference(Scope.universe.id, Account.home(accountId)),
                [{ permission: user.permission("follow"), objectId: userId }],
            ],
        ],
    });
});

test("show public and private profiles", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const stranger = await fixture.signIn(STRANGER_EMAIL);

    // read the owner as themselves and as a stranger
    const self = await owner.client(accountPackage).user.get({ id: owner.id });
    const shown = await stranger.client(accountPackage).user.get({ id: owner.id });
    const { email, emailVerified, login, suspendedAt, ...profile } = self;
    expect({
        private: { email, emailVerified, login, suspendedAt },
        shown,
    }).toEqual({
        private: {
            email: "person@example.com",
            emailVerified: true,
            login: null,
            suspendedAt: null,
        },
        shown: {
            ...profile,
            name: "Person",
            locale: "en-CH",
            timeZone: SIGN_UP.timeZone,
        },
    });
});

test("refuse recipients to other homes", async () => {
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
            `permission 'user.contact' is forbidden: space 'universe/${home.spaceId}' cannot contact user 'universe/${owner.id}'`,
        ],
        other: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'user.contact' is forbidden: user 'universe/${other.id}' cannot contact user 'universe/${owner.id}'`,
        ],
    });
});

test("read a person's membership from their own home alone", async () => {
    // give a company a space, and act as the home of somebody else
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const member = await fixture.signIn("member@example.com");
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const { spaceId, accountId } = await fixture.createSpace(owner);
    const homeOf = async (person: TestPerson) => {
        const home = await fixture.personalHome(person);
        await fixture.startIdentity(home.spaceId, home.machine);

        return { ...home, client: fixture.as(home.spaceId).client(accountPackage) };
    };
    const [home, other] = [await homeOf(member), await homeOf(stranger)];
    const membership = async (asked = spaceId) =>
        await home.client.user.membership({ id: member.id, space: asked });

    // let them in by a role, then by a share the space reports, and as anyone
    const company = space.reference(accountId, spaceId);
    const access = new TestAccess(fixture.database, fixture.environment);
    const { relationship } = owner.client(objectPackage);
    const found: Record<string, string | null> = { before: await membership() };
    const role = await relationship.create({
        object: company,
        role: Role.VIEWER,
        subject: member.subject,
    });
    found["with a role"] = await membership();
    await relationship.delete({ scope: accountId, id: role.id });
    found["without it"] = await membership();
    const share = await access.replicateRelationship(company, COLLABORATOR, member.subject);
    found["with a share"] = await membership();
    const expiresAt = fixture.clock.now() + 1;
    await fixture.database.transaction(
        async (transaction) =>
            await transaction
                .update(accessRelationship)
                .set({ expiresAt })
                .where(eq(accessRelationship.id, share)),
    );
    found["before its end"] = await membership();
    await fixture.simulation.jump(expiresAt);
    found["after its end"] = await membership();
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.delete(accessRelationship).where(eq(accessRelationship.id, share)),
    );
    await relationship.create({
        object: company,
        role: Role.VIEWER,
        subject: anyone.reference("*", "*"),
    });
    found["as anyone"] = await membership();
    found["in a home open to anyone"] = await membership(other.spaceId);
    found["in their own home"] = await membership(home.spaceId);
    found["in no space"] = await membership(Identifier.create("space", fixture.environment));

    // delete the company's space, which they are in by a role again
    await relationship.create({ object: company, role: Role.VIEWER, subject: member.subject });
    found["with a role again"] = await membership();
    await fixture.database.transaction(
        async (transaction) =>
            await transaction
                .update(space.table)
                .set({ deletedAt: 1 })
                .where(eq(space.table.id, spaceId)),
    );
    found["in a deleted space"] = await membership();

    // suspend them in their own home
    await fixture.database.transaction(
        async (transaction) =>
            await transaction
                .update(user.table)
                .set({ suspendedAt: 1 })
                .where(eq(user.table.id, member.id)),
    );
    found["suspended"] = await membership(home.spaceId);
    expect(found).toEqual({
        before: null,
        "with a role": "member",
        "without it": null,
        "with a share": COLLABORATOR,
        "before its end": COLLABORATOR,
        "after its end": null,
        "as anyone": null,
        "in a home open to anyone": null,
        "in their own home": "member",
        "in no space": null,
        "with a role again": "member",
        "in a deleted space": null,
        suspended: null,
    });

    // refuse everybody else
    const asked = { id: member.id, space: spaceId };
    expect([
        (await refusal(other.client.user.membership(asked)))[1],
        (await refusal(owner.client(accountPackage).user.membership(asked)))[1],
    ]).toEqual(["PERMISSION_DENIED", "PERMISSION_DENIED"]);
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
        object: onAccount,
        role: Role.EDITOR,
        subject: member.subject,
    });

    // make a group in each account
    const createGroup = async (scope: Identifier<"account">, name: string) => {
        const created = await owner.client(accountPackage).group.create({
            scope,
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
            await decide(subject, group.permission("write"), readers),
            await decide(subject, group.permission("read"), others),
            await decide(subject, account.permission("read"), onAccount),
        ]),
    );
    expect(decided).toEqual([
        ["allowed", "allowed", "allowed", "allowed"],
        ["allowed", "denied", "denied", "allowed"],
    ]);
});

test("let a home receive for people", async () => {
    // sign a person up, their home on their user row
    await using accounts = await TestAccount.open();
    const person = await accounts.signIn("person@example.com");
    const { authorizer } = accounts.store;

    // decide a permission on the person as a subject
    const decide = async (subject: Subject, permission: "follow" | "contact") => {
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

    // allow `follow` to the person alone, and `recipient` to their home alone
    const home = principal.space.reference(Scope.universe.id, person.home);
    const other = principal.space.reference(
        Scope.universe.id,
        Identifier.create("space", accounts.environment),
    );
    expect([
        await decide(person.subject, "follow"),
        await decide(home, "follow"),
        await decide(home, "contact"),
        await decide(other, "contact"),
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
    for (const [person, given] of [
        [publisher, { relation: "publisher" }],
        [editor, { role: Role.EDITOR }],
    ] as const) {
        await owner.client(objectPackage).relationship.create({
            object: onAccount,
            ...given,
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
