import { testIdentity } from "../../src/test/index.ts";
import { schema } from "@destack/schema";
import { defineDatabase } from "@destack/db";
import { invitation, relationship, role } from "../../src/access/index.ts";
import { definePackage } from "@destack/object";
import { defineObject, field } from "../../src/index.ts";
import { space } from "../../src/test/space.ts";
import { tablesOf } from "../../src/index.ts";
import objectPackage from "../../src/package.ts";
import { nested, orderable, trashable, shareable } from "../../src/index.ts";
import { argument, plural, t } from "@destack/locale";

/** A page in a tree of pages, shared with its subpages and publishable through links. */
export const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: {
            title: field.string(schema.string().max(500)).default(""),
            icon: field.string(schema.string().max(32)).optional(),
        },
        traits: [
            nested({
                in: "self",
                optional: true,
                add: "write",
                move: "manage",
            }),
            orderable(),
            trashable({ within: { days: 30 }, by: "manage" }),
            shareable({ isPublic: true }),
        ],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** The package of pages, their trees, sharing, roles, links, trash and sync. */
export const pagesPackage = definePackage({
    ...testIdentity,
    objects: [page, invitation, relationship, role],
});

/** The database of one space's pages. */
export const pageDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { page }, tables: [] }],
        follows: [],
        tables: [],
    }),
});
