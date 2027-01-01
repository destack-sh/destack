import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { field } from "../../field/field.ts";
import { defineObject } from "../../object/object.ts";
import { authored, orderable, presentable } from "../../trait/index.ts";
import { ScreenWidgets } from "../screen.ts";

/** A screen of widgets that a space adds to an app. */
export const screen = defineObject(
    {
        name: "screen",
        plural: "screens",
        icon: "layout-dashboard",
        title: t`${plural(argument("count"), { one: "screen", other: "screens" })}`,
        scope: [principal.space],
        fields: {
            /** The package whose app shows the screen. */
            packageId: field.string(PackageId).immutable().hidden(),
            /** The title, empty until a person writes one. */
            title: field
                .string(schema.string().max(300))
                .default("")
                .labeled(t.context("label")`title`),
            /** The widgets by id. */
            widgets: field.json(ScreenWidgets).default({}),
        },
        access: {
            package: "package-id",
            permissions: {
                read: through("scope", "read"),
                write: through("scope", "write"),
            },
        },
        traits: [
            orderable({ within: "packageId", move: "write" }),
            authored({ by: "write" }),
            presentable({ title: "title", icon: true }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New screen` }),
        update: method.update(),
    }),
);
