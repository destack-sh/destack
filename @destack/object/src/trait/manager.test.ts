import { AccessContext, Caller, type Manager, principal, through } from "@destack/access";
import { Table } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Identifier, present, schema } from "@destack/schema";
import { type Call, RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import {
    defineObject,
    field,
    nested,
    Package,
    type ObjectType,
    shareable,
    trashable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { defineServer } from "../server/index.ts";
import {
    auditedCalls,
    installation,
    settleControl,
    testInstalled,
    testLocal,
    TestObjectStore,
    testServerContext,
    testSimulation,
} from "../test/index.ts";
import { space } from "../test/space.ts";
import { users } from "../../tests/fixture/user.ts";

/** The mail app. */
const MAIL = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000b7",
        name: "@example/mail",
        version: "2026.10.0",
    }),
};

/** How long a mailbox stays in the trash. */
const TRASH = { within: { days: 30 }, by: "write" } as const;

/** Access as the mailbox gives it. */
const BELOW = {
    permissions: { read: through("parent", "read"), write: through("parent", "write") },
} as const;

/** A person's mailbox. */
const mailbox = defineObject(
    {
        name: "mailbox",
        plural: "mailboxes",
        title: t`${plural(argument("count"), { one: "mailbox", other: "mailboxes" })}`,
        scope: space,
        fields: { name: field.string() },
        traits: [shareable({}), trashable(TRASH)],
    },
    (method) => ({ create: method.create({ permission: "write" }), list: method.list() }),
    MAIL,
);

/** An account whose messages a mailbox has. */
const source = defineObject(
    {
        name: "source",
        plural: "sources",
        title: t`${plural(argument("count"), { one: "source", other: "sources" })}`,
        scope: space,
        fields: { address: field.string() },
        access: BELOW,
        traits: [nested({ in: mailbox, add: "write", delete: "cascade" })],
    },
    (method) => ({ create: method.create({ permission: "write" }), list: method.list() }),
    MAIL,
);

