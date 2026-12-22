import { PRESENT, principal, relation } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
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
        frame: [{ title: "Launch", summary: [{ text: "Ship the engine." }], body: [] }],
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
