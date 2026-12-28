import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { agenda, entry } from "./agenda.ts";

/** The agenda: entries that a bridge can fill. */
export default definePackage({
    title: t`Agenda`,
    description: t`Agendas and entries.`,
    icon: "calendar",
    color: "gray",
    objects: [agenda, entry],
});
