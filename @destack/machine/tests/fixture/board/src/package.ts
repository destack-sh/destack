import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { card, ideas, retitle } from "./object/index.ts";

/** The board: its cards, whose code runs in its sandbox, and the commands on them. */
export default definePackage({
    title: t`Board`,
    description: t`Pin cards to a board.`,
    icon: "kanban",
    color: "gray",
    objects: [card],
    actions: [retitle, ideas],
});
