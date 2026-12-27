import objectPackage from "@destack/object/package";
import {
    accessGrant,
    AuthorizationDetail,
    type GrantPermission,
    type Permission,
    principal,
} from "@destack/access";
import { eq } from "@destack/db";
import { Identifier, present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, single, test } from "@destack/test";
import { GRANT_DETAIL, type ConsentRequest } from "../authentication/index.ts";
import { account, client, session, space, user } from "../object/index.ts";
import accountPackage from "../package.ts";
import { ACCESS_TOKEN_TYPE, PERSONAL_ACCESS_TOKEN_TYPE } from "./index.ts";
import { Credential } from "../credential/index.ts";
import { TestAccount, TestJwt, OWNER_EMAIL, STRANGER_EMAIL } from "../test/index.ts";

/** How long the personal access token here lasts, a day in milliseconds. */
const PERSONAL_TOKEN_MILLISECONDS = 86_400_000;

/** The browser's public key of RFC 8291's example subscription. */
const RFC_8291_KEY =
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";

/** The authentication secret of RFC 8291's example subscription. */
const RFC_8291_AUTH = "BTBZMqHH6r4Tts7J_aSIgg";

test("act under a person's grant", async () => {
    // store the owner's browser with a push subscription, and an installation of their home with an identity
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { spaceId, machine } = await fixture.personalHome(owner);
    await fixture.startIdentity(spaceId, machine);
    const browser = await owner.client(accountPackage).client.create({
        scope: owner.id,
        name: "Firefox",
        kind: "browser",
    });
    await owner.client(accountPackage).client.subscribe({
        scope: owner.id,
        id: browser.id,
        push: {
            url: "https://push.example.com/1",
            keys: { p256dh: RFC_8291_KEY, auth: RFC_8291_AUTH },
        },
    });
    const inbox = principal.installation.reference(
        spaceId,
        Identifier.create("installation", fixture.environment),
    );

    // consent as the owner: grant the installation forgetting push subscriptions
    const granted = await owner.client(objectPackage).grant.create({
        scope: owner.id,
        delegate: inbox,
        permissions: [{ permission: client.permission("unsubscribe"), scope: owner.id }],
    });

    // exchange the installation's token for the owner's under a named or the only grant
    const exchange = async (grants?: readonly Identifier<"grant">[]) =>
        fixture.identityOf(inbox).exchange(accountPackage.id, {
            subject: owner.subject,
            ...(grants === undefined ? {} : { grants }),
        });
    const acting = fixture.issuer.accounts(await exchange([granted.id]));

    // refuse a chain linking a grant the universe stores no record of
    const unknown = Identifier.create("grant", fixture.environment);
    const unlinked = await refusal(exchange([granted.id, unknown]));

    // forget the push subscription for the owner
    await acting.client.unsubscribe({
        scope: owner.id,
        id: browser.id,
    });
    const forgotten = await fixture.storage.database
        .select({ push: client.table.push })
        .from(client.table)
        .where(eq(client.table.id, browser.id));

    // revoke the grant, refusing any new exchange
    const listed = await owner.client(objectPackage).grant.findMany({ scope: owner.id });
    const grant = present(
        listed.find((item) => item.id === granted.id),
        "the owner's grant",
    );
    await owner.client(objectPackage).grant.revoke({
        scope: owner.id,
        id: grant.id,
        revision: grant.revision,
    });
    expect({
        listed: listed.map((item) => [item.delegate, item.permissions]),
        forgotten,
        unlinked,
        exchanged: await refusal(exchange()),
    }).toEqual({
        listed: [
            [
                principal.space.reference(Scope.universe.id, owner.home),
                [{ permission: user.permission("follow"), objectId: owner.id }],
            ],
            [inbox, [{ permission: client.permission("unsubscribe"), scope: owner.id }]],
        ],
        forgotten: [{ push: null }],
        unlinked: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's grant or sign-in ended",
        ],
        exchanged: [
            "BAD_REQUEST",
            "CLIENT_INVALID",
            `the token endpoint refused the request: unauthorized_client: ${owner.id} has no grant to ${inbox.id}`,
        ],
    });
});

