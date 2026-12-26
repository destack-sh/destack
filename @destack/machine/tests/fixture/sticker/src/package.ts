import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { stamp, sticker } from "./sticker.ts";

/** The stickers: two types that attach to every object by one permission. */
export default definePackage({
    title: t`Stickers`,
    description: t`Put stickers on everything.`,
    icon: "folder",
    color: "gray",
    objects: [sticker, stamp],
});
