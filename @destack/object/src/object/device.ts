import { contained, principal } from "@destack/access";
import { defineObject } from "./object.ts";
import { argument, plural, t } from "@destack/locale";

/** The program instances on computers, the scope each device's local objects live in. */
export const device = defineObject({
    name: "device",
    plural: "devices",
    title: t`${plural(argument("count"), { one: "Device", other: "Devices" })}`,
    scope: "universe",
    fields: {},
    access: {
        represents: principal.device,
        permissions: {
            read: contained(principal.user, principal.device),
            use: contained(principal.user, principal.device),
            replicate: contained(principal.device),
        },
    },
});
