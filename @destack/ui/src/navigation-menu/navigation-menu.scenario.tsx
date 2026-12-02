import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import {
    navigationMenuSiteNavigation,
    navigationMenuTwoPanels,
} from "./navigation-menu.example.tsx";
import { NavigationMenu } from "./navigation-menu.tsx";

/** Close a navigation menu's panel on Escape. */
export const navigationMenuClosePanelOnEscape = defineScenario({
    of: NavigationMenu,
    interaction: viewInteraction,
    name: "closePanelOnEscape",
    description: t`Disclose a navigation menu's panel from its trigger and close it on Escape.`,
    from: navigationMenuSiteNavigation,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Products" },
            then: [
                { state: "expanded", of: { role: "button", name: "Products" }, is: true },
                { visible: { role: "link", name: "Tasks Plan the work with your team" }, is: true },
                { focused: {}, is: "Products" },
            ],
        },
        {
            focus: { role: "link", name: "Tasks Plan the work with your team" },
            then: [
                { state: "expanded", of: { role: "button", name: "Products" }, is: true },
                { visible: { role: "link", name: "Tasks Plan the work with your team" }, is: true },
                { focused: {}, is: "Tasks Plan the work with your team" },
            ],
        },
        {
            press: "Escape",
            then: [
                { state: "expanded", of: { role: "button", name: "Products" }, is: false },
                {
                    visible: { role: "link", name: "Tasks Plan the work with your team" },
                    is: false,
                },
                { focused: {}, is: "Products" },
            ],
        },
    ],
});

/** Move between a navigation menu's top-level entries. */
export const navigationMenuMoveBetweenEntries = defineScenario({
    of: NavigationMenu,
    interaction: viewInteraction,
    name: "moveBetweenEntries",
    description: t`Move between a navigation menu's top-level entries with left and right, leaving the panel's links out.`,
    from: navigationMenuSiteNavigation,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Products" },
            then: [
                { focused: {}, is: "Products" },
                { name: { css: "[aria-current=page]" }, is: "Pricing" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Pricing" },
                { name: { css: "[aria-current=page]" }, is: "Pricing" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Products" },
                { name: { css: "[aria-current=page]" }, is: "Pricing" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Pricing" },
                { name: { css: "[aria-current=page]" }, is: "Pricing" },
            ],
        },
    ],
});

/** Carry Tab through an open navigation panel. */
export const navigationMenuTabThroughPanel = defineScenario({
    of: NavigationMenu,
    interaction: viewInteraction,
    name: "tabThroughPanel",
    description: t`Move Tab from an open trigger into its panel and from the panel's last link on to the next trigger.`,
    from: navigationMenuTwoPanels,
    parameters: {},
    when: [
        { click: { role: "button", name: "Products" }, then: [{ focused: {}, is: "Products" }] },
        {
            press: "Tab",
            then: [{ focused: {}, is: "Notes Write things down and find them again" }],
        },
        {
            focus: { role: "link", name: "Tasks Plan the work with your team" },
            then: [{ focused: {}, is: "Tasks Plan the work with your team" }],
        },
        { press: "Tab", then: [{ focused: {}, is: "Company" }] },
    ],
});
