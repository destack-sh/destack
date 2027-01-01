import { expect, test } from "@destack/test";
import type { TestPerson } from "../test/index.ts";
import { authenticatorCode } from "../test/authenticator.ts";
import { TestAccount } from "../test/index.ts";
import accountPackage from "../package.ts";

/** List the open sessions of a person beside those of the fixture, by identifier. */
async function sessionsOf(person: TestPerson, before: readonly string[] = []): Promise<string[]> {
    const rows = await person.client(accountPackage).session.findMany({
        scope: person.id,
        where: { revokedAt: { isNull: true } },
    });

    return rows.map(({ id }) => id).filter((id) => !before.includes(id));
}

test("end the session of another person", async () => {
    // sign two people in, each with a session of their own browser
    await using fixture = await TestAccount.open();
    const ada = await fixture.signIn("ada@example.com");
    const grace = await fixture.signIn("grace@example.com");
    const [adas, graces] = [await sessionsOf(ada), await sessionsOf(grace)];

    // sign one in, then the other in the same browser
    const browser = fixture.browser();
    await browser.signIn("ada@example.com", () => fixture.code());
    const first = await sessionsOf(ada, adas);
    await browser.signIn("grace@example.com", () => fixture.code());

    expect({
        first: first.length,
        ada: await sessionsOf(ada, adas),
        grace: (await sessionsOf(grace, graces)).length,
    }).toEqual({ first: 1, ada: [], grace: 1 });
});

test("continue the session of the same person", async () => {
    // sign a person in twice in one browser
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("ada@example.com");
    const others = await sessionsOf(person);
    const browser = fixture.browser();
    await browser.signIn("ada@example.com", () => fixture.code());
    const first = await sessionsOf(person, others);
    const earlier = new Map(browser.cookies);
    await fixture.simulation.jump(fixture.clock.now() + 60_000);
    await browser.signIn("ada@example.com", () => fixture.code());

    // present the cookies of before and after
    const replaced = fixture.browser();
    for (const [name, value] of earlier) {
        replaced.cookies.set(name, value);
    }
    const isSignedIn = async (each: typeof browser) =>
        (await each.fetch("/get-session").then((response) => response.json())) !== null;
    expect({
        sessions: await sessionsOf(person, others),
        replaced: await isSignedIn(replaced),
        current: await isSignedIn(browser),
    }).toEqual({ sessions: first, replaced: false, current: true });
});

test("end the earlier session at a second step", async () => {
    // sign a person with an authenticator app in twice in one browser
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("ada@example.com");
    const others = await sessionsOf(person);
    const browser = fixture.browser();
    await browser.signIn("ada@example.com", () => fixture.code());
    const { uri } = await browser.enroll();
    const first = await sessionsOf(person, others);
    const isChallenged = await browser.signIn("ada@example.com", () => fixture.code());
    const challenged = await sessionsOf(person, others);
    await browser.issuer.verify({
        kind: "authenticator",
        code: await authenticatorCode(uri, fixture.environment),
    });

    // expect the new session alone
    const last = await sessionsOf(person, others);
    expect({
        isChallenged,
        first: first.length,
        challenged,
        last: last.length,
        isSame: last.some((id) => first.includes(id)),
    }).toEqual({ isChallenged: true, first: 1, challenged: [], last: 1, isSame: false });
});
