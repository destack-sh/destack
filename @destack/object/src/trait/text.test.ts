import { PRESENT, principal, relation } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { eq } from "@destack/db";
import { expect, refusal, test } from "@destack/test";
import { defineObject, definePackage, field, presentable, RICH_TEXT, shareable } from "../index.ts";
import objectPackage from "../package.ts";
import { space } from "../test/space.ts";
import { TestCaller, TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** Memos showing their summary beside their title, their body only to readers. */
const memo = defineObject(
    {
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)).labeled(t.context("label")`title`),
            summary: field.text(RICH_TEXT),
            body: field.text(RICH_TEXT),
        },
        traits: [shareable({}), presentable({ subtitle: "summary" })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Memos beside the platform's own types. */
const memosPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), memo],
});

test("read a memo's summary but not its body through PRESENT", async () => {
    // serve alice's space with a memo with a summary and a body
    await using objects = await TestObjectStore.open({
        packages: [memosPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(memosPackage);
    const { scope, store } = objects;
    const created = await alice.memo.create({ scope, title: "Launch" });
    for (const [name, text] of [
        ["summary", "Ship the engine."],
        ["body", "The plan in full."],
    ] as const) {
        await alice.memo.replace({
            scope,
            id: created.id,
            field: name,
            text: [{ text }],
            run: name,
        });
    }

    // grant a frame only PRESENT
    const app = principal.client.reference(Scope.universe.id, "memos-frame");
    await new TestAccess(store.database, store.environment).replicateGrant(
        principal.user.reference(Scope.universe.id, users.alice),
        app,
        [{ permission: PRESENT, scope }],
    );
    const frame = new TestCaller(objects, users.alice, false, [app]).client(memosPackage);

    // list the memos as alice and as the frame
    const read = async (client: typeof alice) =>
        (await client.memo.findMany({ scope })).map(({ title, summary, body }) => ({
            title,
            summary,
            body,
        }));

    expect({ alice: await read(alice), frame: await read(frame) }).toEqual({
        alice: [
            {
                title: "Launch",
                summary: [{ text: "Ship the engine." }],
                body: [{ text: "The plan in full." }],
            },
        ],
        frame: [{ title: "Launch", summary: [{ text: "Ship the engine." }], body: undefined }],
    });
});

test("refuse to change the text of a managed object but as its manager", async () => {
    // serve alice's space with a memo a declaration manages
    await using objects = await TestObjectStore.open({
        packages: [memosPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(memosPackage);
    const { scope, store } = objects;
    const created = await alice.memo.create({ scope, title: "Launch" });
    await store.database.transaction(
        async (transaction) =>
            await transaction
                .update(memo.table)
                .set({
                    managerInstallationId: schema
                        .identifier("installation")
                        .parse("installation-01996ab0-0000-7000-8000-000000000002"),
                    managerPackageId: schema
                        .identifier("package")
                        .parse("package-01996ab0-0000-7000-8000-000000000003"),
                    managerName: "launch",
                })
                .where(eq(memo.table.id, created.id)),
    );

    // replace, splice and detach its body as alice, then replace it again
    const body = { scope, id: created.id, field: "body" } as const;
    const text = { ...body, text: [{ text: "Mine" }] };
    const refused = [
        await refusal(alice.memo.replace({ ...text, run: "one" })),
        await refusal(
            alice.memo.splice({ ...body, replacements: [{ text: text.text }], run: "two" }),
        ),
    ];
    await alice.memo.detach({ scope, id: created.id, fields: ["body"] });
    await alice.memo.replace({ ...text, run: "three" });
    const [read] = await alice.memo.findMany({ scope });
    const message = "cannot change 'memo': managed by its declaration, so detach it first";
    const blocked = ["PRECONDITION_FAILED", "DECLARATION_BLOCKED", message];
    expect({ refused, body: read?.body }).toEqual({
        refused: [blocked, blocked],
        body: [{ text: "Mine" }],
    });
});

/** Minutes with a body read at their audit permission. */
const minute = defineObject(
    {
        name: "minute",
        plural: "minutes",
        title: t`${plural(argument("count"), { one: "minute", other: "minutes" })}`,
        scope: [principal.space],
        fields: { body: field.text(RICH_TEXT).guard({ read: "audit" }) },
        access: { permissions: ["read", "write", "audit"] },
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Letters with an audit permission too, but a body read at their manage permission. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: [principal.space],
        fields: { body: field.text(RICH_TEXT).guard({ read: "manage" }) },
        access: { permissions: ["read", "write", "audit", "manage"] },
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Memos, minutes and letters beside the platform's own types. */
const papersPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), memo, minute, letter],
});

test("read each type's text at its own guard under an app's grant", async () => {
    // serve alice's space with one of each, all with a body
    await using objects = await TestObjectStore.open({
        packages: [papersPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(papersPackage);
    const { scope, store } = objects;
    const body = [{ text: "The plan in full." }];
    const replace = { scope, field: "body", text: body, run: "body" } as const;
    await alice.memo.replace({
        ...replace,
        id: (await alice.memo.create({ scope, title: "Launch" })).id,
    });
    await alice.minute.replace({ ...replace, id: (await alice.minute.create({ scope })).id });
    await alice.letter.replace({ ...replace, id: (await alice.letter.create({ scope })).id });

    // grant a frame reading all three, and the audit of letters, which reads no letter's body
    const app = principal.client.reference(Scope.universe.id, "papers-frame");
    await new TestAccess(store.database, store.environment).replicateGrant(
        principal.user.reference(Scope.universe.id, users.alice),
        app,
        [
            memo.permission("read"),
            minute.permission("read"),
            letter.permission("read"),
            letter.permission("audit"),
        ].map((permission) => ({ permission, scope })),
    );
    const frame = new TestCaller(objects, users.alice, false, [app]).client(papersPackage);

    // list each type's bodies as alice and as the frame
    const read = async ({ memo: memos, minute: minutes, letter: letters }: typeof alice) => ({
        letters: (await letters.findMany({ scope })).map((row) => row.body),
        minutes: (await minutes.findMany({ scope })).map((row) => row.body),
        memos: (await memos.findMany({ scope })).map((row) => row.body),
    });

    expect({ alice: await read(alice), frame: await read(frame) }).toEqual({
        alice: { letters: [body], minutes: [body], memos: [body] },
        frame: { letters: [undefined], minutes: [undefined], memos: [body] },
    });
});

test("derive edit and replace from the update", () => {
    // declare a note with a guarded and labeled body, which stays a text field
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: space,
            fields: {
                owner: field.reference(principal.user).caller().hidden(),
                body: field
                    .text()
                    .guard({ read: "write" })
                    .labeled(t`Body`),
            },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
        },
        (method) => ({ update: method.update() }),
    );

    // edit, replace and contains take the update's permission
    const { edit, replace, contains, update } = note.methods;
    expect([
        update?.permission,
        edit?.kind,
        edit?.permission,
        replace?.kind,
        replace?.permission,
        contains?.kind,
    ]).toEqual(["write", "edit", "write", "replace", "write", "contains"]);
});