test("bind grant tokens to the session", async () => {
    // grant an installation of the owner's space reading their clients
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { spaceId, machine } = await fixture.createSpace(owner);
    await fixture.startIdentity(spaceId, machine);
    const inbox = principal.installation.reference(
        spaceId,
        Identifier.create("installation", fixture.environment),
    );
    await owner.client(objectPackage).grant.create({
        scope: owner.id,
        delegate: inbox,
        permissions: [{ permission: client.permission("read"), scope: owner.id }],
    });

    // exchange the installation's token for the owner's within their session
    const [signedIn] = await fixture.storage.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.userId, owner.id));
    const sessionId = present(signedIn, "the owner's session").id;
    const exchange = async () =>
        fixture.identityOf(inbox).exchange(accountPackage.id, {
            subject: owner.subject,
            credential: sessionId,
        });
    const { log } = fixture.storage.database;
    const granted = await fixture.store.watermark(Scope.universe.id);
    const accessToken = await exchange();
    const exchanged = await log.position();
    const stamped = single(
        present(TestJwt.claims(accessToken).caller.credential.watermarks, "the watermarks"),
    );

    // end the session, refusing the next exchange within it
    await owner.client(accountPackage).session.revoke({
        userId: owner.id,
        id: sessionId,
    });

    // stamp the universe's watermark at the exchange
    const { sequence, ...position } = stamped;
    const { sequence: grantedAt, ...grantedPosition } = granted;
    expect({ position, ended: await refusal(exchange()) }).toEqual({
        position: { ...grantedPosition, scope: Scope.universe.id },
        ended: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's grant or sign-in ended",
        ],
    });
    expect(sequence).toBeGreaterThanOrEqual(grantedAt);
    expect(sequence).toBeLessThanOrEqual(exchanged.sequence);
});

/** Grant an installation of the owner's space reading their clients, with the owner. */
async function grantInbox(fixture: TestAccount) {
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { spaceId, machine } = await fixture.createSpace(owner);
    await fixture.startIdentity(spaceId, machine);
    const inbox = principal.installation.reference(
        spaceId,
        Identifier.create("installation", fixture.environment),
    );
    await owner.client(objectPackage).grant.create({
        scope: owner.id,
        delegate: inbox,
        permissions: [{ permission: client.permission("read"), scope: owner.id }],
    });

    return { owner, inbox };
}

/** Read the client a person signed in on. */
async function clientOf(fixture: TestAccount, userId: Identifier<"user">) {
    const [found] = await fixture.storage.database
        .select({ id: client.table.id })
        .from(client.table)
        .where(eq(client.table.scope, userId));

    return present(found, `the client of ${userId}`).id;
}

test("bind exchanged tokens to the client", async () => {
    // exchange the installation's token for the owner's within the owner's client, then within a stranger's
    await using fixture = await TestAccount.open();
    const { owner, inbox } = await grantInbox(fixture);
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const [owned, foreign] = [
        await clientOf(fixture, owner.id),
        await clientOf(fixture, stranger.id),
    ];
    const exchange = (credential: typeof owned) =>
        fixture
            .identityOf(inbox)
            .exchange(accountPackage.id, { subject: owner.subject, credential });
    const within = await exchange(owned).then(() => "exchanged");
    const elsewhere = await refusal(exchange(foreign));

    // revoke the owner's client, refusing the next exchange within it
    await owner.client(accountPackage).client.revoke({
        ...client.target({ scope: owner.id, id: owned }),
    });
    expect({ within, elsewhere, revoked: await refusal(exchange(owned)) }).toEqual({
        within: "exchanged",
        elsewhere: [
            "BAD_REQUEST",
            "CLIENT_INVALID",
            "the token endpoint refused the request: unauthorized_client: client is forbidden: another person's",
        ],
        revoked: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's grant or sign-in ended",
        ],
    });
});

