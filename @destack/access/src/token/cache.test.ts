import { Failure } from "@destack/error";
import { Base64Url, Jwt } from "@destack/identity";
import { nth, present } from "@destack/schema";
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

/** Let the renewals in flight settle. */
async function settle(): Promise<void> {
    await new Promise((resolve) => {
        setImmediate(resolve);
    });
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

test("renew a token in use after half its life", async () => {
    // cache a minute-long token, then answer each later exchange by hand
    const cache = new TokenCache();
    const exchanges: PromiseWithResolvers<string>[] = [];
    const token = async (now: number) => {
        const exchanged = await cache.token("space", now, () => {
            const exchange = Promise.withResolvers<string>();
            exchanges.push(exchange);

            return exchange.promise;
        });

        return identifier(exchanged);
    };
    const answer = (index: number) => nth(exchanges, index);
    const first = token(0);
    answer(0).resolve(accessToken("token-1", 60));
    await first;

    // answer the cached token at once, and renew it once from half its life
    const early = [await token(29_999), exchanges.length];
    const used = [await token(30_000), await token(30_001), exchanges.length];

    // answer the renewed token
    answer(1).resolve(accessToken("token-2", 90));
    await settle();
    const renewed = [await token(30_002), exchanges.length];
    expect({ early, used, renewed }).toEqual({
        early: ["token-1", 1],
        used: ["token-1", "token-1", 2],
        renewed: ["token-2", 2],
    });
});

test("forget a token whose renewal is refused", async () => {
    // cache a minute-long token
    const cache = new TokenCache();
    const unavailable = Failure.error(Failure.http("SERVICE_UNAVAILABLE", "the issuer is away"));
    const ended = Failure.error(Failure.http("UNAUTHORIZED", "the session ended"));
    const token = async (now: number, exchange: () => Promise<string>) =>
        identifier(await cache.token("space", now, exchange));
    const cached = await token(0, async () => accessToken("token-1", 60));

    // keep it while the issuer is away
    const away = [await token(30_000, () => Promise.reject(unavailable))];
    await settle();
    away.push(await token(31_000, () => Promise.reject(unavailable)));
    await settle();

    // forget it once the issuer refuses, and refuse the next use
    const last = await token(32_000, () => Promise.reject(ended));
    await settle();
    const refused = token(32_001, () => Promise.reject(ended));
    await expect(refused).rejects.toBe(ended);
    expect({ cached, away, last }).toEqual({
        cached: "token-1",
        away: ["token-1", "token-1"],
        last: "token-1",
    });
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
    // ask a step-up while a plain exchange runs
    const cache = new TokenCache();
    let issued = 0;
    const exchange = async () =>
        accessToken(`token-${++issued}`, 10_000, { level: 2, authenticatedAt: 0 });
    const stepUp = { assurance: 2, maxAge: 900_000 };
    const tokens = await Promise.all([
        cache.token("space", 0, exchange),
        cache.token("space", 1, exchange, stepUp),
    ]);

    // expect one exchange for both
    expect(tokens.map(identifier)).toEqual(["token-1", "token-1"]);
});
