import type { IconName } from "@destack/icon";
import type { Shortcut } from "@destack/locale";

/** A site destination, with the key combination that opens it. */
export interface Destination {
    /** The destination's address. */
    readonly href: string;
    /** The destination's label. */
    readonly label: string;
    /** The key combination that opens the destination. */
    readonly keybinding: Shortcut;
    /** The destination's icon. */
    readonly icon: IconName;
}

/** The site's menu in order. */
export const menu: readonly Destination[] = [
    { href: "/docs/", label: "docs", keybinding: "alt+d", icon: "book-open" },
    { href: "/blog/", label: "blog", keybinding: "alt+b", icon: "megaphone" },
    { href: "/pricing/", label: "pricing", keybinding: "alt+p", icon: "tag" },
];

/** The home page, which the brand links to. */
export const home: Destination = { href: "/", label: "home", keybinding: "alt+h", icon: "house" };

/** Destack's repository on GitHub. */
export const github: Destination = {
    href: "https://github.com/destack-sh/destack",
    label: "GitHub",
    keybinding: "alt+g",
    icon: "fill/brand-github",
};

/** The Destack community on Discord. */
export const discord: Destination = {
    href: "https://discord.gg/xUFQ45TWYd",
    label: "Discord",
    keybinding: "alt+c",
    icon: "fill/brand-discord",
};

/** Destack's places off the site: X, LinkedIn, the repository and the community. */
export const socialDestinations: readonly Destination[] = [
    { href: "https://x.com/destack_sh", label: "X", keybinding: "alt+x", icon: "fill/brand-x" },
    {
        href: "https://www.linkedin.com/company/76992016",
        label: "LinkedIn",
        keybinding: "alt+l",
        icon: "fill/brand-linkedin",
    },
    github,
    discord,
];

/** The legal pages, which the footer links. */
export const legalDestinations: readonly Pick<Destination, "href" | "label">[] = [
    { href: "/legal/privacy/", label: "privacy" },
    { href: "/legal/terms/", label: "terms" },
];

/** Every site destination with a key combination. */
export const destinations: readonly Destination[] = [home, ...menu, ...socialDestinations];

/** Report whether a destination leaves the site, opening in a new tab or another application. */
export function isExternal(destination: Pick<Destination, "href">): boolean {
    return !destination.href.startsWith("/");
}