test("grant space permissions implicitly, asking consent for the rest", async () => {
    // start identities for the owner's home and a shared space, each with an installation
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const home = await fixture.personalHome(owner);
    const shared = await fixture.createSpace(owner);
    await fixture.startIdentity(home.spaceId, home.machine);
    await fixture.startIdentity(shared.spaceId, shared.machine);
    const installation = (spaceId: Identifier<"space">) =>
        principal.installation.reference(
            spaceId,
            Identifier.create("installation", fixture.environment),
        );
    const [notes, inbox, stranger] = [
        installation(home.spaceId),
        installation(shared.spaceId),
        installation(shared.spaceId),
    ];
    const [signedIn] = await fixture.storage.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.userId, owner.id));
    const sessionId = present(signedIn, "the owner's session").id;

    // ask for reading clients within a scope, as a delegate's grant detail
    const description = {
        package: accountPackage.id,
        id: "permission.client.read",
        source: "See devices",
        values: {},
    };
    const requested = (
        delegate: typeof notes,
        scope: string,
        within: "space" | "account",
    ): ConsentRequest => ({
        type: GRANT_DETAIL,
        delegate,
        installation: "app",
        package: "@example/app",
        packageId: accountPackage.id,
        space: `@${owner.handle}`,
        permissions: [
            { entry: { permission: client.permission("read"), scope }, within, description },
        ],
    });
    const asDelegate = (
        [delegate, spaceId]: readonly [typeof notes, Identifier<"space">],
        scope: string,
        within: "space" | "account",
        credential: typeof sessionId | null = sessionId,
    ) =>
        fixture.identityOf(delegate).exchange(accountPackage.id, {
            subject: owner.subject,
            partition: spaceId,
            ...(credential === null ? {} : { credential }),
            requested: requested(delegate, scope, within),
        });

    // grant within the shared space, ask consent outside it or unbound, and refuse a forged session
    await asDelegate([inbox, shared.spaceId], shared.spaceId, "space");
    const outside = await refusal(asDelegate([inbox, shared.spaceId], shared.accountId, "account"));
    const unbound = await refusal(
        asDelegate([stranger, shared.spaceId], shared.spaceId, "space", null),
    );
    const forged = await refusal(
        asDelegate(
            [stranger, shared.spaceId],
            shared.spaceId,
            "space",
            Identifier.create("session", fixture.environment),
        ),
    );

    // ask consent for the home installation outside the home
    const homeDelegate = await refusal(asDelegate([notes, home.spaceId], owner.id, "account"));
    const homePerson = await refusal(
        owner.exchange(accountPackage.id, {
            partition: home.spaceId,
            requested: requested(notes, owner.id, "account"),
        }),
    );
    const grants = await fixture.storage.database
        .select({ delegate: accessGrant.delegateId, permissions: accessGrant.permissions })
        .from(accessGrant)
        .where(eq(accessGrant.scope, owner.id));

    // check the outcomes and the stored grants
    const consent = (delegate: typeof notes) => [
        "BAD_REQUEST",
        "CONSENT_REQUIRED",
        `the token endpoint refused the request: consent_required: consent is required: '${owner.id}' has not granted '${delegate.id}' 'client.read'`,
    ];
    expect({ outside, unbound, forged, homeDelegate, homePerson, grants }).toEqual({
        outside: consent(inbox),
        unbound: consent(stranger),
        forged: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's grant or sign-in ended",
        ],
        homeDelegate: consent(notes),
        homePerson: consent(notes),
        grants: [
            {
                delegate: home.spaceId,
                permissions: [{ permission: user.permission("follow"), objectId: owner.id }],
            },
            {
                delegate: inbox.id,
                permissions: [{ permission: client.permission("read"), scope: shared.spaceId }],
            },
        ],
    });
});

test("act for a person on the account of its space alone", async () => {
    // start the identity of a shared account's space, beside another account's
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const shared = await fixture.createSpace(owner);
    const other = await fixture.createSpace(owner);
    await fixture.startIdentity(shared.spaceId, shared.machine);
    const delegate = principal.space.reference(Scope.universe.id, shared.spaceId);

    // name its account, then another one and what is the owner's, by itself and in its scope
    const publish = { permission: account.permission("publish"), objectId: shared.accountId };
    const personal = [
        { permission: user.permission("follow"), objectId: owner.id },
        { permission: account.permission("publish"), objectId: other.accountId },
        { permission: account.permission("publish"), objectId: owner.account },
        { permission: space.permission("read"), objectId: owner.home },
        { permission: client.permission("read"), scope: owner.id, objectId: "client-1" },
        { permission: space.permission("read"), scope: owner.account, objectId: owner.home },
        { permission: client.permission("read"), scope: owner.home, objectId: "client-1" },
    ];

    // ask the owner for each within their session
    const [signedIn] = await fixture.storage.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.userId, owner.id));
    const credential = present(signedIn, "the owner's session").id;
    const exchange = async (entries: readonly GrantPermission[]) => {
        const description = {
            package: accountPackage.id,
            id: "permission.object",
            source: "Use one object",
            values: {},
        };
        const requested: ConsentRequest = {
            type: GRANT_DETAIL,
            delegate,
            package: "@example/app",
            packageId: accountPackage.id,
            space: "@example",
            permissions: entries.map((entry) => ({ entry, within: "account", description })),
        };

        return await fixture
            .identityOf(delegate)
            .exchange(accountPackage.id, { subject: owner.subject, credential, requested });
    };
    const asked = await Promise.all(
        [publish, ...personal].map(async (entry) => (await refusal(exchange([entry])))[1]),
    );

    // redeem a grant of all of them that the owner's own client gave
    await owner.client(objectPackage).grant.create({
        scope: owner.id,
        delegate,
        permissions: [publish, ...personal],
    });
    const token = await fixture
        .identityOf(delegate)
        .exchange(accountPackage.id, { subject: owner.subject });

    const details = present(TestJwt.claims(token).authorization_details, "the token's limit");
    const permissions = details.flatMap((detail) => AuthorizationDetail.permissions(detail));

    expect({ asked, permissions }).toEqual({
        asked: ["CONSENT_REQUIRED", ...personal.map(() => "CLIENT_INVALID")],
        permissions: [publish],
    });
});

