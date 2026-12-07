import { measure } from "./measure.stylex";
import { media } from "@destack/style/media.stylex";
import { color, motion, stroke, swatch } from "@destack/theme/tokens.stylex";
import { typeScale } from "./type.stylex";
import * as style from "@destack/style";
import { useEnvironment } from "@destack/view";

import { ink, lattice } from "./lattice.stylex";
import {
    type Destination,
    home,
    isExternal,
    legalDestinations,
    menu,
    socialDestinations,
} from "./navigation";
import { typography } from "./type";

/** End every page with its last entry: the word beside the closing line, then the links. */
export function Footer() {
    // read the year the colophon names
    const environment = useEnvironment();
    const year = new Date(environment.clock.now()).getUTCFullYear();

    return (
        <footer data-component="SiteFooter" {...style.attrs(lattice.span, styles.root)}>
            <div {...style.attrs(styles.grid)}>
                {/* the word and the closing line */}
                <div {...style.attrs(styles.sign)}>
                    <a href={home.href} {...style.attrs(typography.display, styles.word)}>
                        destack
                    </a>
                    <p {...style.attrs(styles.closing)}>to program the universe</p>
                </div>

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

                {/* the maker and the licence, under a rule */}
                <p {...style.attrs(styles.colophon)}>
                    © {year} Symbol Industries · open source under Apache 2.0
                </p>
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
        columnGap: "4rem",
        display: "grid",
        gridColumn: "1 / -1",
        gridTemplateAreas: {
            default: `"sign links" "colophon colophon"`,
            [media.maxLg]: `"sign" "links" "colophon"`,
        },
        gridTemplateColumns: {
            default: "minmax(0, 1fr) auto",
            [media.maxLg]: "minmax(0, 1fr)",
        },
        paddingBlock: { default: "4rem 2rem", [media.maxLg]: "2.5rem 1.5rem" },
        paddingInline: { default: "4rem", [media.maxLg]: measure.inset },
        rowGap: { default: "4rem", [media.maxLg]: "2.5rem" },
    },
    sign: {
        alignContent: "start",
        display: "grid",
        gridArea: "sign",
        rowGap: "0.5rem",
    },
    word: {
        color: swatch.accentSolid,
        fontSize: { default: typeScale.display, [media.maxLg]: typeScale.headword },
        lineHeight: 1,
        textDecorationLine: "none",
    },
    closing: {
        color: ink.quiet,
        fontSize: typeScale.body,
        margin: 0,
    },
    columns: {
        columnGap: "4rem",
        display: "grid",
        gridArea: "links",
        gridTemplateColumns: "repeat(3, auto)",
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
    colophon: {
        borderBlockStartColor: color.border,
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: stroke.border,
        color: ink.quiet,
        fontSize: typeScale.small,
        gridArea: "colophon",
        margin: 0,
        paddingBlockStart: "1.5rem",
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
