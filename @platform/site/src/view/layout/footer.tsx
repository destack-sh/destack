import { measure } from "./measure.stylex";
import { media } from "@destack/style/media.stylex";
import { color, motion } from "@destack/theme/tokens.stylex";
import { typeScale } from "./type.stylex";
import * as style from "@destack/style";

import { ink, lattice } from "./lattice.stylex";
import {
    type Destination,
    isExternal,
    legalDestinations,
    menu,
    socialDestinations,
} from "./navigation";

/** End every page with the site's links, centred. */
export function Footer() {
    return (
        <footer data-component="SiteFooter" {...style.attrs(lattice.span, styles.root)}>
            <div {...style.attrs(styles.grid)}>
                {/* the site's links */}
                <div {...style.attrs(styles.columns)}>
                    {columns.map(([title, destinations]) => (
                        <nav aria-label={title} {...style.attrs(styles.column)}>
                            <h2 {...style.attrs(styles.heading)}>{title}</h2>
                            {destinations.map((destination) => (
                                <FooterLink destination={destination} />
                            ))}
                        </nav>
                    ))}
                </div>
            </div>
        </footer>
    );
}

/** The footer's columns of links: the site's menu, the community and the legal pages. */
const columns: readonly (readonly [
    title: string,
    destinations: readonly Pick<Destination, "href" | "label">[],
])[] = [
    ["site", menu],
    ["community", socialDestinations],
    ["legal", legalDestinations],
];

/** Draw one footer destination: a link on or off the site. */
function FooterLink(properties: { destination: Pick<Destination, "href" | "label"> }) {
    const destination = properties.destination;

    return (
        <a
            href={destination.href}
            {...(isExternal(destination)
                ? { rel: "external noopener noreferrer", target: "_blank" }
                : {})}
            {...style.attrs(styles.link)}
        >
            {destination.label}
        </a>
    );
}

/** The footer styles. */
const styles = style.create({
    root: {
        marginBlockEnd: measure.gap,
    },
    grid: {
        boxSizing: "border-box",
        gridColumn: "1 / -1",
        paddingBlock: { default: "5rem", [media.maxLg]: "3rem" },
        paddingInline: { default: "4rem", [media.maxLg]: measure.inset },
    },
    columns: {
        columnGap: "4rem",
        display: "grid",
        gridTemplateColumns: "repeat(3, auto)",
        justifyContent: "center",
        rowGap: "2rem",
    },
    column: {
        alignContent: "start",
        display: "grid",
        justifyItems: "start",
        rowGap: "0.75rem",
    },
    heading: {
        color: color.foreground,
        fontSize: typeScale.small,
        fontWeight: 600,
        margin: 0,
        marginBlockEnd: "0.25rem",
    },
    link: {
        color: {
            default: ink.quiet,
            ":hover": { default: null, [media.hover]: color.foreground },
        },
        fontSize: typeScale.body,
        textDecorationLine: "none",
        transitionDuration: motion.durationShort,
        transitionProperty: "color",
        transitionTimingFunction: motion.easingStandard,
    },
});
