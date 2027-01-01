import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { field } from "../../field/field.ts";
import { defineObject } from "../../object/object.ts";
import { authored, orderable } from "../../trait/index.ts";
import { Layout, LayoutName } from "../layout.ts";

/** A layout people saved in a space, replacing the declared layout of its name. */
export const layout = defineObject(
    {
        name: "layout",
        plural: "layouts",
        title: t`${plural(argument("count"), { one: "layout", other: "layouts" })}`,
        scope: [principal.space],
        fields: {
            /** The type whose objects the layout shows. */
            of: field.type().immutable().hidden(),
            /** The layout's name, which a declared layout of the same name yields to. */
            name: field.string(LayoutName).immutable().hidden(),
            /** The layout's title, as people read it. */
            title: field.message().labeled(t.context("label")`title`),
            /** What the layout shows and how, as a declared layout of the same name writes it. */
            layout: field.json(Layout.content),
        },
        constraints: {
            name: { kind: "index", on: ["scope", "of", "name"], unique: true },
        },
        access: {
            package: "of-package-id",
            permissions: {
                read: through("scope", "read"),
                write: through("scope", "write"),
            },
        },
        traits: [orderable({ within: "of", move: "write" }), authored({ by: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);
