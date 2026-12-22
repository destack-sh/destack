import { principal } from "@destack/access";
import { expect, test } from "@destack/test";
import { Scope } from "@destack/sync";
import { definePackage } from "../declare/package.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** A package with this package's own objects. */
const memberPackage = definePackage({
    ...testIdentity,
    objects: Object.values(objectPackage.objects),
});

test("replace a member's status, which people outside the space do not see", async () => {
    // serve a space that alice owns
    await using objects = await TestObjectStore.open({
        packages: [memberPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(memberPackage);
    const bob = objects.as(users.bob).client(memberPackage);

    // set her status twice, then read it as her and as a person outside the space
    await alice.availability.set({ scope, kind: "away", text: "🍜 Lunch" });
    await alice.availability.set({ scope, kind: "busy" });
    const own = await alice.availability.findMany({ scope });
    const others = (await bob.availability.findMany({ scope })).length;

    expect({ own: own.map(({ kind, text, until }) => [kind, text, until]), others }).toEqual({
        own: [["busy", "", null]],
        others: 0,
    });
});
