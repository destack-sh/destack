import { measure } from "../layout/measure.stylex";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, weight, swatch } from "@destack/theme/tokens.stylex";

import { httpStatus, useLocale } from "@destack/view";
import { ViewState } from "@destack/view/declare";
import * as style from "@destack/style";
import { Metadata } from "@destack/view/document";

import { lattice } from "../layout/lattice.stylex";
import { TrafficLights } from "../layout/window";
import { typography } from "../layout/type";
import { typeScale } from "../layout/type.stylex";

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
                <div {...style.attrs(lattice.card, styles.window)}>
                    {/* the window's bar, titled with what is missing */}
                    <div {...style.attrs(styles.bar)}>
                        <TrafficLights />
                        <p {...style.attrs(styles.label)}>{properties.label}</p>
                    </div>

                    {/* the notice and the way back */}
                    <div {...style.attrs(styles.message)}>
                        <h1 {...style.attrs(typography.display, styles.title)}>
                            {properties.title}
                        </h1>
                        <a {...style.attrs(text.sm, styles.action)} href={properties.backHref}>
                            ← {properties.backLabel}
                        </a>
                    </div>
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
            description={locale.render(described.description)}
            label="404"
            title={locale.render(described.title)}
        />
    );
}

/** The missing page styles. */
const styles = style.create({
    page: {
        alignContent: "start",
        flexGrow: 1,
        paddingBlockEnd: measure.inset,
    },
    window: {
        display: "grid",
        gridColumn: { default: "3 / span 8", [media.maxLg]: "1 / -1" },
        gridTemplateRows: "auto 1fr",
        minHeight: `calc(${measure.column} * 3)`,
    },
    bar: {
        alignItems: "center",
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
        height: measure.bar,
        paddingInline: "1rem",
    },
    label: {
        color: color.mutedForeground,
        fontSize: typeScale.small,
        margin: 0,
    },
    message: {
        alignContent: "end",
        display: "grid",
        gap: "1.25rem",
        padding: measure.inset,
    },
    title: {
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
