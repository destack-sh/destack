import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { page } from "./view/view.ts";
import { greeting } from "./object/greeting.ts";

/** The package Example says greetings from. */
export default definePackage({
    title: t`Greeter`,
    description: t`Say a greeting.`,
    icon: "eye",
    color: "gray",
    objects: [greeting],
    views: [page],
});
