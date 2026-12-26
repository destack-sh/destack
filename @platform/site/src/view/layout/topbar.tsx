import { Icon } from "@destack/ui/icon";
import { media } from "@destack/style/media.stylex";
import { color, font, stroke, weight, swatch } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { Button } from "@destack/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@destack/ui/popover";
import { touchBar } from "@destack/ui/position";
import { Sheet, SheetClose, SheetContent, SheetTrigger } from "@destack/ui/sheet";
import { createEffect, createMemo, createSignal, onCleanup, useActions } from "@destack/view";

import { agentPrompt, product } from "../content/site";
import { InstallList } from "../install/install";
import { SitePalette } from "./palette";
import { measure } from "./measure.stylex";
import { Mark } from "@destack/ui/mark";
import { lattice } from "./lattice.stylex";
import { surface } from "@destack/theme/surface";
import {
    type Destination,
    discord,
    github,
    home,
    legalDestinations,
    menu,
    socialDestinations,
} from "./navigation";
import { createMediaQuery } from "@destack/view/primitives/media";
import { openMenu } from "./action";
import { typography } from "./type";
import { LookMenu } from "./look";
import { surfaces } from "@destack/theme/surface.stylex";

/** Render the global site navigation. */
export function TopBar(properties: { readonly path: string }) {
    // track the phone menu
    const [isMenuOpen, setIsMenuOpen] = createSignal(false);

    // dismiss the phone menu when the desktop navigation becomes available
    const isDesktop = createMediaQuery("(width >= 64rem)");
    createEffect(isDesktop, (desktop) => {
        if (desktop) {
            setIsMenuOpen(false);
        }
    });

    // open the phone menu by its action
    onCleanup(useActions().handle(openMenu, { run: () => void setIsMenuOpen(true) }));

    // select the most specific destination for the current route
    const active = createMemo(
        () =>
            menu
                .filter((destination) => properties.path.startsWith(destination.href))
                .toSorted((left, right) => right.href.length - left.href.length)[0],
    );

    return (
        <header {...style.attrs(styles.root)}>
            <Sheet open={isMenuOpen()} onOpenChange={setIsMenuOpen}>
                <div {...style.attrs(styles.band)}>
                    <div {...style.attrs(lattice.span, styles.bar)}>
                        {/* run the bar: the mark, the pages, then the tools */}
                        <div {...style.attrs(surface.glass, styles.content, touchBar)}>
                            {/* the mark and the wordmark home */}
                            <span {...style.attrs(styles.brand)}>
                                <a
                                    href={home.href}
                                    aria-label="Destack home"
                                    {...style.attrs(styles.home)}
                                >
                                    <Mark xstyle={styles.mark} />
                                    <span {...style.attrs(typography.control, styles.wordmark)}>
                                        destack
                                    </span>
                                </a>
                            </span>
                            <nav
                                aria-label="Primary navigation"
                                {...style.attrs(typography.control, styles.navigation)}
                            >
                                {menu.map((destination) => (
                                    <MenuLink
                                        destination={destination}
                                        isActive={active() === destination}
                                    />
                                ))}
                            </nav>

                            {/* keep the theme, search, the community, the product and the install at the row's end */}
                            <div {...style.attrs(styles.tools)}>
                                <span {...style.attrs(styles.wide)}>
                                    <LookMenu />
                                </span>
                                <SitePalette />
                                <SocialLink destination={github} />
                                <SocialLink destination={discord} />
                                <Button
                                    variant="ghost"
                                    aria-label="Open Destack"
                                    xstyle={styles.product}
                                    render={(attributes) => <a {...attributes} href={product} />}
                                >
                                    open
                                    <Icon icon="arrow-up-right" />
                                </Button>
                                <Popover>
                                    <PopoverTrigger
                                        render={(attributes) => (
                                            <Button {...attributes} xstyle={styles.install} />
                                        )}
                                        aria-label="Install Destack"
                                    >
                                        install
                                        <Icon icon="arrow-down" />
                                    </PopoverTrigger>
                                    <PopoverContent
                                        side="bottom"
                                        align="end"
                                        xstyle={styles.installList}
                                    >
                                        <InstallList prompt={agentPrompt} />
                                    </PopoverContent>
                                </Popover>
                                <SheetTrigger
                                    command="show-modal"
                                    render={(attributes) => (
                                        <Button
                                            isIconOnly
                                            {...attributes}
                                            variant="ghost"

                                            xstyle={styles.menuButton}
                                        />
                                    )}
                                    aria-label="Menu"
                                >
                                    <Icon icon="list" xstyle={styles.tool} />
                                </SheetTrigger>
                            </div>
                        </div>
                    </div>
                </div>
                <SheetContent
                    side="right"
                    keepMounted
                    aria-label="Site navigation"
                    showCloseButton={false}
                    xstyle={styles.menu}
                >
                    <div {...style.attrs(styles.menuHeader, touchBar)}>
                        <a
                            href={home.href}
                            {...style.attrs(styles.menuBrand)}
                            onClick={() => setIsMenuOpen(false)}
                        >
                            Destack
                        </a>
                        <span {...style.attrs(styles.menuTools)}>
                            {/* Theme on phones */}
                            <span {...style.attrs(styles.narrow)}>
                                <LookMenu />
                            </span>
                            <SheetClose
                                command="close"
                                render={(attributes) => (
                                    <Button isIconOnly {...attributes} variant="ghost" />
                                )}
                                aria-label="Close menu"
                            >
                                <Icon icon="x" />
                            </SheetClose>
                        </span>
                    </div>
                    <nav
                        aria-label="Site navigation"
                        {...style.attrs(styles.menuLinks)}
                        onClick={(event) => {
                            // close once a destination is followed
                            if (event.target instanceof Element && event.target.closest("a")) {
                                setIsMenuOpen(false);
                            }
                        }}
                    >
                        {/* the pages here on phones, where the bar has no room for them */}
                        {menu.map((destination) => (
                            <a
                                href={destination.href}
                                {...style.attrs(
                                    typography.title,
                                    styles.menuLink,
                                    styles.phone,
                                    active()?.href === destination.href && styles.menuActive,
                                )}
                            >
                                {destination.label}
                                <Icon icon="arrow-right" />
                            </a>
                        ))}

                        {/* the repository and the community */}
                        {socialDestinations.map((destination) => (
                            <a
                                href={destination.href}
                                rel="external noopener noreferrer"
                                target="_blank"
                                {...style.attrs(typography.title, styles.menuLink)}
                            >
                                {destination.label}
                                <Icon icon="arrow-up-right" />
                            </a>
                        ))}

                        {/* open the product here on phones, where the bar gives its cell to the menu */}
                        <a
                            href={product}
                            {...style.attrs(typography.title, styles.menuLink, styles.phone)}
                        >
                            open
                            <Icon icon="arrow-up-right" />
                        </a>

                        {/* the legal pages */}
                        {legalDestinations.map((destination) => (
                            <a
                                href={destination.href}
                                {...style.attrs(typography.control, styles.menuLink, styles.legal)}
                            >
                                {destination.label}
                            </a>
                        ))}
                    </nav>
                </SheetContent>
            </Sheet>
        </header>
    );
}

