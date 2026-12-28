import { Ciphertext } from "@destack/identity";
import { Failure } from "@destack/error";
import { expect, single, test } from "@destack/test";
import { type JsonValue, present, schema } from "@destack/schema";
import { factor, recoveryCode, securityEvent, session, Session } from "../object/index.ts";
import {
    authenticatorCode,
    ORIGIN,
    PasskeyAuthenticator,
    TestAccount,
    type TestBrowser,
    TestJwt,
} from "../test/index.ts";
import type { FactorAnswer } from "./request.ts";
import { verification } from "./table.ts";

/** The person's email. */
const EMAIL = "ada@example.com";

/** Another person's email. */
const OTHER = "grace@example.com";

/** The time after which a confirmation no longer counts, in milliseconds. */
const SUDO = 15 * 60_000;

test("add an authenticator app with recovery codes", async () => {
    // add an app, which confirms its session
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser(EMAIL);
    const { recoveryCodes } = await browser.enroll();
    const stored = single(await factorsOf(fixture, person.id));

    // store its secret sealed, and one digest per code
    expect({
        stored: [stored.scope, stored.kind, stored.title, stored.usedAt],
        isSealed:
            stored.credential.kind === "authenticator" &&
            Ciphertext.safeParse(stored.credential.secret).success,
        codes: [recoveryCodes.length, await codesOf(fixture, person.id)],
        method: await methodOf(fixture, browser),
        // refuse a second app
        second: await refusalOf(browser.enroll()),
    }).toEqual({
        stored: [person.id, "authenticator", "Phone", fixture.clock.now()],
        isSealed: true,
        codes: [10, 10],
        method: "totp",
        second: ["FACTOR_EXISTS", "the authenticator already exists"],
    });
});

test("sign in with a recovery code once", async () => {
    // add an app, then stop a mailed code at the second step
    await using fixture = await TestAccount.open();
    const { person, browser: owned } = await fixture.signInBrowser(EMAIL);
    const { recoveryCodes } = await owned.enroll();
    const browser = fixture.browser();
    const isDue = await browser.signIn(EMAIL, () => fixture.code());
    const before = await browser.issuer.person();

    // complete it with a recovery code, and refuse the code elsewhere
    const [code = ""] = recoveryCodes;
    await browser.issuer.verify({ kind: "recovery", code });
    const other = fixture.browser();
    await other.signIn(EMAIL, () => fixture.code());
    const replay = await refusalOf(other.issuer.verify({ kind: "recovery", code }));
    expect({
        isDue,
        before,
        after: await browser.issuer.person(),
        method: await methodOf(fixture, browser),
        left: await codesOf(fixture, person.id),
        replay,
        replayed: await other.issuer.person(),
    }).toEqual({
        isDue: true,
        before: undefined,
        after: { id: person.id, email: EMAIL },
        method: "recovery",
        left: 9,
        replay: [
            "CODE_UNAUTHENTICATED",
            "authentication required: the recovery code is wrong or used",
        ],
        replayed: undefined,
    });
});

test("accept one of two concurrent codes", async () => {
    // answer one sign-in with the same right code twice at once
    await using fixture = await TestAccount.open();
    const { browser: owned } = await fixture.signInBrowser(EMAIL);
    const { uri } = await owned.enroll();
    const browser = fixture.browser();
    await browser.signIn(EMAIL, () => fixture.code());
    const before = await fixture.database.select().from(session.table);
    const code = await authenticatorCode(uri, fixture.environment);
    const answers = await Promise.allSettled(
        [0, 1].map(() => browser.issuer.verify({ kind: "authenticator", code })),
    );

    // sign in once
    const after = await fixture.database.select().from(session.table);
    const accepted = answers.filter(({ status }) => status === "fulfilled");
    expect([accepted.length, after.length - before.length]).toEqual([1, 1]);
});

