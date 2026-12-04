import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { site } from "./view.ts";

/** Show the site's home below its sky band, its navigation first. */
export const siteHome = defineScenario({
    of: site,
    interaction: viewInteraction,
    name: "home",
    description: t`Show the site's home below its sky band, its navigation first.`,
    parameters: {},
    when: [
        {
            focus: { role: "link", name: "Open Destack" },
            then: [
                { count: { role: "navigation", name: "Primary navigation" }, is: 1 },
                { count: { role: "button", name: "Install Destack" }, is: 1 },
            ],
        },
    ],
});

/** Show the site's footer: its links on the night, then the sky at its foot. */
export const siteFooter = defineScenario({
    of: site,
    interaction: viewInteraction,
    name: "footer",
    description: t`Show the site's footer: its links on the night, then the sky at its foot.`,
    parameters: {},
    when: [
        {
            focus: { role: "link", name: "Terms" },
            then: [{ count: { role: "navigation", name: "Legal" }, is: 1 }],
        },
        { press: "End" },
    ],
});
