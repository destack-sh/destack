import { color, font } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { createMemo, type JSX, Loading, useLocale, useLocation } from "@destack/view";
import { defineMetadata, Metadata } from "@destack/view/document";

import { brand } from "../brand";
import { origin, tagline } from "../content/site";
import Actions from "../islands/actions";
import TopBarIsland from "../islands/topbar";
import { site } from "../view";
import { Footer } from "./footer";
import { Interval } from "./sheet";
import { measure } from "./measure.stylex";
import { Backdrop } from "@destack/ui/backdrop";
import { Sky } from "@destack/ui/sky";

/** The metadata every page starts from: the site's name, origin, preview and icons. */
const metadata = defineMetadata({
    metadataBase: origin,
    title: { template: "%s | Destack", default: "Destack" },
    description: tagline,
    applicationName: "Destack",
    openGraph: { type: "website", siteName: "Destack", images: [brand.banner] },
    twitter: { card: "summary_large_image" },
    icons: {
        icon: [
            { url: brand.favicon, type: "image/svg+xml" },
            { url: brand.favicon32, type: "image/png", sizes: "32x32" },
        ],
        apple: brand.icon180,
    },
    manifest: "/manifest.webmanifest",
});

/** Lay out every page in the site frame over the sky as it stands now, which fills the screen. */
export function Layout(properties: { readonly children: JSX.Element }) {
    // follow the path the page renders at, and the sky over the viewer's time zone
    const [location] = useLocation(site);
    const locale = useLocale();
    const sky = createMemo(() => Sky.of(locale().timeZone));

    return (
        <Metadata {...metadata}>
            <div {...style.attrs(styles.root)}>
                {/* paint the sky behind the whole page, the same sky the visitor's clock shows */}
                <Backdrop painter={sky().plate} xstyle={[Sky.ground, styles.sky]} />
                <Actions />
                <TopBarIsland path={location().path} />
                {/* lay the page's sections on the sky, then the footer's */}
                <main {...style.attrs(styles.main)}>
                    <Loading>{properties.children}</Loading>
                </main>
                <Interval />
                <Footer />
            </div>
        </Metadata>
    );
}

/** The site frame styles. */
const styles = style.create({
    root: {
        color: color.foreground,
        display: "grid",
        fontFamily: font.text,
        gridTemplateRows: "auto minmax(0, 1fr) auto",
        isolation: "isolate",
        minHeight: "100svh",
        overflow: "clip",
        position: "relative",
    },
    sky: {
        height: "100lvh",
        inset: 0,
        position: "fixed",
        width: "100vw",
        zIndex: -1,
    },
    main: {
        display: "flex",
        flexDirection: "column",
        // start the footer near the end of the first screen on short pages
        minHeight: `calc(100svh - 2 * ${measure.bar})`,
        minWidth: 0,
    },
});
