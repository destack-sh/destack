import { space } from "@destack/account/object";
import { setting } from "@destack/setting/object";
import { defineScreen, defineView } from "@destack/view/declare";
import { schema } from "@destack/schema";
import { t } from "@destack/locale";

/** The start page: a heading over the account's spaces and the person's settings. */
export const start = defineView({
    name: "start",
    title: t`Start`,
    categories: ["main", "home"],
    objects: [space, setting],
    screens: [
        defineScreen("/:app/*path", {
            title: t`App`,
            parameters: { app: schema.string(), path: schema.string() },
            component: () => import("./start.tsx"),
        }),
    ],
    component: () => import("./start.tsx"),
});

/** The command palette over the person's installations: a heading alone. */
export const command = defineView({
    name: "command",
    title: t`Command`,
    categories: ["command"],
    component: () => import("./command.tsx"),
});