test("limit the codes a person tries", async () => {
    // try wrong codes without the first step, which count for nobody
    await using fixture = await TestAccount.open();
    const { person, browser: owned } = await fixture.signInBrowser(EMAIL);
    const { uri } = await owned.enroll();
    const wrong: FactorAnswer = { kind: "authenticator", code: "000000" };
    const stranger = fixture.browser();
    const outside = await tries(stranger, wrong, 6);

    // try five in two sign-ins, then a right one
    const first = fixture.browser();
    await first.signIn(EMAIL, () => fixture.code());
    const second = fixture.browser();
    await second.signIn(EMAIL, () => fixture.code());
    const inside = [...(await tries(first, wrong, 3)), ...(await tries(second, wrong, 2))];
    const right = async (): Promise<FactorAnswer> => ({
        kind: "authenticator",
        code: await authenticatorCode(uri, fixture.environment),
    });
    const refused = await refusalOf(second.issuer.verify(await right()));

    // accept a right one once the limit lapsed
    await fixture.simulation.jump(fixture.clock.now() + SUDO);
    const third = fixture.browser();
    await third.signIn(EMAIL, () => fixture.code());
    await third.issuer.verify(await right());
    expect({
        outside,
        inside,
        refused,
        isSignedIn: (await third.issuer.person()) !== undefined,
    }).toEqual({
        outside: Array.from({ length: 6 }, () => [
            "CHALLENGE_UNAUTHENTICATED",
            "authentication required: missing second step",
        ]),
        inside: Array.from({ length: 5 }, () => [
            "CODE_UNAUTHENTICATED",
            "authentication required: the code is wrong or expired",
        ]),
        refused: [
            "FACTOR_EXHAUSTED",
            `person '${person.id}' exceeds the limit of 5 codes per 15 minutes`,
        ],
        isSignedIn: true,
    });
});

test("delete factors once confirmed", async () => {
    // add an app and a passkey
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser(EMAIL);
    const { uri, recoveryCodes: old } = await browser.enroll();
    const passkey = await PasskeyAuthenticator.generate(ORIGIN, fixture.environment);
    const issued = await addPasskey(browser, passkey);
    const stored = async (kind: "authenticator" | "passkey") =>
        single((await factorsOf(fixture, person.id)).filter((row) => row.kind === kind));
    const app = await stored("authenticator");
    const key = await stored("passkey");

    // refuse deleting on an old confirmation, then confirm and delete the passkey
    await fixture.simulation.jump(fixture.clock.now() + SUDO);
    const factors = browser.objects.factor;
    const remove = async (row: typeof app) => factors.delete(factor.target(row));
    const stale = await refusalOf(remove(key));
    await browser.issuer.verify({
        kind: "authenticator",
        code: await authenticatorCode(uri, fixture.environment),
    });
    await remove(key);
    const kept = await codesOf(fixture, person.id);

    // delete the recovery codes with the last factor
    await remove(app);
    expect({
        issued,
        old: old.length,
        stale,
        kept,
        factors: await factorsOf(fixture, person.id),
        codes: await codesOf(fixture, person.id),
    }).toEqual({
        issued: undefined,
        old: 10,
        stale: [
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: authentication assurance is too low",
        ],
        kept: 10,
        factors: [],
        codes: 0,
    });
});

test("renew recovery codes", async () => {
    // refuse codes without a factor, then replace the first ones
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser(EMAIL);
    const without = await refusalOf(browser.issuer.renewRecoveryCodes());
    const { recoveryCodes: old } = await browser.enroll();
    const renewed = await browser.issuer.renewRecoveryCodes();

    // accept the new ones alone
    const [spent = ""] = old;
    const [fresh = ""] = renewed;
    const refused = await refusalOf(browser.issuer.verify({ kind: "recovery", code: spent }));
    await browser.issuer.verify({ kind: "recovery", code: fresh });
    expect([without, renewed.length, refused, await codesOf(fixture, person.id)]).toEqual([
        ["FACTOR_NOT_FOUND", "the person's factor not found"],
        10,
        ["CODE_UNAUTHENTICATED", "authentication required: the recovery code is wrong or used"],
        9,
    ]);
});

