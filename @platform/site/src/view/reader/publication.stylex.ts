import { ink } from "../layout/lattice.stylex";
import { measure } from "../layout/measure.stylex";
import { media } from "@destack/style/media.stylex";
import { color, font, weight, swatch } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";

/** The site's reading size, 17px, a step above the theme's 16px body for long articles. */
const READING_SIZE = "1.0625rem";

/** The leading of the site's articles. */
const READING_LEADING = 1.7;

/** The tablet widths, where the article window sits inset on the sky, edge to edge below them. */
const TABLET = "@media (48rem <= width < 64rem)";

/** Where the contents stick while the article scrolls: under the top bar and its sky. */
const STICKY_TOP = `calc(${measure.bar} + 2 * ${measure.gap})`;

/** Shared layout and navigation styles for articles, chapters, and directories. */
export const publicationStyles = style.create({
    layout: {
        alignContent: "start",
        flexGrow: 1,
        fontFamily: font.text,
        paddingBlockEnd: measure.inset,
    },
    sidebar: {
        gridColumn: "1 / span 2",
        display: { default: null, [media.maxLg]: "none" },
    },
    sidebarContent: {
        maxHeight: `calc(100svh - ${STICKY_TOP})`,
        overflowY: "auto",
        overscrollBehaviorY: "contain",
        position: "sticky",
        scrollbarWidth: "thin",
        top: STICKY_TOP,
    },
    article: {
        alignContent: "start",
        color: color.foreground,
        display: "grid",
        gridColumn: { default: "3 / span 8", [media.maxLg]: "1 / -1" },
        marginInline: { default: 0, [TABLET]: measure.inset },
        minWidth: 0,
    },
    body: {
        display: "grid",
        justifySelf: "center",
        maxWidth: `calc(44rem + ${measure.inset} * 2)`,
        minWidth: 0,
        width: "100%",
        paddingBottom: "4rem",
        paddingInline: measure.inset,
    },
    reading: {
        fontSize: READING_SIZE,
        lineHeight: READING_LEADING,
    },
    prose: {
        maxInlineSize: "none",
        paddingTop: "1.25rem",
    },
    intro: {
        maxInlineSize: "none",
        paddingBottom: "1.5rem",
    },
    outline: {
        color: color.foreground,
    },
    context: {
        alignItems: "center",
        display: "flex",
        gap: "1rem",
        height: measure.bar,
        justifyContent: "space-between",
        paddingInline: measure.inset,
    },
    contextTitle: {
        color: {
            default: color.foreground,
            ":hover": { default: null, [media.hover]: swatch.accentSolid },
        },
        fontWeight: weight.semibold,
    },
    contextBack: {
        color: {
            default: ink.quiet,
            ":hover": { default: null, [media.hover]: swatch.accentSolid },
        },
    },
    collectionList: {
        display: "grid",
        listStyle: "none",
        margin: 0,
        paddingBlock: "1rem",
        paddingInline: measure.inset,
    },
    collectionLink: {
        color: {
            default: ink.quiet,
            ":hover": { default: null, [media.hover]: swatch.accentSolid },
        },
        display: "block",
        lineHeight: 1.3,
        paddingBlock: "0.25rem",
    },
    active: {
        color: color.foreground,
        fontWeight: weight.semibold,
    },
    pagination: {
        alignItems: "center",
        display: "flex",
        flexWrap: "wrap",
        fontWeight: weight.semibold,
        rowGap: "1rem",
        columnGap: "2rem",
        justifyContent: "space-between",
        minHeight: measure.column,
        paddingInline: measure.inset,
    },
    paginationLink: {
        color: {
            default: color.foreground,
            ":hover": { default: null, [media.hover]: swatch.accentSolid },
        },
    },
});
