import { measure } from "../layout/measure.stylex";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, font, stroke, weight, swatch } from "@destack/theme/tokens.stylex";

import { httpStatus, useLocale } from "@destack/view";
import { ViewState } from "@destack/view/declare";
import * as style from "@destack/style";
import { Metadata } from "@destack/view/document";

import { lattice } from "../layout/lattice.stylex";
import { typeScale, tracking } from "../layout/type.stylex";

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

            <section {...style.attrs(lattice.frame, lattice.ruleBottom, styles.page)}>
                <p {...style.attrs(lattice.ruleRight, styles.label)}>{properties.label}</p>
                <div {...style.attrs(styles.message)}>
                    <h1 {...style.attrs(styles.title)}>{properties.title}</h1>
                    <a {...style.attrs(text.sm, styles.action)} href={properties.backHref}>
                        ← {properties.backLabel}
                    </a>
                </div>
            </section>
        </>
    );
}

/** Render the page for a route the site has none for, in the words of the not-found state. */
export function Missing() {
    const locale = useLocale();
    const described = ViewState.describe("not-found");

    return (
        <MissingPage
            backHref="/"
            backLabel="back to destack"
            description={locale.render(described.description)}
            label="404"
            title={locale.render(described.title)}
        />
    );
}

/** The missing page styles. */
const styles = style.create({
    page: {
        flexGrow: 1,
        gridTemplateRows: "1fr",
        minHeight: `calc(${measure.column} * 3)`,
    },
    label: {
        color: color.mutedForeground,
        fontFamily: font.code,
        fontSize: typeScale.label,
        gridColumn: { default: "1 / span 3", [media.maxMd]: "1 / -1" },
        letterSpacing: tracking.label,
        margin: 0,
        padding: measure.inset,
        textTransform: "uppercase",
        borderRightWidth: { default: stroke.border, [media.maxMd]: 0 },
    },
    message: {
        alignContent: "end",
        display: "grid",
        gap: "1.25rem",
        gridColumn: { default: "4 / span 9", [media.maxMd]: "1 / -1" },
        padding: measure.inset,
    },
    title: {
        fontFamily: font.text,
        fontSize: typeScale.display,
        fontWeight: weight.medium,
        letterSpacing: tracking.display,
        lineHeight: 1.08,
        margin: 0,
    },
    action: {
        color: {
            default: color.foreground,
            ":hover": { default: null, [media.hover]: swatch.accentSolid },
        },
        fontWeight: weight.semibold,
        width: "max-content",
    },
});