test("sign in and confirm with a passkey", async () => {
    // add a passkey as the first factor
    await using fixture = await TestAccount.open();
    const { person, browser: owned } = await fixture.signInBrowser(EMAIL);
    const passkey = await PasskeyAuthenticator.generate(ORIGIN, fixture.environment);
    const codes = await addPasskey(owned, passkey);

    // sign in with it alone in another browser, and refuse the same answer twice
    const browser = fixture.browser();
    const answer = await answerOf(browser, passkey);
    const sent = new Map(browser.cookies);
    await browser.issuer.verify(answer);
    const kept = new Map([...sent, ...browser.cookies]);
    kept.forEach((value, name) => browser.cookies.set(name, value));
    const replay = await refusalOf(browser.issuer.verify(answer));

    // confirm the session with it later
    await fixture.simulation.jump(fixture.clock.now() + SUDO);
    const stale = await refusalOf(browser.issuer.enroll("authenticator"));
    await browser.issuer.verify(await answerOf(browser, passkey));
    const begun = await browser.issuer.enroll("authenticator");
    expect({
        codes: codes?.length,
        person: await browser.issuer.person(),
        method: await methodOf(fixture, browser),
        replay,
        stale: stale[0],
        begun: begun.kind,
    }).toEqual({
        codes: 10,
        person: { id: person.id, email: EMAIL },
        method: "webauthn",
        replay: ["CHALLENGE_UNAUTHENTICATED", "authentication required: the answer came too late"],
        stale: "ASSURANCE_UNAUTHENTICATED",
        begun: "authenticator",
    });
});

test("refuse a passkey of another origin, relying party or person", async () => {
    // sign two people in, and add the first one's passkey
    await using fixture = await TestAccount.open();
    const { browser: owned } = await fixture.signInBrowser(EMAIL);
    const { person: other, browser: others } = await fixture.signInBrowser(OTHER);
    const { environment } = fixture;
    const passkey = await PasskeyAuthenticator.generate(ORIGIN, environment);
    await addPasskey(owned, passkey);

    // refuse adding one from another origin, for another relying party, and the first one's again
    const foreign = await PasskeyAuthenticator.generate(
        "https://elsewhere.test",
        environment,
        new URL(ORIGIN).hostname,
    );
    const misplaced = await PasskeyAuthenticator.generate(ORIGIN, environment, "elsewhere.test");
    const added = [
        await refusalOf(addPasskey(others, foreign)),
        await refusalOf(addPasskey(others, misplaced)),
        await refusalOf(addPasskey(others, passkey)),
    ];

    // refuse it as somebody else, both signed in and by the person it says
    const signedIn = await refusalOf(others.issuer.verify(await answerOf(others, passkey)));
    const browser = fixture.browser();
    const claim = async (handle: string) => {
        const { assertion } = await answerOf(browser, passkey);
        const written = new TextEncoder().encode(handle);
        const userHandle = written.toBase64({ alphabet: "base64url", omitPadding: true });
        const response = { ...assertion.response, userHandle };

        return refusalOf(
            browser.issuer.verify({ kind: "passkey", assertion: { ...assertion, response } }),
        );
    };
    const unknown = await claim("nobody");
    const claimed = await claim(other.id);
    const wrong = [
        "PASSKEY_UNAUTHENTICATED",
        "authentication required: the passkey's answer is wrong",
    ];
    expect({ added, signedIn, unknown, claimed, person: await browser.issuer.person() }).toEqual({
        added: [wrong, wrong, ["FACTOR_EXISTS", "the passkey already exists"]],
        signedIn: wrong,
        unknown: wrong,
        claimed: wrong,
        person: undefined,
    });
});

test("confirm a session by a mailed code until its person has a factor", async () => {
    // confirm the person by a fresh code once their sign-in is old
    await using fixture = await TestAccount.open();
    const { browser } = await fixture.signInBrowser(EMAIL);
    const count = async () => (await fixture.database.select().from(session.table)).length;
    const before = await count();
    await fixture.simulation.jump(fixture.clock.now() + SUDO);
    const stale = await refusalOf(browser.issuer.renewRecoveryCodes());
    await browser.issuer.sendCode(EMAIL);
    const code = await fixture.code();
    const wrong = await refusalOf(
        browser.issuer.verify({ kind: "email", code: code === "000000" ? "111111" : "000000" }),
    );
    await browser.issuer.verify({ kind: "email", code });
    const again = await refusalOf(browser.issuer.verify({ kind: "email", code }));

    // refuse a code in another browser, and once the person has a factor
    const outside = await refusalOf(fixture.browser().issuer.verify({ kind: "email", code }));
    await browser.enroll();
    await fixture.simulation.jump(fixture.clock.now() + 60_000);
    await browser.issuer.sendCode(EMAIL);
    const enrolled = await refusalOf(
        browser.issuer.verify({ kind: "email", code: await fixture.code() }),
    );
    const refused = [
        "CHALLENGE_UNAUTHENTICATED",
        "authentication required: a mailed code confirms a signed-in person without a factor",
    ];
    const late = ["CODE_UNAUTHENTICATED", "authentication required: the code is wrong or expired"];
    expect({
        stale: stale[0],
        wrong,
        again,
        outside,
        enrolled,
        sessions: (await count()) - before,
    }).toEqual({
        stale: "ASSURANCE_UNAUTHENTICATED",
        wrong: late,
        again: late,
        outside: refused,
        enrolled: refused,
        sessions: 0,
    });
});

