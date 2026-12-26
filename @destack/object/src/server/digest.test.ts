import { accessRelationship, principal, relation, Role, union } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { eq, type LogPosition } from "@destack/db";
import { TaskGroup } from "@destack/environment";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Identifier, schema } from "@destack/schema";
import { replicaPosition, Scope } from "@destack/sync";
import { Recording } from "@destack/test/scenario";
import { expect, onTestFinished, test } from "@destack/test";
import { TestDatabase } from "@destack/db/test";
import { Subscription } from "../client/query.ts";
import { DeviceReplica } from "../device/replica.ts";
import { defineObject, definePackage, field, searchable } from "../index.ts";
import objectPackage from "../package.ts";
import { testBuiltin, testIdentity, TestObjectStore } from "../test/index.ts";
import { defineServer } from "./implementation.ts";

/** The package of the memos. */
const MEMOS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000b8",
    name: "@example/memos",
    version: "2026.9.0",
});

/** The space the memos are in. */
const SPACE = principal.space.reference(
    Scope.universe.id,
    schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000330"),
);

/** The owner of the space, an editor of it, then a person outside it. */
const users = {
    alice: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000101"),
    bob: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000102"),
    carol: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000103"),
};

/** How long a device takes to connect again after a stream ends: past its longest wait. */
const RECONNECT_MILLISECONDS = 20_000;

/** How long a share lasts that ends while a device is away. */
const SHARED_MILLISECONDS = 60_000;

/** The fields and traits of a memo in every release. */
const written = {
    name: "memo",
    plural: "memos",
    title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
    scope: [principal.space],
    fields: { writer: field.subject().caller(), title: field.string() },
    traits: [searchable({ text: ["title"] })],
} as const;

