import type { Environment } from "@destack/environment";
import { eq } from "@destack/db";
import { Identifier } from "@destack/schema";
import { ObjectReference, RequestId } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { session } from "../src/object/session.ts";
import { KeyPair, Proof, type ProofRequest, PublicKey } from "@destack/identity";
import { client } from "../src/object/client.ts";
import { key } from "../src/object/key.ts";
import accountPackage from "../src/package.ts";
import { TestAccount, STRANGER_EMAIL } from "../src/test/index.ts";

/** The browser's public key of RFC 8291's example subscription. */
const RFC_8291_KEY =
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";

/** The authentication secret of RFC 8291's example subscription. */
const RFC_8291_AUTH = "BTBZMqHH6r4Tts7J_aSIgg";

/** One day in milliseconds. */
const DAY = 24 * 60 * 60 * 1000;

/** Sort client identifiers as the sessions' listing does. */
function sortIds(ids: readonly string[]): string[] {
    return ids.toSorted((left, right) => left.localeCompare(right));
}

/** Sign a proof for a client or machine by a key pair at a time, of a request if given. */
function prove(
    pair: KeyPair,
    subject: string,
    now: number,
    world: Pick<Environment, "crypto" | "random">,
    request?: ProofRequest,
): Promise<string> {
    return Proof.sign(pair.privateKey, pair.publicKey, subject, now, world, request);
}

