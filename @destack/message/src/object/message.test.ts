import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Destination } from "./message.ts";

/** A signed-in desktop client. */
const LAPTOP = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000a2");

/** The person's phone. */
const PHONE = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000a3");

/** The person the clients and the email belong to. */
const DANA = schema.identifier("user").parse("user-019f5530-8000-7000-8000-0000000000a4");

test("key destinations by channel, person and client", () => {
    // key one destination per channel, an email by its person and a browser by its client
    const browser = { channel: "push" as const, client: PHONE, user: DANA };
    const destinations: readonly Destination[] = [
        { channel: "desktop", client: LAPTOP },
        { channel: "email", user: DANA },
        browser,
        { channel: "webhook" },
    ];

    // expect one key per destination, the browser the same as itself alone, and no email to an address
    expect([
        destinations.map((to) => Destination.key(to)),
        Destination.same(browser, { ...browser }),
        Destination.same(browser, { channel: "desktop", client: PHONE }),
        Destination.safeParse({ channel: "email", address: "dana@example.com" }).success,
    ]).toEqual([
        [`desktop:${LAPTOP}`, `email:${DANA}`, `push:${PHONE}`, "webhook"],
        true,
        false,
        false,
    ]);
});
