import { PermissionReference } from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import { expect, test } from "@destack/test";
import { favorite } from "./favorite.ts";

test("reserve a person's favorites from the roles of their space", () => {
    // read which of the favorite's permissions no role grants by name, a space owner's included
    const authorizer = new Authorizer([favorite.policy], []);
    const reserved = ["read", "write", "list"].map((name) =>
        authorizer.schema.reserved.has(
            PermissionReference.key({ packageId: favorite.package.id, type: favorite.name, name }),
        ),
    );

    // reserve every way to read or write one
    expect(reserved).toEqual([true, true, true]);
});
