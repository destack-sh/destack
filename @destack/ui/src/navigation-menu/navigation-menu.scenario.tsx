import * as style from "@destack/style";
import { defineScenario } from "@destack/scenario";
import { text } from "@destack/theme/text";
import { color, weight } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import {
    NavigationMenu,
    NavigationMenuContent,
    NavigationMenuIndicator,
    NavigationMenuItem,
    NavigationMenuLink,
    NavigationMenuList,
    NavigationMenuTrigger,
    navigationMenuTriggerStyle,
} from "./navigation-menu.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The styles of the products panel's links. */
const styles = style.create({
    link: { width: "16rem" },
    title: { fontWeight: weight.medium },
    detail: { color: color.mutedForeground },
});

/** Render the links of a products panel, each with what the product is for. */
function Products(): JSX.Element {
    return (
        <>
            <NavigationMenuLink href="/notes" xstyle={styles.link}>
                <span {...style.attrs(text.sm, styles.title)}>Notes</span>
                <span {...style.attrs(text.sm, styles.detail)}>
                    Write things down and find them again
                </span>
            </NavigationMenuLink>
            <NavigationMenuLink href="/tasks" xstyle={styles.link}>
                <span {...style.attrs(text.sm, styles.title)}>Tasks</span>
                <span {...style.attrs(text.sm, styles.detail)}>Plan the work with your team</span>
            </NavigationMenuLink>
        </>
    );
}

/** A site's main navigation with a products panel, on its pricing page. */
export const navigationMenuSiteNavigation = defineScenario({
    of: NavigationMenu,
    name: "siteNavigation",
    render: (properties) => (
        <NavigationMenu {...properties}>
            <NavigationMenuList>
                <NavigationMenuItem>
                    <NavigationMenuTrigger>Products</NavigationMenuTrigger>
                    <NavigationMenuContent>
                        <Products />
                    </NavigationMenuContent>
                </NavigationMenuItem>
                <NavigationMenuItem>
                    <NavigationMenuLink
                        href="/pricing"
                        active
                        xstyle={navigationMenuTriggerStyle()}
                    >
                        Pricing
                    </NavigationMenuLink>
                </NavigationMenuItem>
            </NavigationMenuList>
        </NavigationMenu>
    ),
    when: [
        {
            set: {
                "aria-label": "Main",
            },
        },
    ],
});

/** A site's main navigation with a products panel and a company panel. */
export const navigationMenuTwoPanels = defineScenario({
    of: NavigationMenu,
    name: "twoPanels",
    render: (properties) => (
        <NavigationMenu {...properties}>
            <NavigationMenuList>
                <NavigationMenuItem>
                    <NavigationMenuTrigger>Products</NavigationMenuTrigger>
                    <NavigationMenuContent>
                        <Products />
                    </NavigationMenuContent>
                </NavigationMenuItem>
                <NavigationMenuItem>
                    <NavigationMenuTrigger>Company</NavigationMenuTrigger>
                    <NavigationMenuContent>
                        <NavigationMenuLink href="/about">About</NavigationMenuLink>
                    </NavigationMenuContent>
                </NavigationMenuItem>
                <NavigationMenuIndicator />
            </NavigationMenuList>
        </NavigationMenu>
    ),
    when: [
        {
            set: {
                "aria-label": "Main",
            },
        },
    ],
});

/** The site's main navigation with its products panel open. */
export const navigationMenuProductsOpen = defineScenario({
    of: NavigationMenu,
    name: "productsOpen",
    render: (properties) => (
        <NavigationMenu {...properties}>
            <NavigationMenuList>
                <NavigationMenuItem value="products">
                    <NavigationMenuTrigger>Products</NavigationMenuTrigger>
                    <NavigationMenuContent>
                        <Products />
                    </NavigationMenuContent>
                </NavigationMenuItem>
                <NavigationMenuItem value="company">
                    <NavigationMenuTrigger>Company</NavigationMenuTrigger>
                    <NavigationMenuContent>
                        <NavigationMenuLink href="/about">About</NavigationMenuLink>
                    </NavigationMenuContent>
                </NavigationMenuItem>
                <NavigationMenuIndicator />
            </NavigationMenuList>
        </NavigationMenu>
    ),
    when: [
        {
            set: {
                "aria-label": "Main",
                defaultValue: "products",
            },
        },
    ],
});

/** A site's company link, set on its own. */
export const navigationMenuLinkDefault = defineScenario({
    of: NavigationMenuLink,
    name: "default",
    render: (properties) => (
        <NavigationMenu aria-label="Site">
            <NavigationMenuList>
                <NavigationMenuItem>
                    <NavigationMenuLink href="/about" {...properties}>
                        About
                    </NavigationMenuLink>
                </NavigationMenuItem>
            </NavigationMenuList>
        </NavigationMenu>
    ),
});

/** Close a navigation menu's panel on Escape. */
export const navigationMenuClosePanelOnEscape = defineScenario({
    of: NavigationMenu,
    interaction: viewInteraction,
    name: "closePanelOnEscape",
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