test("let a mailed code confirm a person until they have a factor", async () => {
    // sign the person in by code in two browsers, both of which may begin a factor
    await using fixture = await TestAccount.open();
    const { browser: first } = await fixture.signInBrowser(EMAIL);
    const second = fixture.browser();
    await second.signIn(EMAIL, () => fixture.code());
    const before = await second.issuer.enroll("passkey");

    // refuse the other browser's code once the first one has a passkey
    await addPasskey(first, await PasskeyAuthenticator.generate(ORIGIN, fixture.environment));
    const after = await refusalOf(second.issuer.enroll("passkey"));
    expect([before.kind, after[0]]).toEqual(["passkey", "ASSURANCE_UNAUTHENTICATED"]);
});

test("lower a device's mailed code once its person has a factor", async () => {
    // sign a device in by code, then add a factor in a browser and let the device renew
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn(EMAIL);
    const levelOf = async () => {
        const { token } = await person.token();

        return TestJwt.claims(token).caller.credential.assurance?.level;
    };
    const before = await levelOf();
    await fixture.simulation.jump(fixture.clock.now() + 1000);
    await fixture.elevate(person);
    await fixture.simulation.jump(fixture.clock.now() + 2 * 60_000);
    expect([before, await levelOf()]).toEqual([2, 1]);
});

test("refuse a mailed code once a person has a passkey", async () => {
    // begin an authenticator app in another browser, then add a passkey in the person's own
    await using fixture = await TestAccount.open();
    const { person, browser: owned } = await fixture.signInBrowser(EMAIL);
    const other = fixture.browser();
    await other.signIn(EMAIL, () => fixture.code());
    const begun = await other.issuer.enroll("authenticator");
    const uri = begun.kind === "authenticator" ? begun.uri : "";
    const passkey = await PasskeyAuthenticator.generate(ORIGIN, fixture.environment);
    await addPasskey(owned, passkey);

    // try every change of the person's factors in the other browser
    const code = await authenticatorCode(uri, fixture.environment);
    const [key] = await factorsOf(fixture, person.id);
    const remove = async () =>
        other.objects.factor.delete(factor.target(present(key, "the passkey")));
    const refusals = {
        create: await refusalOf(other.issuer.addFactor("Phone", { kind: "authenticator", code })),
        enroll: await refusalOf(other.issuer.enroll("authenticator")),
        renew: await refusalOf(other.issuer.renewRecoveryCodes()),
        delete: await refusalOf(remove()),
    };

    // refuse each one, and change nothing
    const refused = [
        "ASSURANCE_UNAUTHENTICATED",
        "authentication required: authentication assurance is too low",
    ];
    const factors = await factorsOf(fixture, person.id);
    expect({
        refusals,
        kinds: factors.map(({ kind }) => kind),
        codes: await codesOf(fixture, person.id),
    }).toEqual({
        refusals: { create: refused, enroll: refused, renew: refused, delete: refused },
        kinds: ["passkey"],
        codes: 10,
    });
});

test("add one of two concurrent first factors", async () => {
    // begin an app and a passkey in two browsers, then add both at once
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser(EMAIL);
    const other = fixture.browser();
    await other.signIn(EMAIL, () => fixture.code());
    const begun = await other.issuer.enroll("authenticator");
    const uri = begun.kind === "authenticator" ? begun.uri : "";
    const code = await authenticatorCode(uri, fixture.environment);
    const passkey = await PasskeyAuthenticator.generate(ORIGIN, fixture.environment);
    const added = await Promise.allSettled([
        addPasskey(browser, passkey),
        other.issuer.addFactor("Phone", { kind: "authenticator", code }),
    ]);

    // expect one factor with one set of recovery codes
    const factors = await factorsOf(fixture, person.id);
    expect([
        added.filter(({ status }) => status === "fulfilled").length,
        factors.length,
        await codesOf(fixture, person.id),
    ]).toEqual([1, 1, 10]);
});

