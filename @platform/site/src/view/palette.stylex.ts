import * as style from "@destack/style";

/** The inks of the site's figures and effects, the same in both appearances unless marked. */
export const palette = style.defineConsts({
    /** The deeper brand orange, legible on white. */
    ember: "#e9581a",
    /** The white every app tile's glyph draws in on the sky. */
    tileGlyph: "#ffffff",
    /** The sky of the brand's icon as every app tile's field, lit at the top. */
    skyField: "linear-gradient(180deg, #24506a 0%, #143349 50%, #0a1c2b 100%)",
    /** The deep teal ink figures draw lines and text in. */
    ink: "#2b2742",
    /** The cream of owned plates and of drawings on dark fields. */
    cream: "#f6eedf",
    /** The night field behind dark drawings. */
    night: "#18172b",
    /** Your own colour. */
    teal: "#2f7d8c",
    /** The white ground vendor logos sit on, as their marks expect. */
    logoGround: "#ffffff",
    /** The close button of a window's title bar. */
    windowClose: "#ff5f57",
    /** The minimize button of a window's title bar. */
    windowMinimize: "#febc2e",
    /** The zoom button of a window's title bar. */
    windowZoom: "#28c840",
});
