import { expect, test } from "@destack/test";
import { OriginCookie } from "./cookie.ts";

/** A loopback origin, whose cookies go without the `__Host-` prefix. */
const LOOPBACK = new URL("http://tasks--home--ada.space.localhost:4100/main");

/** Send back the cookies some `Set-Cookie` headers keep, as a browser does. */
function sent(headers: readonly (readonly [string, string])[]): Request {
    // keep each name's value from headers whose lifetime is not zero
    const kept = headers
        .map(([, line]) => line)
        .filter((line) => !line.includes("Max-Age=0"))
        .map((line) => line.slice(0, line.indexOf(";")));

    return new Request(LOOPBACK.href, { headers: { cookie: kept.join("; ") } });
}

test("split long values into chunks a browser keeps", () => {
    // write a session longer than two cookies hold
    const cookie = new OriginCookie("destack-session", LOOPBACK);
    const value = "a".repeat(9000);
    const headers = cookie.write(value, 60);

    // expect three chunks under the browser's limit, then a clear of the next, and the value back
    expect({
        names: headers.map(([, line]) => line.slice(0, line.indexOf("="))),
        isBounded: headers.every(([, line]) => line.length <= 4096),
        cleared: headers.at(-1)?.[1],
        read: cookie.read(sent(headers)) === value,
    }).toEqual({
        names: ["destack-session", "destack-session.1", "destack-session.2", "destack-session.3"],
        isBounded: true,
        cleared: "destack-session.3=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
        read: true,
    });
});

test("read only the chunks of the latest value", () => {
    // send a short value's chunk beside a stale second chunk of a longer one
    const cookie = new OriginCookie("destack-session", LOOPBACK);
    const request = new Request(LOOPBACK.href, {
        headers: { cookie: "destack-session=short; other=1; destack-session.2=stale" },
    });

    // expect the chunks up to the first missing index, and none without the first
    const missing = new Request(LOOPBACK.href, { headers: { cookie: "destack-session.1=stale" } });
    expect([cookie.read(request), cookie.read(missing)]).toEqual(["short", undefined]);
});
