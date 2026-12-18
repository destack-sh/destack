import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { page } from "./view/view.ts";
import { greetings } from "./greeting.ts";

/** The package Example says greetings from. */
export default definePackage({
    title: t`Greeter`,
    description: t`Say a greeting.`,
    icon: "eye",
    color: "gray",
    objects: [greetings],
    views: [page],
});