test("register clients with proven keys and revoke them with the sessions linked to them", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const again = await fixture.signIn("person@example.com");
    const now = fixture.clock.now();

    // register a computer, the first session staying on the client it signed in on
    const laptop = await owner.client(accountPackage).client.create({
        scope: owner.id,
        requestId: RequestId.create(fixture.store.environment),
        name: "laptop",
        kind: "native",
        platform: "macOS",
    });
    expect(laptop).toEqual({
        id: laptop.id,
        createdAt: laptop.createdAt,
        ...ObjectReference.columns("createdBy", owner.subject),
        ...ObjectReference.columns("updatedBy", owner.subject),
        managerInstallationId: null,
        managerPackageId: null,
        managerName: null,
        detachedAt: null,
        detachedFields: [],
        updatedAt: laptop.createdAt,
        revision: 1,
        labels: {},
        scope: owner.id,
        name: "laptop",
        kind: "native",
        platform: "macOS",
        platformVersion: null,
        architecture: null,
        model: null,
        machineId: null,
        version: null,
        lastActiveAt: laptop.createdAt,
        issuer: null,
        subject: null,
        revokedAt: null,
    });
    const linked = async () =>
        (
            await fixture.storage.database
                .select({ clientId: session.table.clientId })
                .from(session.table)
                .where(eq(session.table.userId, owner.id))
        )
            .map((row) => String(row.clientId))
            .toSorted((left, right) => left.localeCompare(right));
    expect(await linked()).toEqual(sortIds([owner.clientId, again.clientId]));

    // register a browser profile
    const browser = await owner.client(accountPackage).client.create({
        scope: owner.id,
        requestId: RequestId.create(fixture.store.environment),
        name: "Firefox",
        kind: "browser",
    });
    expect(await linked()).toEqual(sortIds([owner.clientId, again.clientId]));

    // register a key the client proves it has
    const pair = (await KeyPair.generate(fixture.environment.crypto)).pair;
    const parent = { ...client.typeReference, id: laptop.id };
    const register = async (publicKey: PublicKey, proof: string) =>
        owner.client(accountPackage).key.create({
            scope: owner.id,
            requestId: RequestId.create(fixture.store.environment),
            parent,
            publicKey,
            proof,
        });
    const registered = await register(
        pair.publicKey,
        await prove(pair, laptop.id, fixture.store.clock.now(), fixture.environment),
    );
    expect(registered).toEqual({
        id: registered.id,
        createdAt: registered.createdAt,
        ...ObjectReference.columns("createdBy", owner.subject),
        ...ObjectReference.columns("updatedBy", owner.subject),
        managerInstallationId: null,
        managerPackageId: null,
        managerName: null,
        detachedAt: null,
        detachedFields: [],
        updatedAt: registered.createdAt,
        revision: 1,
        labels: {},
        scope: owner.id,
        parentPackageId: client.typeReference.packageId,
        parentType: "client",
        parentId: laptop.id,
        publicKey: pair.publicKey,
        thumbprint: await PublicKey.thumbprint(pair.publicKey, fixture.environment.crypto),
        verifiedAt: registered.createdAt,
        expiresAt: registered.createdAt + 365 * DAY,
        revokedAt: null,
        suspendedAt: null,
    });
    expect(
        await refusal(
            register(
                pair.publicKey,
                await prove(pair, laptop.id, fixture.store.clock.now(), fixture.environment),
            ),
        ),
    ).toEqual(["CONFLICT", "OBJECT_EXISTS", "'key' with the same 'thumbprint' already exists"]);

    // refuse a proof for another client
    const other = (await KeyPair.generate(fixture.environment.crypto)).pair;
    const elsewhere = await prove(
        other,
        "client-elsewhere",
        fixture.store.clock.now(),
        fixture.environment,
    );
    expect(await refusal(register(other.publicKey, elsewhere))).toEqual([
        "BAD_REQUEST",
        "PROOF_INVALID",
        "key proof is for another subject or time",
    ]);

    // link the second session with a proof by the registered key
    const link = async (proof: string) =>
        again.client(accountPackage).client.link({
            scope: owner.id,
            id: laptop.id,
            requestId: RequestId.create(fixture.store.environment),
            proof,
        });
    expect(
        await refusal(
            link(await prove(other, laptop.id, fixture.store.clock.now(), fixture.environment)),
        ),
    ).toEqual([
        "FORBIDDEN",
        "KEY_PROOF_DENIED",
        "key proof is forbidden: it does not match an active key of the client",
    ]);
    const proof = await prove(pair, laptop.id, fixture.store.clock.now(), fixture.environment);
    await link(proof);
    expect(await linked()).toEqual(sortIds([owner.clientId, laptop.id]));

    // refuse the same proof a second time
    expect(await refusal(link(proof))).toEqual([
        "BAD_REQUEST",
        "PROOF_INVALID",
        "key proof is invalid: it was already used",
    ]);

    // prove the key again as the owner, linking no session, and refuse the spent proof
    const proveKey = async (signed: string, request?: ProofRequest) =>
        owner.client(accountPackage).client.prove({
            scope: owner.id,
            id: laptop.id,
            requestId: RequestId.create(fixture.store.environment),
            proof: signed,
            ...(request === undefined ? {} : { request }),
        });
    const fresh = await prove(pair, laptop.id, fixture.store.clock.now(), fixture.environment);
    const proven = await proveKey(fresh);
    expect({
        proven: [proven.id, proven.lastActiveAt],
        linked: await linked(),
        spent: await refusal(proveKey(fresh)),
    }).toEqual({
        proven: [laptop.id, fixture.store.clock.now()],
        linked: sortIds([owner.clientId, laptop.id]),
        spent: ["BAD_REQUEST", "PROOF_INVALID", "key proof is invalid: it was already used"],
    });

    // prove a request proof for its own request, refusing it for another
    const bind = { method: "POST", url: "https://home.test/client/bind" };
    const signRequest = () =>
        prove(pair, laptop.id, fixture.store.clock.now(), fixture.environment, bind);
    const requested = await proveKey(await signRequest(), bind);
    expect({
        requested: requested.id,
        elsewhere: await refusal(
            proveKey(await signRequest(), { ...bind, url: "https://elsewhere.test/client/bind" }),
        ),
        unstated: await refusal(proveKey(await signRequest())),
    }).toEqual({
        requested: laptop.id,
        elsewhere: ["BAD_REQUEST", "PROOF_INVALID", "key proof is for another request"],
        unstated: ["BAD_REQUEST", "PROOF_INVALID", "key proof is for another request"],
    });

    // hide the client from another user
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    expect(
        await refusal(
            stranger.client(accountPackage).client.get({ scope: owner.id, id: laptop.id }),
        ),
    ).toEqual(["NOT_FOUND", "NOT_FOUND", `client '${laptop.id}' not found`]);

    // store the browser's push subscription
    const push = {
        url: "https://push.example.com/subscription",
        keys: { p256dh: RFC_8291_KEY, auth: RFC_8291_AUTH },
    };
    const stored = async () =>
        (
            await fixture.storage.database
                .select({ push: client.table.push })
                .from(client.table)
                .where(eq(client.table.id, browser.id))
        ).map((row) => row.push);
    const subscribed = await owner.client(accountPackage).client.subscribe({
        scope: owner.id,
        id: browser.id,
        requestId: RequestId.create(fixture.store.environment),
        push,
    });
    const refusedPush = await refusal(
        owner.client(accountPackage).client.subscribe({
            scope: owner.id,
            id: laptop.id,
            requestId: RequestId.create(fixture.store.environment),
            push,
        }),
    );
    expect(await stored()).toEqual([push]);
    await owner.client(accountPackage).client.unsubscribe({
        scope: owner.id,
        id: browser.id,
        requestId: RequestId.create(fixture.store.environment),
    });
    expect([subscribed, refusedPush, await stored()]).toEqual([
        { ...browser, revision: browser.revision + 1 },
        [
            "BAD_REQUEST",
            "PUSH_BROWSER_REQUIRED",
            "browser client is required: only browsers can subscribe to push",
        ],
        [null],
    ]);

    // revoke the computer, its key and the session linked to it, refusing its proofs after
    const linkedLaptop = await owner.client(accountPackage).client.get({
        scope: owner.id,
        id: laptop.id,
    });
    const revoked = await owner.client(accountPackage).client.revoke({
        scope: owner.id,
        id: laptop.id,
        requestId: RequestId.create(fixture.store.environment),
    });
    const ended = await fixture.storage.database
        .select({ revokedAt: key.table.revokedAt })
        .from(key.table)
        .where(eq(key.table.id, registered.id));
    const afterRevoke = await refusal(
        proveKey(await prove(pair, laptop.id, fixture.store.clock.now(), fixture.environment)),
    );
    expect({
        revoked,
        ended,
        afterRevoke,
        exchanged: await refusal(
            fixture.issuer.exchange(await again.token(), accountPackage.id, {}),
        ),
    }).toEqual({
        revoked: {
            ...linkedLaptop,
            revision: linkedLaptop.revision + 1,
            updatedAt: now,
            revokedAt: now,
        },
        ended: [{ revokedAt: now }],
        afterRevoke: [
            "PRECONDITION_FAILED",
            "CREDENTIAL_BLOCKED",
            "cannot use client: it is revoked",
        ],
        exchanged: [
            "BAD_REQUEST",
            "GRANT_INVALID",
            "the token endpoint refused the request: invalid_grant: authentication required: the person's session ended",
        ],
    });
});

