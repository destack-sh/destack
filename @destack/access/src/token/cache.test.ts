import { Base64Url, Jwt } from "@destack/identity";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import type { AuthenticationAssurance } from "../context/index.ts";
import { TokenCache } from "./cache.ts";

/** Build an unsigned access token with an identifier, expiry in seconds, and optional assurance. */
function accessToken(jti: string, exp: number, assurance?: AuthenticationAssurance): string {
    const claims =
        assurance === undefined
            ? { jti, exp }
            : { jti, exp, caller: { credential: { assurance } } };

    return `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode(JSON.stringify(claims))}.`;
}

/** Read the identifier of an access token. */
function identifier(token: string): string {
    return present(Jwt.claims(token).jti, "the token's identifier");
}

test("reuse tokens until 80%", async () => {
    // exchange minute-long tokens under two keys, counting the exchanges
    const cache = new TokenCache();
    let issued = 0;
    const token = async (key: string, now: number) => {
        const exchanged = await cache.token(key, now, async () =>
            accessToken(`token-${++issued}`, now / 1000 + 60),
        );

        return identifier(exchanged);
    };

    // reuse within the window, and exchange anew past it or for another key
    const reused = [
        await token("first", 0),
        await token("first", 1000),
        await token("second", 1000),
        await token("first", 47_999),
        await token("first", 48_000),
    ];

    // forget a failed exchange, so the next call exchanges again
    const failed = cache.token("third", 0, async () => {
        throw new Error("the exchange failed");
    });
    await expect(failed).rejects.toEqual(new Error("the exchange failed"));
    expect([...reused, await token("third", 1)]).toEqual([
        "token-1",
        "token-1",
        "token-2",
        "token-1",
        "token-3",
        "token-4",
    ]);
});

test("exchange after step-up", async () => {
    // exchange a level-1 token for a plain call, counting the exchanges
    const cache = new TokenCache();
    let issued = 0;
    const plainExchange = async () =>
        accessToken(`token-${++issued}`, 10_000, { level: 1, authenticatedAt: 0 });
    const plain = identifier(await cache.token("space", 0, plainExchange));

    // do not poison the cache when an exchange answers with lower assurance than asked
    const stepUp = { assurance: 2, maxAge: 900_000 };
    const unraised = identifier(await cache.token("space", 500, plainExchange, stepUp));

    // exchange again once the caller actually stepped up, then reuse until authenticatedAt + maxAge
    const elevatedExchange = async () =>
        accessToken(`token-${++issued}`, 10_000, { level: 2, authenticatedAt: 800 });
    const elevated = identifier(await cache.token("space", 1000, elevatedExchange, stepUp));
    const reused = [
        identifier(await cache.token("space", 2000, elevatedExchange, stepUp)),
        identifier(await cache.token("space", 3000, elevatedExchange)),
    ];

    // exchange anew once authenticatedAt is older than maxAge allows
    const aged = identifier(await cache.token("space", 800 + 900_001, elevatedExchange, stepUp));
    expect([plain, unraised, elevated, ...reused, aged]).toEqual([
        "token-1",
        "token-2",
        "token-3",
        "token-3",
        "token-3",
        "token-4",
    ]);
});

test("share a pending exchange with a step-up it answers", async () => {
    // start a plain exchange of a level-2 token, then ask a step-up before it lands
    const cache = new TokenCache();
    let issued = 0;
    const exchange = async () =>
        accessToken(`token-${++issued}`, 10_000, { level: 2, authenticatedAt: 0 });
    const stepUp = { assurance: 2, maxAge: 900_000 };
    const tokens = await Promise.all([
        cache.token("space", 0, exchange),
        cache.token("space", 1, exchange, stepUp),
    ]);

    // expect one exchange, since its token answers the step-up
    expect(tokens.map(identifier)).toEqual(["token-1", "token-1"]);
});
