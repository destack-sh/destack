import { testIdentity } from "../../src/test/index.ts";
import { schema } from "@destack/schema";
import { principal, relation, universe } from "@destack/access";
import { defineDatabase } from "@destack/db";
import { definePackage } from "@destack/object";
import { defineObject, field } from "../../src/index.ts";
import { space } from "../../src/test/space.ts";
import { tablesOf } from "../../src/index.ts";
import objectPackage from "../../src/package.ts";
import { argument, plural, t } from "@destack/locale";

/** A public profile with an optional handle unique across every space. */
export const profile = defineObject(
    {
        name: "profile",
        plural: "profiles",
        title: t`${plural(argument("count"), { one: "profile", other: "profiles" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            handle: field.string(schema.string().min(1).max(40)).optional(),
        },
        indexes: { handle: { on: ["handle"], across: () => universe } },
        access: {
            permissions: { read: relation("owner"), manage: relation("owner") },
            reserved: ["read", "manage"],
        },
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage" }),
        delete: method.delete({ permission: "manage" }),
    }),
);

/** Profiles, with handles unique across the universe. */
export const profilesPackage = definePackage({
    ...testIdentity,
    objects: [profile],
});

/** The database of one space's profiles. */
export const profilesDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { profile }, tables: [] }],
        follows: [],
        tables: [],
    }),
});