/** A message of a mailbox. */
const message = defineObject(
    {
        name: "message",
        plural: "messages",
        title: t`${plural(argument("count"), { one: "message", other: "messages" })}`,
        scope: space,
        fields: { subject: field.string(), note: field.string() },
        access: BELOW,
        traits: [nested({ in: mailbox, add: "write", delete: "trash" }), trashable(TRASH)],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
    MAIL,
);

/** The mail app's package. */
const mailPackage = Package.of(MAIL.package, { objects: [mailbox, source, message] });

/** The platform's own types beside the installations of the space. */
const hostPackage = Package.of(PackageVersion.of(objectPackage), {
    objects: [...Object.values(objectPackage.objects), installation],
});

/** The refusal of a managed message. */
const REFUSED = [
    "PRECONDITION_FAILED",
    "DECLARATION_BLOCKED",
    "cannot change 'message': managed by its declaration, so detach it first",
];

/** Open a mailbox with a source and a message. */
async function open(managerOf: (account: string, id: string) => Omit<Manager, "packageId">) {
    // serve the app as an installation in alice's space
    const simulation = testSimulation();
    const scope = space.reference(
        Scope.universe.id,
        schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000412"),
    );
    const server = await testServerContext(MAIL.package, scope.id, simulation.environment("store"));
    const objects = await TestObjectStore.open({
        simulation,
        packages: [
            hostPackage,
            ...testInstalled(server, [testLocal(defineServer(mailPackage, {}))]),
        ],
        scope,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    await objects.database.transaction(
        async (transaction) =>
            await transaction.insert(installation.table).values(
                Table.completeRow(installation.table, {
                    id: server.installation,
                    scope: scope.id,
                    createdAt: 0,
                    updatedAt: 0,
                    packageId: MAIL.package.id,
                    name: server.name,
                }),
            ),
    );
    const alice = objects.as(users.alice).client(mailPackage);

    // add a message under a manager
    const at = { spaceId: objects.scope };
    const box = await alice.mailbox.create({ ...at, name: "Work" });
    const { id } = await alice.source.create({
        ...at,
        parent: { id: box.id },
        address: "work@example.org",
    });
    const { store } = objects;
    const caller = AccessContext.of(
        Caller.of(principal.user.reference(Scope.universe.id, users.alice)),
        store.clock.now(),
    );
    const create: Call = message.call("create", {
        ...message.in(objects.scope),
        parent: { id: box.id },
        subject: "Hello",
        note: "",
    });
    await store.mutate(
        caller,
        { id: RequestId.create(store.environment), calls: [create] },
        { manager: { packageId: MAIL.package.id, ...managerOf(id, server.installation) } },
    );
    const target = { ...at, id: box.id };
    const subjects = async () =>
        (await alice.message.findMany({ scope: objects.scope })).map(({ subject }) => subject);

    return { simulation, objects, alice, target, subjects };
}

/** Manage a message by its source, which decides its subject and its deletion. */
const bySource = (account: string, id: string, decided?: Partial<Manager["object"]>) => ({
    installationId: schema.identifier("installation").parse(id),
    name: `${account}/first`,
    object: { id: account, fields: ["subject"], isDeletable: false, ...decided },
});

test("trash an object with the parent of its manager, restore both, and purge both", async () => {
    // delete the mailbox, and bring it back with its message
    const { simulation, objects, alice, target, subjects } = await open(bySource);
    await using _ = objects;
    await alice.mailbox.delete(target);
    const trashed = await subjects();
    const last = (await auditedCalls(objects.database)).at(-1);
    const audited = [last?.method, last?.execution.context.caller?.subject?.id];
    await alice.mailbox.restore(target);
    const restored = await subjects();

    // delete it for good
    await alice.mailbox.delete(target);
    await simulation.jump(simulation.clock.now() + 31 * 86_400_000);
    await settleControl(objects.store);
    const rows = async (type: ObjectType) =>
        (await objects.database.snapshot().read(type.table).findMany({})).length;
    expect({
        trashed,
        audited,
        restored,
        left: [await rows(mailbox), await rows(source), await rows(message)],
    }).toEqual({
        trashed: [],
        // one entry, by the person
        audited: ["mailbox.delete", users.alice],
        restored: ["Hello"],
        left: [0, 0, 0],
    });
});

test("refuse to delete the parent of an object that a stack declares", async () => {
    // declare the message by name, by the name of the person's source, and by one that is gone
    const other = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-0000000000bb");
    const gone = Identifier.create("source", testSimulation().environment("other"));
    const declared: Parameters<typeof open>[0][] = [
        (account, id) => ({ installationId: bySource(account, id).installationId, name: "hello" }),
        (account) => ({ installationId: other, name: `${account}/first` }),
        (_account, id) => bySource(gone, id),
    ];
    const found = [];
    for (const managerOf of declared) {
        // the person's own source hangs on the same mailbox
        const { objects, alice, target, subjects } = await open(managerOf);
        await using _ = objects;
        found.push([await refusal(alice.mailbox.delete(target)), await subjects()]);
    }
    expect(found).toEqual(declared.map(() => [REFUSED, ["Hello"]]));
});

test("refuse a person what the managing object decides, and leave them the rest", async () => {
    // manage a message in full, but for its deletion, and by a source that decides nothing
    const found = [];
    for (const decided of [
        {},
        { isDeletable: true },
        { fields: [], isDeletable: false },
        { fields: [], isDeletable: true },
    ]) {
        // change the subject, then the note, then delete it
        const { objects, alice, subjects } = await open((account, id) =>
            bySource(account, id, decided),
        );
        await using _ = objects;
        const [written] = await alice.message.findMany({ scope: objects.scope });
        const target = { spaceId: objects.scope, id: present(written, "the message").id };
        const row = present(written, "the message");
        found.push({
            subject: await refusal(alice.message.update({ ...target, subject: "Mine" })),
            note: await refusal(alice.message.update({ ...target, note: "Mine" })),
            deletion: await refusal(alice.message.delete(target)),
            left: await subjects(),
            // offer the same as the home allows
            offered: [
                message.isChangeable(row, { field: "subject" }),
                message.isChangeable(row, { field: "note" }),
                message.isChangeable(row, { method: "delete" }),
            ],
        });
    }
    expect(found).toEqual([
        {
            subject: REFUSED,
            note: "done",
            deletion: REFUSED,
            left: ["Hello"],
            offered: [false, true, false],
        },
        {
            subject: REFUSED,
            note: "done",
            deletion: "done",
            left: [],
            offered: [false, true, true],
        },
        {
            subject: "done",
            note: "done",
            deletion: REFUSED,
            left: ["Mine"],
            offered: [true, true, false],
        },
        {
            subject: "done",
            note: "done",
            deletion: "done",
            left: [],
            offered: [true, true, true],
        },
    ]);
});
