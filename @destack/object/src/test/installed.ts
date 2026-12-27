import { none, principal, self } from "@destack/access";
import { PackageId } from "@destack/package";
import { InstallationName } from "../installation/name.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { controlled, propagated } from "../trait/index.ts";
import { argument, plural, t } from "@destack/locale";

/** The installations a test stores: the type representing the installation principal. */
export const installation = defineObject(
    {
        name: "installation",
        plural: "installations",
        title: t`${plural(argument("count"), { one: "installation", other: "installations" })}`,
        scope: [principal.space],
        key: "name",
        fields: {
            /** The installed package. */
            packageId: field.string(PackageId),
            /** The space-local address. */
            name: field.string(InstallationName),
        },
        constraints: {
            scopePackage: { kind: "unique", on: ["scope", "packageId"] },
            scopeId: { kind: "unique", on: ["scope", "id"] },
        },
        access: {
            represents: principal.installation,
            attributes: { scope: "string" },
            permissions: {
                read: none(),
                list: none(),
                create: none(),
                delete: none(),
                replicate: self(),
                run: self(),
                observe: none(),
            },
            reserved: ["replicate", "run"],
        },
        traits: [
            controlled({
                conditions: { installed: { controller: "install", title: t`Installed` } },
                finalizers: ["install"],
            }),
            propagated({}),
        ],
    },
    (method) => ({
        list: method.list(),
        create: method.create({ fields: ["packageId", "name"] }),
        delete: method.delete(),
    }),
);
