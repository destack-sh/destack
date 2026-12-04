import { measure } from "./measure.stylex";
import { media } from "@destack/style/media.stylex";
import { color, font, stroke, weight, swatch } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";

import { brand } from "@destack/theme/brand.stylex";
import { Canvas } from "@destack/ui/canvas";
import { Sky } from "@destack/ui/sky";
import { clearCells } from "../effect/sky";
import { tagline } from "../content/site";
import { Entry, type Form } from "../home/entry/entry";
import { lattice, rule } from "./lattice.stylex";
import InstallIsland from "../islands/install";
import {
    type Destination,
    isExternal,
    legalDestinations,
    menu,
    socialDestinations,
} from "./navigation";
import { typeScale } from "./type.stylex";

/** The verb the footer closes on, in the sense of the whole universe. */
const closing: Form = {
    syllables: ["de", "stack"],
    pronunciation: "dee-stack",
    partOfSpeech: "verb",
    sense: { definition: "to program the universe", highlight: [], sentence: tagline },
};

/** Close every page with a colophon on the night, ending on the sky over Zurich. */
export function Footer() {
    return (
        <footer data-component="SiteFooter" {...style.attrs(styles.root, clearCells)}>
            {/* mark the rails where the footer's top edge meets them */}
            <span aria-hidden="true" {...style.attrs(lattice.crossings, lattice.crossingsTop)} />
            <div {...style.attrs(styles.band)}>
                <div {...style.attrs(lattice.frame, styles.colophon)}>
                    {/* the verb's dictionary entry, as each section heads with one */}
                    <Entry form={closing} anchor={null} />

                    {/* the link columns and the ways to install */}
                    {columns.map(([title, destinations], index) => (
                        <nav
                            aria-label={title}
                            {...style.attrs(
                                styles.cell,
                                styles.column,
                                index === 0 && styles.firstColumn,
                                index === columns.length - 1 && styles.lastColumn,
                            )}
                        >
                            <h2 {...style.attrs(styles.heading)}>{title}</h2>
                            {destinations.map((destination) => (
                                <FooterLink destination={destination} />
                            ))}
                        </nav>
                    ))}
                    <div {...style.attrs(styles.cell, styles.column, styles.install)}>
                        <h2 {...style.attrs(styles.heading)}>Install</h2>
                        <InstallIsland />
                    </div>

                    {/* close on the sky as it stands now */}
                    <Canvas painter={Sky.zurich.plate} xstyle={[Sky.ground, styles.sky]} />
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
    ["Site", menu],
    ["Community", socialDestinations],
    ["Legal", legalDestinations],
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
        position: "relative",
        width: "100%",
        zIndex: 1,
        backgroundColor: brand.space,
        colorScheme: "dark",
    },
    band: {
        minHeight: measure.bar,
    },
    colophon: {
        color: color.foreground,
        containerType: "inline-size",
        fontFamily: font.text,
        paddingBlockStart: "2.5rem",
    },
    cell: {
        alignContent: "start",
        display: "grid",
        minWidth: 0,
        paddingBlock: { default: "3rem", [media.maxMd]: "2rem" },
        paddingInline: measure.inset,
        rowGap: "0.75rem",
    },
    column: {
        // band the column's top, and rule its left where a column stands beside it
        backgroundImage: rule.band,
        backgroundPosition: "left top",
        backgroundRepeat: "no-repeat",
        backgroundSize: `100% ${rule.bandHeight}`,
        borderLeftColor: rule.color,
        borderLeftStyle: "solid",
        borderLeftWidth: stroke.border,
        gridColumn: "span 2",
        justifyItems: "start",
        paddingBlock: { default: "2.5rem 3.5rem", [media.maxMd]: "2rem" },
    },
    firstColumn: {
        borderLeftWidth: 0,
    },
    lastColumn: {
        borderLeftWidth: { default: stroke.border, [media.maxMd]: 0 },
        gridColumn: { default: "span 2", [media.maxMd]: "1 / -1" },
    },
    install: {
        gridColumn: { default: "span 6", [media.maxMd]: "1 / -1" },
        justifyItems: "stretch",
    },
    heading: {
        color: `color-mix(in srgb, ${color.foreground} 55%, transparent)`,
        fontSize: typeScale.label,
        fontWeight: weight.regular,
        margin: 0,
        marginBlockEnd: "0.25rem",
    },
    link: {
        color: {
            default: color.foreground,
            ":hover": { default: null, [media.hover]: swatch.accentSolid },
        },
        fontSize: typeScale.body,
        textDecorationLine: "none",
    },
    sky: {
        gridColumn: "1 / -1",
        blockSize: { default: "18rem", [media.maxMd]: "12rem" },
    },
});
