import { expect, onTestFinished, refusal, test } from "@destack/test";
import { subscription } from "../src/object/index.ts";
import { Finance } from "./fixture/finance.ts";

/** The start of the subscription's first billing period. */
const START = Date.UTC(2026, 9, 1);

/** The end of the first billing period. */
const END = Date.UTC(2026, 10, 1);

test("authorize subscription calls by the caller's role on the account", async () => {
    const finance = await Finance.open();
    onTestFinished(() => finance.close());
    await finance.customer();
    const created = await finance.subscribe(await finance.offer(), { start: START, end: END });

    // let the account's viewer read it, and hide it from strangers
    const read = (person: "bob" | "eve") =>
        refusal(finance.call(person, subscription.call("get", { id: created.id })));
    expect([created.status, await read("bob"), await read("eve")]).toEqual([
        "incomplete",
        "done",
        ["NOT_FOUND", "NOT_FOUND", `subscription '${created.id}' not found`],
    ]);

    // let the owner cancel at the period's end, and refuse the viewer
    const bob = finance.fixture.subject("bob");
    const cancelling = await finance.call(
        "alice",
        subscription.call("update", {
            id: created.id,
            cancelAtPeriodEnd: true,
        }),
    );
    expect([
        cancelling.cancelAtPeriodEnd,
        await refusal(
            finance.call(
                "bob",
                subscription.call("update", {
                    id: created.id,
                    cancelAtPeriodEnd: false,
                }),
            ),
        ),
    ]).toEqual([
        true,
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'subscription.bill' is forbidden: user '${bob.scope}/${bob.id}' cannot bill subscription '${created.scope}/${created.id}'`,
        ],
    ]);

    // refuse the provider's transitions to the owner
    const alice = finance.fixture.subject("alice");
    expect(
        await refusal(finance.call("alice", subscription.call("activate", { id: created.id }))),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'subscription.provide' is forbidden: user '${alice.scope}/${alice.id}' cannot provide subscription '${created.scope}/${created.id}'`,
    ]);
});

test("refuse subscribing without a customer", async () => {
    const finance = await Finance.open();
    onTestFinished(() => finance.close());
    const offer = await finance.offer();

    // refuse a subscription of an account without its billing details
    expect(await refusal(finance.subscribe(offer, { start: START, end: END }))).toEqual([
        "PRECONDITION_FAILED",
        "CUSTOMER_BLOCKED",
        "cannot bill: this account has no customer",
    ]);
});