test("act as Home without a question in the person's own account alone", async () => {
    // start the identities of the owner's home and of a shared account's space
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const home = await fixture.personalHome(owner);
    const shared = await fixture.createSpace(owner);
    await fixture.startIdentity(home.spaceId, home.machine);
    await fixture.startIdentity(shared.spaceId, shared.machine);

    // open Home in each as each person, which acts as them in their home and account
    const open = async (person: typeof owner, spaceId: Identifier<"space">) => {
        const delegate = principal.installation.reference(
            spaceId,
            Identifier.create("installation", fixture.environment),
        );
        const description = {
            package: accountPackage.id,
            id: "permission.wildcard",
            source: "Act as you",
            values: {},
        };
        const requested: ConsentRequest = {
            type: GRANT_DETAIL,
            delegate,
            installation: "home",
            package: "@example/home",
            packageId: accountPackage.id,
            space: `@${owner.handle}`,
            permissions: [person.id, person.home, person.account].map((scope) => ({
                entry: { permission: "*", scope },
                within: "home",
                description,
            })),
        };
        const outcome = await refusal(
            person.exchange(accountPackage.id, { partition: spaceId, requested }),
        );

        return outcome === "done" ? outcome : outcome[1];
    };
    expect({
        home: await open(owner, home.spaceId),
        shared: await open(owner, shared.spaceId),
        strangerAtHome: await open(stranger, home.spaceId),
        strangerInShared: await open(stranger, shared.spaceId),
    }).toEqual({
        home: "done",
        shared: "CLIENT_INVALID",
        strangerAtHome: "CLIENT_INVALID",
        strangerInShared: "CLIENT_INVALID",
    });
});

test("refuse a delegate to ask for its person", async () => {
    // start the identities of the owner's home and of a stranger's
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const foreign = await fixture.personalHome(stranger);
    await fixture.startIdentity(foreign.spaceId, foreign.machine);
    const [signedIn] = await fixture.storage.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.userId, owner.id));
    const { id: credential } = present(signedIn, "the owner's session");

    // act for the owner in the stranger's installation, by a permission every page gets
    const installation = (spaceId: Identifier<"space">) =>
        principal.installation.reference(
            spaceId,
            Identifier.create("installation", fixture.environment),
        );
    const requested = (
        delegate: ReturnType<typeof installation>,
        entry: ConsentRequest["permissions"][number]["entry"],
    ): ConsentRequest => ({
        type: GRANT_DETAIL,
        delegate,
        installation: "home",
        package: "@example/home",
        packageId: accountPackage.id,
        space: `@${owner.handle}`,
        permissions: [
            {
                entry,
                within: "universe",
                description: {
                    package: accountPackage.id,
                    id: "permission.user.read",
                    source: "See your name",
                    values: {},
                },
            },
        ],
    });
    const acting = installation(foreign.spaceId);
    const token = await fixture.identityOf(acting).exchange(accountPackage.id, {
        subject: owner.subject,
        credential,
        requested: requested(acting, { permission: user.permission("read") }),
    });

    // ask with its token for an installation of the owner's own home, and by each other parameter
    const { issuer } = fixture;
    const exchange = async (
        bound: Parameters<typeof issuer.exchange>[2],
        subjectToken: Parameters<typeof issuer.exchange>[0] = { token, type: ACCESS_TOKEN_TYPE },
    ) => {
        const outcome = await refusal(issuer.exchange(subjectToken, accountPackage.id, bound));

        return outcome === "done" ? outcome : outcome[2];
    };
    const wanted = requested(installation(owner.home), { permission: user.permission("write") });
    const personal = await Credential.create("personal-access-token", fixture.environment);
    await (await fixture.elevate(owner)).client(accountPackage).client.issue({
        scope: owner.id,
        name: "agent",
        digest: personal.digest,
        permissions: [{ permission: account.permission("read"), scope: owner.account }],
        expiresAt: fixture.store.clock.now() + PERSONAL_TOKEN_MILLISECONDS,
    });
    const personalToken = { token: personal.secret, type: PERSONAL_ACCESS_TOKEN_TYPE } as const;
    const refused = await Promise.all([
        exchange({ requested: wanted }, personalToken),
        exchange({ requested: wanted }),
        exchange({ subject: owner.subject }),
        exchange({ credential }),
        exchange({ grants: [Identifier.create("grant", fixture.environment)] }),
    ]);

    // ask as the owner in the stranger's home for an installation of their own home
    const elsewhere = await refusal(
        owner.exchange(accountPackage.id, { partition: foreign.spaceId, requested: wanted }),
    );
    const grants = await fixture.storage.database
        .select({ delegate: accessGrant.delegateId })
        .from(accessGrant)
        .where(eq(accessGrant.scope, owner.id));

    // expect each refused, and no grant beside its own
    const message =
        "the token endpoint refused the request: unauthorized_client: delegate is forbidden: a delegate can only act under its own grants";
    expect({
        refused: [...new Set(refused)],
        elsewhere,
        delegates: grants
            .map((each) => each.delegate)
            .filter((id) => id.startsWith("installation-")),
    }).toEqual({
        refused: [message],
        elsewhere: [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "the token endpoint refused the request: invalid_request: request is invalid: the delegate belongs to another space than the partition",
        ],
        delegates: [acting.id],
    });
});

