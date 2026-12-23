import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { card, remark } from "./object/index.ts";

/** The board: its cards, whose code runs in its sandbox. */
export default definePackage({
    title: t`Mentions`,
    description: t`Mention people on cards.`,
    icon: "at-sign",
    color: "gray",
    objects: [card, remark],
});
