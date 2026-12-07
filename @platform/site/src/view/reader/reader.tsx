import { media } from "@destack/style/media.stylex";
import { measure } from "../layout/measure.stylex";
import { color, font } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import type { JSX } from "@destack/view";
import Contents from "../islands/contents";
import ReaderBehavior from "../islands/reader";
import Source from "../islands/source";
import type { BrowserEnvironment } from "@destack/environment/browser";
import * as style from "@destack/style";

import type { PageFormats } from "../content/source";
import { TrafficLights } from "../layout/window";
import { lattice } from "../layout/lattice.stylex";
import { publicationStyles } from "./publication.stylex";
import { requestFrame } from "@destack/view/primitives/raf";

/** Properties for the shared reading frame. */
type ReaderProperties = {
    /** The rendered article. */
    children: JSX.Element;

    /** The publication treatment applied to the reader. */
    publication: "journal" | "manual";

    /** The collection navigation shown beside the article. */
    navigation: () => JSX.Element;

    /** The current location rendered in the article toolbar. */
    location: () => JSX.Element;

    /** The portable source files for the current page. */
    source: PageFormats;

    /** The adjacent page links shown below the article. */
    pagination?: () => JSX.Element;
};

/** Properties for one responsive reader toolbar. */
type ReaderToolbarProperties = {
    /** The current location rendered in the article toolbar. */
    location: () => JSX.Element;

    /** The collection navigation shown beside the article. */
    navigation: () => JSX.Element;

    /** The portable source files for the current page. */
    source: PageFormats;
};

/** Render the common blog and documentation reading frame. */
export function Reader(properties: ReaderProperties) {
    return (
        <div
            {...style.attrs(lattice.span, publicationStyles.layout)}
            data-publication={properties.publication}
        >
            <ReaderBehavior />
            <aside {...style.attrs(text.sm, publicationStyles.sidebar)}>
                <div {...style.attrs(publicationStyles.sidebarContent)}>
                    {properties.navigation()}
                </div>
            </aside>

            <article
                {...style.attrs(lattice.card, publicationStyles.article)}
                data-markdown-route={properties.source.markdownRoute}
                data-page-source
                data-text-route={properties.source.textRoute}
            >
                <ReaderToolbar
                    location={properties.location}
                    navigation={properties.navigation}
                    source={properties.source}
                />

                <div {...style.attrs(publicationStyles.body)}>{properties.children}</div>
                {properties.pagination?.()}
            </article>
        </div>
    );
}

/** Render one toolbar at its responsive DOM position. */
function ReaderToolbar(properties: ReaderToolbarProperties) {
    return (
        <header {...style.attrs(text.sm, styles.toolbar)}>
            {/* the window's lights, and the contents on narrow screens */}
            <div {...style.attrs(styles.start)}>
                <span {...style.attrs(styles.lights)}>
                    <TrafficLights />
                </span>
                <Contents>{properties.navigation()}</Contents>
            </div>

            {/* the page's place, as the window's title */}
            <div {...style.attrs(styles.location)}>{properties.location()}</div>

            {/* the page's sources */}
            <div {...style.attrs(styles.tools)}>
                <Source source={properties.source} />
            </div>
        </header>
    );
}

/** Scroll to the heading the URL names once layout settles, on the display's next frame. */
export function scrollAfterLayout(environment: Pick<BrowserEnvironment, "display" | "navigation">) {
    requestFrame(() => scrollToHeading(environment.navigation), environment.display);
}

/** Scroll to the heading the URL names. */
function scrollToHeading(navigation: BrowserEnvironment["navigation"]) {
    // read the heading from the address, none without a fragment
    const { hash } = new URL(navigation.currentEntry.url);
    const identifier = decodeURIComponent(hash.slice(1));
    if (identifier === "") {
        return;
    }

    // scroll it to the top
    document.getElementById(identifier)?.scrollIntoView({ block: "start" });
}

/** Shared reader styles. */
const styles = style.create({
    toolbar: {
        alignItems: "center",
        color: color.foreground,
        columnGap: "0.75rem",
        display: "grid",
        fontFamily: font.text,
        gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
        height: measure.bar,
        paddingInline: "1rem",
    },
    start: {
        alignItems: "center",
        alignSelf: "stretch",
        display: "flex",
        gap: "0.75rem",
    },
    lights: {
        alignSelf: "stretch",
        display: { default: "flex", [media.maxMd]: "none" },
    },
    location: {
        color: color.mutedForeground,
        minWidth: 0,
        overflow: "hidden",
    },
    tools: {
        display: "flex",
        justifyContent: "end",
    },
});
