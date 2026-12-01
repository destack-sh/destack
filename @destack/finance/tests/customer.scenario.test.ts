import { expect, onTestFinished, refusal, test } from "@destack/test";
import { customer } from "../src/object/index.ts";
import { Finance } from "./fixture/finance.ts";

test("store one customer per account, refusing a second, a provider field and a viewer", async () => {
    const finance = await Finance.open();
    onTestFinished(() => finance.close());

    // store the buyer's billing details with an empty tax list by default
    const buyer = await finance.call(
        "alice",
        customer.call("create", {
            account: finance.accounts.buyer,
            email: "billing@example.test",
            name: "Example",
            address: { line1: "Main Street 1", city: "Vienna", country: "AT" },
        }),
    );
    expect([buyer.address, buyer.taxIds]).toEqual([
        { line1: "Main Street 1", city: "Vienna", country: "AT" },
        [],
    ]);

    // refuse a second customer of the account, a field outside the billing details, and billing by a viewer
    const bob = finance.fixture.subject("bob");
    expect([
        await refusal(
            finance.call(
                "alice",
                customer.call("create", {
                    account: finance.accounts.buyer,
                    email: "other@example.test",
                    name: "Example",
                }),
            ),
        ),
        await refusal(
            finance.send("alice", customer, "update", { id: buyer.id, providerId: "cus_1" }),
        ),
        await refusal(finance.call("bob", customer.call("update", { id: buyer.id, name: "Bob" }))),
    ]).toEqual([
        ["CONFLICT", "OBJECT_EXISTS", "'customer' with the same 'account' already exists"],
        ["BAD_REQUEST", "INPUT_INVALID", 'invalid input: unrecognized key: "providerId"'],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'customer.bill' is forbidden: user '${bob.scope}/${bob.id}' cannot bill customer '${buyer.scope}/${buyer.id}'`,
        ],
    ]);
});
