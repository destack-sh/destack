import { expect, test } from "@destack/test";
import { principal, relation } from "@destack/access";
import { defineObject, field } from "../index.ts";
import { space } from "../test/space.ts";
import { argument, plural, t } from "@destack/locale";

test("derive edit from the update", () => {
    // declare a note with a body
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
            scope: space,
            fields: { owner: field.reference(principal.user).caller(), body: field.text() },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
        },
        (method) => ({ update: method.update() }),
    );

    // edit and contains take the update's permission
    const { edit, contains, update } = note.methods;
    expect([update?.permission, edit?.kind, edit?.permission, contains?.kind]).toEqual([
        "write",
        "edit",
        "write",
        "contains",
    ]);
});
