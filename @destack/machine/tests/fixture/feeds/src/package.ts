import { t } from "@destack/locale";
import { definePackage } from "@destack/object";

/** The feeds: a bridge that reads events. */
export default definePackage({
    title: t`Feeds`,
    description: t`Events of public feeds.`,
    icon: "rss",
    color: "orange",
    objects: [],
});
