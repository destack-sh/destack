import { Expression, type Insert } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { space, user } from "@destack/account/object";
import { defineObject, expiring, field, nested } from "@destack/object";
import objectPackage from "@destack/object/package";
import { PackageId, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { notice } from "./notice.ts";

/** The release before a notice referred to its host. */
const EARLIER = PackageVersion.parse({ ...notice.package, version: "2026.11.0" });

/** The fields both releases have. */
const { host: _host, ...FIELDS } = notice.definition.fields;

/** A notice of the earlier release, which stored the app alone. */
const earlierNotice = defineObject(
    {
        name: "notice",
        plural: "notices",
        title: notice.definition.title,
        scope: space,
        fields: { ...FIELDS, appId: field.string(PackageId) },
        convert: {
            2: { appId: Expression.column("parent_package_id") },
            3: { icon: Expression.json({ icon: "bell" }) },
        },
        access: { permissions: ["read", "write", "create"] },
        traits: [
            nested({ in: "any", add: "notify" }),
            expiring([{ after: { days: 180 }, from: "occurredAt" }]),
        ],
    },
    () => ({}),
    { package: EARLIER },
);

/** The space the notices live in. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The moment the world starts at: 2026-10-01T00:00:00Z. */
const START = Date.UTC(2026, 9, 1);

/** A person of the space, who caused the notices and hears of them. */
const PERSON = user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000002"),
);

/** The columns of a notice's host. */
type HostColumn = "hostPackageId" | "hostType" | "hostId";

/** The tables whose rows go with a notice. */
const NEIGHBORS = Object.values(objectPackage.objects).map((each) => each.table);

/** The columns both releases store of a notice about a draft that is gone. */
const STORED = {
    scope: SPACE,
    createdAt: START,
    updatedAt: START,
    parentPackageId: notice.package.id,
    parentType: "draft",
    parentId: "draft-1",
    recipientPackageId: PERSON.packageId,
    recipientType: PERSON.type,
    recipientScope: PERSON.scope,
    recipientId: PERSON.id,
    actorPackageId: PERSON.packageId,
    actorType: PERSON.type,
    actorScope: PERSON.scope,
    actorId: PERSON.id,
    packageId: notice.package.id,
    name: "change",
    thread: "draft-1",
    reason: "subscribed",
    change: { title: "Plan", text: "" },
    firstOccurredAt: START,
    occurredAt: START,
    title: "Ada renamed Plan",
    body: "",
    icon: { icon: "pencil" },
    summary: "1 change",
    actions: [],
    interruption: "passive",
} satisfies Omit<Insert<typeof notice.table>, HostColumn | "id">;

test("take the object as the host of a stored notice", async () => {
    // store a notice of the earlier release
    await using simulation = testSimulation({ seed: 1, start: START });
    const store = await TestDatabase.create([earlierNotice.table, ...NEIGHBORS], {
        environment: simulation.environment("space"),
        scope: SPACE,
    });
    const { database } = store;
    await database.migrate([earlierNotice.table, ...NEIGHBORS], { scope: SPACE });
    const id = schema.identifier("notice");
    const earlier = id.parse("notice-01996ab0-0000-7000-8000-000000000003");
    await database.transaction(async (transaction) => {
        const stored = { ...STORED, id: earlier, appId: notice.package.id };
        await transaction.insert(earlierNotice.table).values(stored);
    });

    // migrate to this release, then store another notice, about a page
    await database.migrate([notice.table, ...NEIGHBORS], { scope: SPACE });
    const later = id.parse("notice-01996ab0-0000-7000-8000-000000000004");
    await database.transaction(async (transaction) => {
        const host = { hostPackageId: notice.package.id, hostType: "page", hostId: "page-1" };
        await transaction.insert(notice.table).values({ ...STORED, ...host, id: later });
    });

    // expect the stored notice as it was, with the object it is on as its host
    const rows = await database.select().from(notice.table).orderBy(notice.table.id);
    expect(rows).toEqual([
        expect.objectContaining({
            ...STORED,
            id: earlier,
            hostPackageId: STORED.parentPackageId,
            hostType: STORED.parentType,
            hostId: STORED.parentId,
        }),
        expect.objectContaining({ ...STORED, id: later, hostType: "page", hostId: "page-1" }),
    ]);
    await store.close();
});
