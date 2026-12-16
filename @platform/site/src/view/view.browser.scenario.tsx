import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { site } from "./view.ts";

/** Show the site's home below its sky band, its navigation first. */
export const siteHome = defineScenario({
    of: site,
    interaction: viewInteraction,
    name: "home",
    parameters: {},
    when: [
        {
            focus: { role: "link", name: "Open Destack" },
        },
    ],
});

/** Show the site's footer: its links on the night, then the sky at its foot. */
export const siteFooter = defineScenario({
    of: site,
    interaction: viewInteraction,
    name: "footer",
    parameters: {},
    when: [
        {
            focus: { role: "link", name: "terms" },
        },
        { press: "End" },
    ],
});

/** Open the palette by either key, list places and copy from it, then go to pricing by its keys. */
export const siteSearch = defineScenario({
    of: site,
    interaction: viewInteraction,
    name: "search",
    parameters: {},
    when: [
        {
            press: "ControlOrMeta+k",
        },
        { press: "Escape" },
        { press: "/" },
        {
            click: { role: "option", name: "go to" },
        },
        { press: "Escape" },
        { press: "/" },
        {
            click: { role: "option", name: "copy install command" },
        },
        { press: "Alt+p" },
    ],
});