test("return the first registration of a browser registered twice", async () => {
    // register a browser by the id it generated, twice, as a page opening again does
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const id = Identifier.create("client", fixture.environment);
    const register = () =>
        owner.client(accountPackage).client.create({
            id,
            scope: owner.id,
            requestId: RequestId.create(fixture.store.environment),
            name: "Firefox",
            kind: "browser",
        });
    const first = await register();

    // return the first registration again
    expect(await register()).toEqual(first);
});

test("refuse a stranger a registered client id", async () => {
    // register a browser as one person
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const id = Identifier.create("client", fixture.environment);
    const register = (person: typeof owner) =>
        person.client(accountPackage).client.create({
            id,
            scope: person.id,
            requestId: RequestId.create(fixture.store.environment),
            name: "Firefox",
            kind: "browser",
        });
    await register(owner);

    // refuse the stranger the same id without showing the client
    expect(await refusal(register(stranger))).toEqual([
        "NOT_FOUND",
        "NOT_FOUND",
        "client not found",
    ]);
});

test("refresh a person's access token once it expires, and keep calling as the person", async () => {
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("person@example.com");

    // read the person's account, then again past the access token's expiry
    const read = () =>
        person.client(accountPackage).account.get({ scope: person.id, id: person.account });
    const issued = await person.tokens();
    const before = await read();
    await fixture.simulation.jump(issued.expiresAt + 1);
    const after = await read();
    const refreshed = await person.tokens();

    // call with a new access token and refresh token, reading the same account
    expect({
        account: after,
        isAccessTokenNew: refreshed.accessToken !== issued.accessToken,
        isRefreshTokenNew: refreshed.refreshToken !== issued.refreshToken,
        isCurrent: refreshed.expiresAt > fixture.clock.now(),
    }).toEqual({
        account: before,
        isAccessTokenNew: true,
        isRefreshTokenNew: true,
        isCurrent: true,
    });
});
