import { PermissionReference } from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import { expect, test } from "@destack/test";
import { receipt } from "./receipt.ts";

test("reserve a person's receipts from the roles of their space", () => {
    // read which of the receipt's permissions no role grants by name, a space owner's included
    const authorizer = new Authorizer([receipt.policy], []);
    const reserved = ["read", "write", "list"].map((name) =>
        authorizer.schema.reserved.has(
            PermissionReference.key({ packageId: receipt.package.id, type: receipt.name, name }),
        ),
    );

    // reserve every way to read or write one
    expect(reserved).toEqual([true, true, true]);
});

test("leave a receipt of opening an object out of undo", () => {
    // undo a manual mark
    const { create, open } = receipt.methods;
    expect([create.inverse === undefined, open.inverse]).toEqual([false, undefined]);
});