test("mail a person each change to how they sign in", async () => {
    // add a passkey, renew the recovery codes, use one, then remove the passkey
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser(EMAIL);
    const passkey = await PasskeyAuthenticator.generate(ORIGIN, fixture.environment);
    await addPasskey(browser, passkey);
    const [code = ""] = await browser.issuer.renewRecoveryCodes();
    await browser.issuer.verify({ kind: "recovery", code });
    const [key] = await factorsOf(fixture, person.id);
    await browser.objects.factor.delete(factor.target(present(key, "the passkey")));
    await fixture.simulation.sleep(1000);

    // expect an email for each after the sign-in's code, and no event left
    const mails = (await fixture.mails()).filter(({ email }) => email === EMAIL);
    const link = `${ORIGIN}/security`;
    expect({
        mails: mails.slice(-4).map(({ lines }) => lines.filter((line) => line !== "")),
        events: await fixture.database.select().from(securityEvent.table),
    }).toEqual({
        mails: [
            ["passkey-added", "MacBook", link],
            ["recovery-codes-renewed", link],
            ["recovery-code-used", link],
            ["passkey-removed", "MacBook", link],
        ],
        events: [],
    });
});

test("store nothing for a request of a passkey", async () => {
    // ask for a passkey in a signed-out browser
    await using fixture = await TestAccount.open();
    await fixture.browser().issuer.requestPasskey();

    expect(await fixture.database.select().from(verification)).toEqual([]);
});

/** The session a browser's cookie stands for. */
const CurrentSession = schema.looseObject({ session: schema.looseObject({ id: schema.string() }) });

/** Read a refused call's reason and message. */
async function refusalOf(call: Promise<unknown>): Promise<readonly [string, string]> {
    const failure = await call.then(
        () => undefined,
        (error: unknown) => Failure.of(error),
    );

    return [failure?.reason ?? "accepted", failure?.message ?? ""];
}

/** Try an answer some times in a browser. */
async function tries(browser: TestBrowser, answer: FactorAnswer, count: number) {
    const refusals: JsonValue[] = [];
    for (let tried = 0; tried < count; tried += 1) {
        refusals.push([...(await refusalOf(browser.issuer.verify(answer)))]);
    }

    return refusals;
}

/** List a person's factors, without those of the fixture's people. */
async function factorsOf(fixture: TestAccount, userId: string) {
    const rows = await fixture.database.select().from(factor.table);

    return rows.filter(({ scope }) => scope === userId);
}

/** Count a person's unused recovery codes. */
async function codesOf(fixture: TestAccount, userId: string): Promise<number> {
    const rows = await fixture.database.select().from(recoveryCode.table);

    return rows.filter(({ scope }) => scope === userId).length;
}

/** Read how a browser's person was confirmed last. */
async function methodOf(fixture: TestAccount, browser: TestBrowser) {
    const read = CurrentSession.parse(await (await browser.fetch("/get-session")).json());
    const { session: signIn } = read;
    const live = await Session.read(signIn.id, fixture.database, fixture.clock.now());

    return live.session.authenticationMethod;
}

/** Add a passkey in a signed-in browser. */
async function addPasskey(browser: TestBrowser, passkey: PasskeyAuthenticator) {
    // ask the device for it
    const begun = await browser.issuer.enroll("passkey");
    if (begun.kind !== "passkey") {
        throw new TypeError(`the issuer began a ${begun.kind}`);
    }
    const registration = await passkey.register(begun.creation);

    return browser.issuer.addFactor("MacBook", { kind: "passkey", registration });
}

/** Answer a browser's request for a passkey. */
async function answerOf(browser: TestBrowser, passkey: PasskeyAuthenticator) {
    const assertion = await passkey.authenticate(await browser.issuer.requestPasskey());

    return { kind: "passkey", assertion } as const;
}