/** A circle of people that memos are shared with. */
const circle = defineObject(
    {
        name: "circle",
        plural: "circles",
        title: t`${plural(argument("count"), { one: "circle", other: "circles" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        access: {
            relations: { member: { subjects: [principal.user] } },
            permissions: { read: relation("member"), write: relation("member") },
        },
    },
    (method) => ({ create: method.create() }),
    { package: MEMOS },
);

/** A memo that every editor of the space reads, and everyone it is shared with. */
const memo = defineObject(
    {
        ...written,
        access: {
            relations: {
                writer: { subjects: [principal.user] },
                viewer: { subjects: [principal.user, circle.members("member")] },
            },
            permissions: {
                read: union(relation("writer"), relation("viewer")),
                write: relation("writer"),
            },
        },
    },
    (method) => ({ create: method.create(), list: method.list() }),
    { package: MEMOS },
);

/** A memo of a later release that its writer alone reads. */
const closedMemo = defineObject(
    {
        ...written,
        access: {
            relations: { writer: { subjects: [principal.user] } },
            permissions: { read: relation("writer"), write: relation("writer") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create(), list: method.list() }),
    { package: MEMOS },
);

/** The package of the memos. */
const memos = definePackage({ ...testIdentity, objects: [memo, circle] }, { package: MEMOS });

/** The package of the memos in the later release. */
const closedMemos = definePackage(
    { ...testIdentity, objects: [closedMemo, circle] },
    { package: MEMOS },
);

/** Serve the memos of a space with two writers, and open devices of the second or of others. */
async function serveMemos() {
    // let alice own the space and bob edit it, with a memo of each
    const own = await testBuiltin(defineServer(objectPackage, {}));
    const objects = await TestObjectStore.open({
        packages: [own, await testBuiltin(defineServer(memos, {}))],
        scope: SPACE,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { scope, environment, simulation } = objects;
    const bob = principal.user.reference(Scope.universe.id, users.bob);
    const access = new TestAccess(objects.database, environment);
    await access.relate({
        id: Identifier.create("relationship", environment),
        object: SPACE,
        role: Role.EDITOR.id,
        subject: bob,
        createdAt: 0,
        expiresAt: null,
    });
    const salaries = await objects
        .as(users.alice)
        .client(memos)
        .memo.create({ scope, title: "Salaries" });
    await objects.as(users.bob).client(memos).memo.create({ scope, title: "Groceries" });

    // share alice's memo with carol, who has no role in the space, or with a circle she joins,
    //  whose share or membership ends
    const share = async (expiresAt: number | null, circled?: "share" | "membership") => {
        const id = Identifier.create("relationship", environment);
        const object = memo.reference(scope, salaries.id);
        const subject = principal.user.reference(Scope.universe.id, users.carol);
        const shared = { id, createdAt: 0, expiresAt, subject };
        if (circled !== undefined) {
            const friends = await objects
                .as(users.alice)
                .client(memos)
                .circle.create({ scope, title: "Friends" });
            const joined = circle.reference(scope, friends.id);
            await access.relate({
                ...shared,
                object: joined,
                relation: "member",
                expiresAt: circled === "membership" ? expiresAt : null,
            });
            await access.relate({
                id: Identifier.create("relationship", environment),
                object,
                relation: "viewer",
                subject: { ...joined, relation: "member" },
                createdAt: 0,
                expiresAt: circled === "share" ? expiresAt : null,
            });
        } else {
            await access.relate({ ...shared, object, relation: "viewer" });
        }

        return async () =>
            await objects.database.transaction(
                async (transaction) =>
                    await transaction
                        .delete(accessRelationship)
                        .where(eq(accessRelationship.id, id)),
            );
    };

    // open a device of a person, which follows the memos while online, the first ones alone when limited
    const open = async (person = users.bob, limit?: number) => {
        const caller = principal.user.reference(Scope.universe.id, person);
        const local = await TestDatabase.create(DeviceReplica.tables({ memo }), {
            environment,
            dialect: "sqlite",
        });
        onTestFinished(() => local.close());
        await DeviceReplica.migrate(local.database, scope, { memo });
        const client = await DeviceReplica.open({
            environment,
            database: local.database,
            objects: { memo },
            scope,
            caller,
            remote: objects.as(person).connect(objectPackage, { scope }),
        });
        onTestFinished(() => client.$close());

        // record every list the page shows
        const shown: string[][] = [];
        const followed = client.memo
            .findMany({
                scope,
                orderBy: { title: "asc" },
                ...(limit === undefined ? {} : { limit }),
            })
            .subscribe();
        const closing = new AbortController();
        onTestFinished(() => closing.abort());
        const showing = (async () => {
            for await (const rows of Subscription.values(followed, closing.signal)) {
                shown.push(rows.map((row) => row.title).toSorted());
            }
        })();
        showing.catch(() => {});
        let tasks = new TaskGroup();
        onTestFinished(() => tasks.close());

        return {
            shown,
            online: async () => {
                tasks = new TaskGroup();
                tasks.run((signal) => client.$follow(signal));
                await followed.ready;
            },
            offline: () => tasks.close(),
            claim: async ({ sequence }: LogPosition) => {
                await local.database.transaction(
                    async (transaction) =>
                        await transaction.update(replicaPosition).set({ sequence }),
                );
            },
            stored: async () => {
                const rows = await local.database.select().from(memo.table);

                return rows.map((row) => row.title).toSorted();
            },
        };
    };

    // serve a release of the memos, or none, over the same connections, and let the devices follow
    const serve = async (...packages: (typeof memos | typeof closedMemos)[]) => {
        const built = packages.map((each) => testBuiltin(defineServer(each, {})));
        objects.apply([own, ...(await Promise.all(built))]);
        await simulation.sleep(RECONNECT_MILLISECONDS);
    };

    // rename alice's memo at its home
    const rename = async (title: string) => {
        await objects.database.transaction(
            async (transaction) =>
                await transaction
                    .update(memo.table)
                    .set({ title })
                    .where(eq(memo.table.id, salaries.id)),
        );
        await simulation.sleep(RECONNECT_MILLISECONDS);
    };

    return { open, serve, share, rename, database: objects.database, simulation };
}

test("take rows from a device once a release narrows who reads them", async () => {
    // follow the memos on two devices, one of them away during the release
    const { open, serve, simulation } = await serveMemos();
    const [laptop, phone] = [await open(), await open()];
    await laptop.online();
    await phone.online();
    await phone.offline();
    const before = [await laptop.stored(), await phone.stored()];

    // let only its writer read a memo, then bring the phone back
    await serve(closedMemos);
    const during = [await laptop.stored(), await phone.stored()];
    await phone.online();
    await simulation.sleep(RECONNECT_MILLISECONDS);
    const after = [await laptop.stored(), await phone.stored()];

    // expect only bob's own memo at last, and no empty list after the first
    const [both, own] = [["Groceries", "Salaries"], ["Groceries"]];
    const shown = [laptop, phone].map((device) =>
        device.shown.filter((titles, index) => String(titles) !== String(device.shown[index - 1])),
    );
    expect({ before, during, after, shown }).toEqual({
        before: [both, both],
        during: [own, both],
        after: [own, own],
        shown: [
            [[], both, own],
            [[], both, own],
        ],
    });
});

test("resume a device while a package starts", async () => {
    // follow the memos, then serve them again after a time without
    const { open, serve, simulation } = await serveMemos();
    const laptop = await open();
    await laptop.online();
    const mark = await Recording.read(simulation.telemetry);
    await serve();
    await serve(memos);

    // expect no snapshot, as no rule differs
    const { spans } = (await Recording.read(simulation.telemetry)).since(mark);
    const snapshots = spans.filter(
        (span) =>
            span.name === "destack.replica.apply" &&
            span.attributes["destack.replica.snapshot"] === true,
    );
    expect({ snapshots: snapshots.length, stored: await laptop.stored() }).toEqual({
        snapshots: 0,
        stored: ["Groceries", "Salaries"],
    });
});

test("take rows from a device whose package starts with a narrower rule", async () => {
    // follow the memos on two devices, one of them away
    const { open, serve, simulation } = await serveMemos();
    const [laptop, phone] = [await open(), await open()];
    await laptop.online();
    await phone.online();
    await phone.offline();

    // serve no memos first, as a space starting again does, and bring the phone back meanwhile
    await serve();
    await phone.online();
    await simulation.sleep(RECONNECT_MILLISECONDS);
    const during = [await laptop.stored(), await phone.stored()];

    // let only its writer read a memo
    await serve(closedMemos);
    const after = [await laptop.stored(), await phone.stored()];

    // expect the memos to stay until their package starts, and only bob's own from then on
    const both = ["Groceries", "Salaries"];
    expect({ during, after }).toEqual({
        during: [both, both],
        after: [["Groceries"], ["Groceries"]],
    });
});

/** How a share ends on a device that was away, or stays. */
const ENDINGS = ["expired", "left", "circled", "revoked", "kept"] as const;

test.each([
    ["every memo", undefined],
    ["the first memos", 5],
])("take %s from a device whose share ended while it was away", async (_name, limit) => {
    // share a memo with carol for a time, through a circle for a time, or without an end
    const outcomes = [];
    for (const ending of ENDINGS) {
        const { open, share, simulation } = await serveMemos();
        const until = simulation.clock.now() + SHARED_MILLISECONDS;
        const isTimed = ending !== "revoked" && ending !== "kept";
        const circled = { left: "membership", circled: "share" } as const;
        const revoke = await share(
            isTimed ? until : null,
            ending === "left" || ending === "circled" ? circled[ending] : undefined,
        );
        const phone = await open(users.carol, limit);
        await phone.online();
        const before = await phone.stored();
        await phone.offline();

        // end the share while the device is away, then bring it back
        if (ending === "revoked") {
            await revoke();
        }
        await simulation.sleep(2 * SHARED_MILLISECONDS);
        await phone.online();
        await simulation.sleep(RECONNECT_MILLISECONDS);
        outcomes.push([ending, before, await phone.stored()]);
    }

    // expect the memo to stay only while it is shared
    expect(outcomes).toEqual([
        ["expired", ["Salaries"], []],
        ["left", ["Salaries"], []],
        ["circled", ["Salaries"], []],
        ["revoked", ["Salaries"], []],
        ["kept", ["Salaries"], ["Salaries"]],
    ]);
});

test.each([
    ["share", undefined],
    ["membership of a circle", "membership"],
    ["circle's share", "share"],
] as const)("take a memo from a resumed device once its %s ends", async (_name, circled) => {
    // follow a memo shared for a time, then resume before its end
    const { open, share, simulation } = await serveMemos();
    await share(simulation.clock.now() + SHARED_MILLISECONDS, circled);
    const phone = await open(users.carol);
    await phone.online();
    await phone.offline();
    await phone.online();
    const resumed = await phone.stored();

    // pass the end while online, without any change
    await simulation.sleep(2 * SHARED_MILLISECONDS);
    expect([resumed, await phone.stored()]).toEqual([["Salaries"], []]);
});

test("send no change of a memo to a device that claims a later position", async () => {
    // follow a memo shared for a time, then pass its end while away
    const { open, share, rename, database, simulation } = await serveMemos();
    await share(simulation.clock.now() + SHARED_MILLISECONDS);
    const phone = await open(users.carol);
    await phone.online();
    await phone.offline();
    await simulation.sleep(2 * SHARED_MILLISECONDS);

    // claim the position of a later change, then resume from it
    await rename("Raises");
    await phone.claim(await database.log.position());
    await phone.online();
    await rename("Cuts");

    // expect the memo as it was shared
    expect(await phone.stored()).toEqual(["Salaries"]);
});
