import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { testSimulation } from "@destack/object/test";
import { Jwt, MemoryKeychain } from "@destack/identity";
import { TestJwt } from "../test/jwt.ts";
import { Identifier, present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { SessionStore } from "./session.ts";

/** The time the sessions refresh their tokens at, in UTC epoch milliseconds: 2026-01-01. */
const NOW = 1_767_225_600_000;

test("share racing sign-ins", async () => {
    // run in a world of its own
    await using simulation = testSimulation();
    const world = simulation.environment("test");

    // store two sessions of one person at once and a third after both settled
    const keychain = new MemoryKeychain();
    const sessions = new SessionStore(keychain);
    const person = {
        issuer: "https://accounts.destack.test",
        subject: principal.user.reference(Scope.universe.id, Identifier.create("user", world)),
    };
    const raced = await Promise.all([
        sessions.replace(person, "session-a"),
        sessions.replace(person, "session-b"),
    ]);
    const later = await sessions.replace(person, "session-c");

    // adopt the first stored session in the racing sign-in and let the later one replace it
    expect([raced, later, await sessions.load(person)]).toEqual([
        ["session-a", "session-a"],
        "session-c",
        "session-c",
    ]);
});

test("keep a racing sign-in's session", async () => {
    // run in a world of its own
    await using simulation = testSimulation();
    const world = simulation.environment("test");

    // read the session as sign-out does and store a new one as a racing sign-in does
    const sessions = new SessionStore(new MemoryKeychain());
    const person = {
        issuer: "https://accounts.destack.test",
        subject: principal.user.reference(Scope.universe.id, Identifier.create("user", world)),
    };
    await sessions.replace(person, "session-a");
    const signedOut = present(await sessions.load(person), "the session sign-out read");
    await sessions.replace(person, "session-b");

    // store the new session past the sign-out and forget it once signed out itself
    const raced = await sessions.remove(person, signedOut);
    const saved = await sessions.load(person);
    const removed = await sessions.remove(person, "session-b");
    expect([signedOut, raced, saved, removed, await sessions.load(person)]).toEqual([
        "session-a",
        false,
        "session-b",
        true,
        undefined,
    ]);
});

test("rotate a session, refusing a stale rotation", async () => {
    // run in a world of its own
    await using simulation = testSimulation();
    const world = simulation.environment("test");

    // sign in, then rotate the session twice: once from its token, once from a stale one
    const sessions = new SessionStore(new MemoryKeychain());
    const person = {
        issuer: "https://accounts.destack.test",
        subject: principal.user.reference(Scope.universe.id, Identifier.create("user", world)),
    };
    await sessions.replace(person, "session-a");
    const tokens = sessions.accessTokens(person);
    await sessions.rotate(person, "session-a", "session-b");
    await sessions.rotate(person, "session-a", "session-c");

    // expect the same access tokens and the first rotation, the stale one refused
    expect({
        isKept: sessions.accessTokens(person) === tokens,
        stored: await sessions.load(person),
    }).toEqual({ isKept: true, stored: "session-b" });
});

test("refresh tokens once for all", async () => {
    // run in a world of its own
    await using simulation = testSimulation();
    const world = simulation.environment("test");

    // ask for the account token twice at once, as two requests of one person do, then once more
    const sessions = new SessionStore(new MemoryKeychain());
    const person = {
        issuer: "https://accounts.destack.test",
        subject: principal.user.reference(Scope.universe.id, Identifier.create("user", world)),
    };
    await sessions.replace(person, "session-a");
    let refreshed = 0;
    const refresh = async () => {
        refreshed += 1;

        return TestJwt.encode({ jti: `access-${refreshed}`, exp: NOW / 1000 + 60 });
    };
    const read = async () =>
        Jwt.claims(await sessions.accessTokens(person).token("account", NOW, refresh)).jti;
    const tokens = await Promise.all([read(), read()]);
    const cached = await read();

    // forget the session as signing out does, and refresh again for the next caller
    await sessions.forget(person);
    const renewed = await read();

    expect({ tokens, cached, renewed, refreshed }).toEqual({
        tokens: ["access-1", "access-1"],
        cached: "access-1",
        renewed: "access-2",
        refreshed: 2,
    });
});

test("restart replaced tokens", async () => {
    // run in a world of its own
    await using simulation = testSimulation();
    const world = simulation.environment("test");

    // read a person's token cache, then sign them in again and read it once more
    const sessions = new SessionStore(new MemoryKeychain());
    const person = {
        issuer: "https://accounts.destack.test",
        subject: principal.user.reference(Scope.universe.id, Identifier.create("user", world)),
    };
    await sessions.replace(person, "session-a");
    const first = sessions.accessTokens(person);
    const again = sessions.accessTokens(person);
    await sessions.replace(person, "session-b");
    const replaced = sessions.accessTokens(person);

    // expect one cache per session: shared within it, new for the replacing one
    expect({ isShared: again === first, isRenewed: replaced !== first }).toEqual({
        isShared: true,
        isRenewed: true,
    });
});
