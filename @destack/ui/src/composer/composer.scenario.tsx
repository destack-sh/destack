import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { composerReply } from "./composer.example.tsx";
import { Composer } from "./composer.tsx";

/** Take back what a reply answers and the file it brings. */
export const composerTakeBack = defineScenario({
    of: Composer,
    interaction: viewInteraction,
    name: "takeBack",
    description: t`Take back what a reply answers and the file it brings.`,
    from: composerReply,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Remove quote" },
            then: [{ count: { css: "[data-slot=quote]" }, is: 0 }],
        },
        {
            click: { css: "[data-slot=file-item-remove]" },
            then: [{ count: { css: "[data-slot=file-item]" }, is: 0 }],
        },
    ],
});
