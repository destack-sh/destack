import { PermissionReference, principal } from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import { argument, plural, t } from "@destack/locale";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { users } from "../../tests/fixture/user.ts";
import { defineObject, definePackage, field, shareable } from "../index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import objectPackage from "../package.ts";
import { receipt } from "./receipt.ts";

/** A page a person retitles. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** The package of the pages. */
const pages = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), page],
});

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

/** Open alice's space with a page she retitled on her device. */
async function openRetitled() {
    const alice = principal.user.reference(Scope.universe.id, users.alice);
    const objects = await TestObjectStore.open({ packages: [pages], owners: [alice] });
    const { scope } = objects;
    const device = await objects.replicate({ page, receipt }, { scope, caller: alice });
    const { id } = await device.page.create({ scope, title: "Draft" });
    await device.page.update({ scope, id, title: "Plan" });
    const read = async () => ({
        title: (await device.page.get({ scope, id })).title,
        receipts: (await device.receipt.findMany({ scope })).length,
    });

    return { objects, scope, device, object: page.reference(scope, id), read };
}

test("undo a person's change past what a view marks read after it", async () => {
    // see the page as leaving it does
    const { objects, scope, device, object, read } = await openRetitled();
    await using _objects = objects;
    await device.receipt.see({ scope, object });

    // undo the title, leaving the receipt
    await device.$undoStack.undo();
    expect(await read()).toEqual({ title: "Draft", receipts: 1 });
});

test("undo marking an object read before the change under it", async () => {
    // mark the page read as a person does
    const { objects, scope, device, object, read } = await openRetitled();
    await using _objects = objects;
    await device.receipt.create({ scope, object });

    // undo the receipt, leaving the title
    await device.$undoStack.undo();
    expect(await read()).toEqual({ title: "Plan", receipts: 0 });
});