/** Draw a place off the site as an icon button in the bar, on desktop only. */
function SocialLink(properties: { destination: Destination }) {
    return (
        <a
            href={properties.destination.href}
            aria-label={properties.destination.label}
            title={properties.destination.label}
            rel="external noopener noreferrer"
            target="_blank"
            {...style.attrs(Button.styles({ variant: "ghost", isIconOnly: true }), styles.social)}
        >
            <Icon icon={properties.destination.icon} xstyle={styles.tool} />
        </a>
    );
}

/** Draw one guide word of the running head. */
function MenuLink(properties: { destination: Destination; isActive: boolean }) {
    const destination = properties.destination;

    return (
        <a
            href={destination.href}
            {...style.attrs(styles.link, properties.isActive && styles.active)}
        >
            {destination.label}
        </a>
    );
}

/** The top bar styles. */
const styles = style.create({
    root: {
        color: color.foreground,
        insetBlockStart: 0,
        position: "sticky",
        width: "100%",
        zIndex: 10,
    },
    band: {
        minHeight: measure.bar,
        paddingBlock: measure.gap,
    },
    bar: {
        fontFamily: font.text,
        height: measure.bar,
    },
    // pad the bare mark by a button's inset, so it sits as far from its buttons as they sit apart
    home: {
        alignItems: "center",
        columnGap: "0.5rem",
        display: "flex",
        marginInlineEnd: "0.5rem",
        textDecorationLine: "none",
    },
    wordmark: {
        color: color.foreground,
        fontWeight: weight.semibold,
    },
    mark: {
        blockSize: "1.5rem",
        inlineSize: "1.5rem",
    },
    brand: {
        alignItems: "center",
        color: color.foreground,
        // space the mark and its buttons as the tools at the row's end
        columnGap: "0.25rem",
        display: "flex",
        flexShrink: 0,
    },
    content: {
        alignItems: "center",
        columnGap: { default: "2rem", [media.maxMd]: "1rem" },
        display: "flex",
        gridColumn: "1 / -1",
        minWidth: 0,
        paddingInline: measure.inset,
        position: "relative",
    },
    navigation: {
        alignItems: "baseline",
        color: color.foreground,
        columnGap: "1.75rem",
        display: { default: "flex", [media.maxLg]: "none" },
        insetInlineStart: "50%",
        position: "absolute",
        transform: "translateX(-50%)",
    },
    link: {
        color: {
            default: color.foreground,
            ":hover": { default: null, [media.hover]: swatch.accentSolid },
        },
        textDecorationColor: swatch.accentSolid,
        textDecorationLine: "none",
        textDecorationSkipInk: "none",
        textDecorationThickness: "0.12em",
        textUnderlineOffset: "0.2em",
    },
    active: {
        color: swatch.accentSolid,
        position: "relative",
        // mark the current page with a small body under its name, as the thumb index marks a section
        "::after": {
            backgroundColor: swatch.accentSolid,
            borderRadius: "50%",
            bottom: "-0.5rem",
            content: '""',
            height: "4px",
            left: "50%",
            position: "absolute",
            transform: "translateX(-50%)",
            width: "4px",
        },
    },
    tool: {
        width: "20px",
        height: "20px",
    },
    tools: {
        alignItems: "center",
        columnGap: "0.25rem",
        display: "flex",
        marginInlineStart: "auto",
    },
    install: {
        marginInlineStart: { default: "0.625rem", [media.maxMd]: "0.25rem" },
        whiteSpace: "nowrap",
    },
    installList: {
        width: "auto",
    },
    social: {
        color: color.foreground,
        display: { default: "inline-flex", [media.maxLg]: "none" },
    },
    product: {
        display: { default: "inline-flex", [media.maxLg]: "none" },
    },
    // show a link only on phones, where the bar has no room for it
    phone: {
        display: { default: "none", [media.maxLg]: "flex" },
    },
    // show a tool in the bar, or in the menu on phones
    wide: {
        display: { default: "contents", [media.maxMd]: "none" },
    },
    narrow: {
        display: { default: "none", [media.maxMd]: "contents" },
    },
    menuTools: {
        display: "flex",
        gap: "0.25rem",
    },
    // quiet the legal links below the others
    legal: {
        color: color.mutedForeground,
    },
    menuButton: {
        alignItems: "center",
        backgroundColor: "transparent",
        borderWidth: 0,
        color: color.foreground,
        cursor: "pointer",
        display: "inline-flex",
        height: "2.75rem",
        justifyContent: "center",
        marginInlineEnd: "-0.75rem",
        padding: 0,
        width: "2.75rem",
    },
    menu: {
        backgroundColor: surfaces.ground,
        borderWidth: 0,
        color: color.foreground,
        fontFamily: font.text,
        height: "100dvh",
        inset: 0,
        margin: 0,
        maxHeight: "100dvh",
        maxWidth: "100vw",
        overscrollBehavior: "contain",
        padding: `0 ${measure.inset} 2rem`,
        width: "100vw",
        "::backdrop": { backgroundColor: surfaces.ground },
    },
    menuHeader: {
        alignItems: "center",
        borderBottomColor: color.border,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        display: "flex",
        flexShrink: 0,
        height: measure.bar,
        justifyContent: "space-between",
    },
    menuBrand: {
        alignItems: "center",
        color: color.foreground,
        display: "flex",
        fontWeight: weight.semibold,
        gap: "0.625rem",
    },
    menuLinks: { display: "grid" },
    menuLink: {
        alignItems: "center",
        borderBottomColor: color.border,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        color: {
            default: color.foreground,
            ":hover": { default: null, [media.hover]: swatch.accentSolid },
        },
        display: "flex",
        gap: "1rem",
        justifyContent: "space-between",
        paddingBlock: "1.25rem",
    },
    menuActive: {
        fontWeight: weight.semibold,
    },
});
