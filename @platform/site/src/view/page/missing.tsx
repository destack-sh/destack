import { measure } from "../layout/measure.stylex";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, weight, swatch } from "@destack/theme/tokens.stylex";

import { httpStatus, useLocale } from "@destack/view";
import { ViewState } from "@destack/view/declare";
import * as style from "@destack/style";
import { Metadata } from "@destack/view/document";

import { lattice } from "../layout/lattice.stylex";
import { menu } from "../layout/navigation";
import { typography } from "../layout/type";
import { typeScale } from "../layout/type.stylex";
import { surfaces } from "@destack/theme/surface.stylex";

/** Properties for a missing page notice. */
type MissingPageProperties = {
    /** The destination offered after the missing route. */
    backHref: string;

    /** The visible recovery link. */
    backLabel: string;

    /** The metadata description. */
    description: string;

    /** The compact missing-resource label. */
    label: string;

    /** The visible page title. */
    title: string;
};

/** Render a consistent not-found response inside the site shell. */
export function MissingPage(properties: MissingPageProperties) {
    httpStatus(404);

    return (
        <>
            <Metadata title="404" description={properties.description} robots={{ index: false }} />

            <section {...style.attrs(lattice.span, styles.page)}>
                <div {...style.attrs(styles.body)}>
                    {/* the status, large, then what happened */}
                    <p aria-hidden="true" {...style.attrs(typography.display, styles.code)}>
                        {properties.label}
                    </p>
                    <h1 {...style.attrs(typography.display, styles.title)}>{properties.title}</h1>
                    <p {...style.attrs(styles.description)}>{properties.description}</p>

                    {/* the way back, then the site's other places */}
                    <nav aria-label="places" {...style.attrs(styles.links)}>
                        <a
                            href={properties.backHref}
                            {...style.attrs(text.sm, styles.link, styles.primary)}
                        >
                            ← {properties.backLabel}
                        </a>
                        {menu.map((destination) => (
                            <a href={destination.href} {...style.attrs(text.sm, styles.link)}>
                                {destination.label}
                            </a>
                        ))}
                    </nav>
                </div>
            </section>
        </>
    );
}

/** Render the page for a route the site has none for, in the words of the not-found state. */
export default function Missing() {
    const locale = useLocale();
    const described = ViewState.describe("not-found");

    return (
        <MissingPage
            backHref="/"
            backLabel="back to destack"
            description={locale().render(described.description)}
            label="404"
            title={locale().render(described.title)}
        />
    );
}

/** The missing page styles. */
const styles = style.create({
    page: {
        alignContent: "center",
        flexGrow: 1,
        minHeight: "70svh",
        paddingBlock: measure.inset,
    },
    body: {
        display: "grid",
        gridColumn: "1 / -1",
        justifyItems: "center",
        rowGap: "1rem",
        textAlign: "center",
    },
    code: {
        color: swatch.accentSolid,
        fontSize: "clamp(7rem, 24vw, 16rem)",
        letterSpacing: "-0.04em",
        lineHeight: 0.8,
        margin: 0,
    },
    title: {
        margin: 0,
    },
    description: {
        color: color.mutedForeground,
        fontSize: typeScale.body,
        margin: 0,
        maxWidth: "36ch",
    },
    links: {
        display: "flex",
        flexWrap: "wrap",
        gap: "0.5rem",
        justifyContent: "center",
        marginBlockStart: "1rem",
    },
    link: {
        backgroundColor: {
            default: `color-mix(in srgb, ${surfaces.ground} 70%, transparent)`,
            ":hover": { default: null, [media.hover]: surfaces.ground },
        },
        borderRadius: "999px",
        color: color.foreground,
        fontWeight: weight.semibold,
        paddingBlock: "0.5rem",
        paddingInline: "1rem",
        textDecorationLine: "none",
    },
    primary: {
        backgroundColor: swatch.accentSolid,
        color: swatch.accentLabel,
    },
});
