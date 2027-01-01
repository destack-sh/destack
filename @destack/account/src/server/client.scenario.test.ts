import { creation } from "../test/fixture.ts";
import type { Environment } from "@destack/environment";
import { eq } from "@destack/db";
import { Identifier, present } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { session } from "../object/session.ts";
import { SpaceSession, spaceSession } from "../object/space-session.ts";
import { SIGN_OUT_PATH } from "../authentication/path.ts";
import { KeyPair, Proof, type ProofRequest, PublicKey } from "@destack/identity";
import { client } from "../object/client.ts";
import { key } from "../object/key.ts";
import accountPackage from "../package.ts";
import { TestAccount, STRANGER_EMAIL } from "../test/index.ts";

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

test("register and revoke clients", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const again = await fixture.signIn("person@example.com");
    const now = fixture.clock.now();

    // register a computer, the first session staying on the client it signed in on
    const laptop = await owner.client(accountPackage).client.create({
        scope: owner.id,
        name: "laptop",
        kind: "native",
        platform: "macOS",
    });
    expect(laptop).toEqual({
        id: laptop.id,
        ...creation(owner.subject, laptop.createdAt),
        scope: owner.id,
        name: "laptop",
        kind: "native",
        platform: "macOS",
        platformVersion: null,
        architecture: null,
        model: null,
        machine: null,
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
        ...creation(owner.subject, registered.createdAt),
        scope: owner.id,
        parent: client.reference(laptop.scope, laptop.id),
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
            proof,
        });
    expect(
        await refusal(
            link(await prove(other, laptop.id, fixture.store.clock.now(), fixture.environment)),
        ),
    ).toEqual([
        "FORBIDDEN",
        "KEY_PROOF_DENIED",
        "key proof is forbidden: does not match an active key of the client",
    ]);
    const proof = await prove(pair, laptop.id, fixture.store.clock.now(), fixture.environment);
    await link(proof);
    expect(await linked()).toEqual(sortIds([owner.clientId, laptop.id]));

    // refuse the same proof a second time
    expect(await refusal(link(proof))).toEqual([
        "BAD_REQUEST",
        "PROOF_INVALID",
        "key proof is invalid: was already used",
    ]);

    // prove the key again as the owner, linking no session, and refuse the spent proof
    const proveKey = async (signed: string, request?: ProofRequest) =>
        owner.client(accountPackage).client.prove({
            scope: owner.id,
            id: laptop.id,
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
        spent: ["BAD_REQUEST", "PROOF_INVALID", "key proof is invalid: was already used"],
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
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `client '${laptop.id}' not found`]);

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
        push,
    });
    const refusedPush = await refusal(
        owner.client(accountPackage).client.subscribe({
            scope: owner.id,
            id: laptop.id,
            push,
        }),
    );
    expect(await stored()).toEqual([push]);
    await owner.client(accountPackage).client.unsubscribe({
        scope: owner.id,
        id: browser.id,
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
        afterRevoke: ["PRECONDITION_FAILED", "CREDENTIAL_BLOCKED", "cannot use client: revoked"],
        exchanged: [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "authentication required: the person's session ended",
        ],
    });
});

test("register a browser once", async () => {
    // register a browser as one person
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("person@example.com");
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const id = Identifier.create("client", fixture.environment);
    const register = (person: typeof owner) =>
        person.client(accountPackage).client.create({
            id,
            scope: person.id,
            name: "Firefox",
            kind: "browser",
        });
    const first = await register(owner);

    // answer the same registration again
    expect(await register(owner)).toEqual(first);

    // refuse the stranger the same id without showing the client
    expect(await refusal(register(stranger))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        "client not found",
    ]);
});

test("end a browser's client with its session", async () => {
    // sign in on a browser, and open its session at the person's home
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const { database, environment, store } = fixture;
    const { spaceId, machine } = await fixture.personalHome(person);
    await fixture.startIdentity(spaceId, machine);
    const own = present(
        await database
            .snapshot()
            .read(session.table)
            .findFirst({ where: { scope: person.id, client: { isNull: true } } }),
        "the browser's session",
    );
    await SpaceSession.open(store, database.snapshot(), {
        user: person.id,
        space: person.home,
        credential: own.id,
    });
    const opened = present(
        await database
            .snapshot()
            .read(spaceSession.table)
            .findFirst({ where: { session: { id: own.id } } }),
        "the session at the home",
    );

    // register the browser with its key, and subscribe it
    const accounts = person.client(accountPackage);
    const { id } = await accounts.client.create({
        scope: person.id,
        name: "Firefox",
        kind: "browser",
    });
    const { pair } = await KeyPair.generate(environment.crypto);
    const sign = () => prove(pair, id, environment.clock.now(), environment);
    await accounts.key.create({
        scope: person.id,
        parent: { ...client.typeReference, id },
        publicKey: pair.publicKey,
        proof: await sign(),
    });
    await accounts.client.prove({
        scope: person.id,
        id,
        proof: await sign(),
        spaceSession: opened.id,
    });
    const push = {
        url: "https://push.example.com/subscription",
        keys: { p256dh: RFC_8291_KEY, auth: RFC_8291_AUTH },
    };
    await accounts.client.subscribe({ scope: person.id, id, push });

    // read the browsers that receive the notifications
    const browsers = async () =>
        (await fixture.as(person.home).client(accountPackage).user.recipient({ id: person.id }))
            .browsers;
    const before = await browsers();

    // sign in again, then sign out
    await browser.signIn("ada@example.com", () => fixture.code());
    const again = await browsers();
    const signedOut = await browser.fetch(SIGN_OUT_PATH, {});
    expect({
        before,
        again,
        signedOut: signedOut.status,
        after: await browsers(),
        ended: (await accounts.client.get({ scope: person.id, id })).revokedAt !== null,
    }).toEqual({
        before: [{ id, ...push }],
        again: [{ id, ...push }],
        signedOut: 200,
        after: [],
        ended: true,
    });
});

test("list browsers until their session expires", async () => {
    // subscribe a browser of a person
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("ada@example.com");
    const { spaceId, machine } = await fixture.personalHome(person);
    await fixture.startIdentity(spaceId, machine);
    const push = {
        url: "https://push.example.com/subscription",
        keys: { p256dh: RFC_8291_KEY, auth: RFC_8291_AUTH },
    };
    const id = await person.subscribe(push);

    // read the browsers, and once more as the session expires
    const browsers = async () =>
        (await fixture.as(person.home).client(accountPackage).user.recipient({ id: person.id }))
            .browsers;
    const before = await browsers();
    const sessions = await fixture.database
        .snapshot()
        .read(session.table)
        .findMany({ where: { scope: person.id } });
    const linked = present(
        sessions.find((each) => each.client?.id === id),
        "the browser's session",
    );
    await fixture.simulation.sleep(linked.expiresAt - fixture.clock.now());
    expect({ before, after: await browsers() }).toEqual({ before: [{ id, ...push }], after: [] });
});
