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

/** Open the site's menu: the community and the legal pages. */
export const siteMenu = defineScenario({
    of: site,
    interaction: viewInteraction,
    name: "menu",
    parameters: {},
    when: [{ click: { role: "button", name: "Menu" } }],
    then: [{ count: { role: "link", name: "terms" }, is: 1 }],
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
