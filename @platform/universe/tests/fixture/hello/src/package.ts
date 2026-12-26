import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { greeting } from "./object/greeting.ts";
import { about, start } from "./view/view.ts";

/** The package Example says a greeting from. */
export default definePackage({
    title: t.context("title")`Hello`,
    description: t`Say a greeting.`,
    icon: "eye",
    color: "gray",
    objects: [greeting],
    views: [start, about],
});
