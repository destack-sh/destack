import { media } from "@destack/style/media.stylex";
import { color, font } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { createMemo, type JSX, Loading, useLocale } from "@destack/view";
import { defineMetadata, Metadata } from "@destack/view/document";

import { brand } from "../brand";
import { origin, tagline } from "../content/site";
import Actions from "../islands/actions";
import PromptIsland from "../islands/prompt";
import TopBarIsland from "../islands/topbar";
import { type Message, t } from "@destack/locale";
import { ink } from "./lattice.stylex";
import { measure } from "./measure.stylex";
import { typography } from "./type";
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

/** The pages the footer links: the essay, then the legal pages. */
const FOOTER: readonly { readonly href: string; readonly label: Message }[] = [
    { href: "/blog/introducing-destack/", label: t.context("title")`why destack` },
    { href: "/legal/privacy/", label: t.context("title")`privacy` },
    { href: "/legal/terms/", label: t.context("title")`terms` },
];

/** Lay out every page in the site frame over the sky as it stands now, which fills the screen. */
export function Layout(properties: { readonly children: JSX.Element }) {
    // follow the sky over the viewer's time zone
    const locale = useLocale();
    const sky = createMemo(() => Sky.of(locale().timeZone));

    return (
        <Metadata {...metadata}>
            <div {...style.attrs(styles.root)}>
                {/* paint the sky behind the whole page, the same sky the visitor's clock shows */}
                <Backdrop painter={sky().plate} xstyle={[Sky.ground, styles.sky]} />
                <Actions />
                <TopBarIsland />
                {/* lay the page's sections on the sky */}
                <main {...style.attrs(styles.main)}>
                    <Loading fallback={null}>{properties.children}</Loading>
                </main>
                <Footer />
            </div>
        </Metadata>
    );
}

/** Link the essay and the legal pages under every page. */
function Footer() {
    const locale = useLocale();

    return (
        <footer {...style.attrs(typography.label, styles.footer)}>
            {/* prompt, in the bar on a wider screen */}
            <div {...style.attrs(styles.prompt)}>
                <PromptIsland />
            </div>

            {/* pages */}
            {FOOTER.map(({ href, label }) => (
                <a href={href} {...style.attrs(styles.link)}>
                    {locale().render(label)}
                </a>
            ))}
        </footer>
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
    footer: {
        display: "flex",
        flexWrap: "wrap",
        columnGap: "1.5rem",
        rowGap: "1.25rem",
        justifyContent: "center",
        paddingBlock: "1.25rem",
    },
    prompt: {
        display: { default: "none", [media.maxMd]: "flex" },
        inlineSize: "100%",
        justifyContent: "center",
    },
    link: { color: ink.quiet },
    main: {
        display: "flex",
        flexDirection: "column",
        // fill the screen below the bar on short pages
        minHeight: `calc(100svh - 2 * ${measure.bar})`,
        minWidth: 0,
    },
});