test("act with the person's email through an installation", async () => {
    // start an identity for a shared space with an installation
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const shared = await fixture.createSpace(owner);
    await fixture.startIdentity(shared.spaceId, shared.machine);
    const inbox = principal.installation.reference(
        shared.spaceId,
        Identifier.create("installation", fixture.environment),
    );
    const [signedIn] = await fixture.storage.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.userId, owner.id));

    // exchange the installation's token for the owner
    const token = await fixture.identityOf(inbox).exchange(accountPackage.id, {
        subject: owner.subject,
        partition: shared.spaceId,
        credential: present(signedIn, "the owner's session").id,
        requested: {
            type: GRANT_DETAIL,
            delegate: inbox,
            installation: "app",
            package: "@example/app",
            packageId: accountPackage.id,
            space: `@${owner.handle}`,
            permissions: [
                {
                    entry: { permission: client.permission("read"), scope: shared.spaceId },
                    within: "space",
                    description: {
                        package: accountPackage.id,
                        id: "permission.client.read",
                        source: "permission.client.read",
                        values: {},
                    },
                },
            ],
        },
    });

    // sign the owner's verified email into the token
    expect(TestJwt.claims(token).caller.contacts).toEqual([
        { medium: "email", address: OWNER_EMAIL },
    ]);
});

test("merge a later grant into the live one, keeping its id", async () => {
    // start an identity for a shared space with an installation
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const shared = await fixture.createSpace(owner);
    await fixture.startIdentity(shared.spaceId, shared.machine);
    const inbox = principal.installation.reference(
        shared.spaceId,
        Identifier.create("installation", fixture.environment),
    );
    const [signedIn] = await fixture.storage.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.userId, owner.id));
    const credential = present(signedIn, "the owner's session").id;

    // grant reading clients, then reading sessions, within the shared space
    const exchange = (permission: Permission, id: string) =>
        fixture.identityOf(inbox).exchange(accountPackage.id, {
            subject: owner.subject,
            partition: shared.spaceId,
            credential,
            requested: {
                type: GRANT_DETAIL,
                delegate: inbox,
                installation: "app",
                package: "@example/app",
                packageId: accountPackage.id,
                space: `@${owner.handle}`,
                permissions: [
                    {
                        entry: { permission, scope: shared.spaceId },
                        within: "space",
                        description: { package: accountPackage.id, id, source: id, values: {} },
                    },
                ],
            },
        });
    const read = async () =>
        await fixture.storage.database
            .select({ id: accessGrant.id, permissions: accessGrant.permissions })
            .from(accessGrant)
            .where(eq(accessGrant.delegateId, inbox.id));
    await exchange(client.permission("read"), "permission.client.read");
    const [first] = await read();
    await exchange(session.permission("read"), "permission.session.read");

    // expect one grant under its first id with both permissions
    expect(await read()).toEqual([
        {
            id: present(first, "the first grant").id,
            permissions: [
                { permission: client.permission("read"), scope: shared.spaceId },
                { permission: session.permission("read"), scope: shared.spaceId },
            ],
        },
    ]);
});
