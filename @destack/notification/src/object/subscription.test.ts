import { space, user } from "@destack/account/object";
import type { Insert } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { defineObject, nested } from "@destack/object";
import objectPackage from "@destack/object/package";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { subscription } from "./subscription.ts";

/** The release before a subscription had the time its owner hears from. */
const EARLIER = PackageVersion.parse({ ...subscription.package, version: "2026.11.0" });

/** The fields both releases have. */
const { since: _since, ...FIELDS } = subscription.declared.fields;

/** A subscription of the earlier release. */
const earlierSubscription = defineObject(
    {
        name: "subscription",
        plural: "subscriptions",
        title: subscription.declared.title,
        scope: space,
        fields: FIELDS,
        access: { permissions: ["read", "write", "create"] },
        traits: [nested({ in: "any", add: "subscribe" })],
    },
    () => ({}),
    { package: EARLIER },
);

/** The space the subscriptions live in. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The moment the world starts at: 2026-10-01T00:00:00Z. */
const START = Date.UTC(2026, 9, 1);

/** The person who subscribed. */
const PERSON = user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000002"),
);

/** The tables whose rows go with a subscription. */
const NEIGHBORS = Object.values(objectPackage.objects).map((each) => each.table);

/** The columns both releases store of a subscription, changed a second after it was created. */
const STORED = {
    id: schema
        .identifier("subscription")
        .parse("subscription-01996ab0-0000-7000-8000-000000000003"),
    scope: SPACE,
    createdAt: START,
    updatedAt: START + 1000,
    parentPackageId: subscription.package.id,
    parentType: "draft",
    parentId: "draft-1",
    ownerPackageId: PERSON.packageId,
    ownerType: PERSON.type,
    ownerScope: PERSON.scope,
    ownerId: PERSON.id,
    reason: "subscribed",
    level: "all",
    notifications: [],
    mutedUntil: null,
} satisfies Omit<Insert<typeof subscription.table>, "since">;

test("hear from its creation in a stored subscription", async () => {
    // store a subscription of the earlier release
    await using simulation = testSimulation({ seed: 1, start: START });
    const store = await TestDatabase.create([earlierSubscription.table, ...NEIGHBORS], {
        environment: simulation.environment("space"),
        scope: SPACE,
    });
    const { database } = store;
    await database.migrate([earlierSubscription.table, ...NEIGHBORS], { scope: SPACE });
    await database.transaction(async (transaction) => {
        await transaction.insert(earlierSubscription.table).values(STORED);
    });

    // migrate to this release, which fills the time from the row
    await database.migrate([subscription.table, ...NEIGHBORS], { scope: SPACE });
    expect(await database.select().from(subscription.table)).toEqual([
        expect.objectContaining({ ...STORED, since: START }),
    ]);
    await store.close();
});
