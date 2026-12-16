import { expect, test } from "@destack/test";
import { principal, relation } from "@destack/access";
import { defineObject, field } from "../index.ts";
import { space } from "../test/space.ts";
import { argument, plural, t } from "@destack/locale";

test("derive edit and replace from the update", () => {
    // declare a note with a labeled body, which stays a text field
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: space,
            fields: {
                owner: field.reference(principal.user).caller(),
                body: field.text().labeled(t`Body`),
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
