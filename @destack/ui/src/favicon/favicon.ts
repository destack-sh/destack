import type { IconName } from "@destack/icon";
import type { IconLibrary } from "@destack/icon/library";
import { present } from "@destack/schema";
import type { SwatchName } from "@destack/style";
import { type Display, type Theme, TOKENS } from "@destack/theme";

/** The side of a favicon's drawing, as the 32 pixel icon browsers ask for on dense screens. */
const FAVICON_SIDE = 32;

/** The glyph's side: 12 of the 16 pixels a browser's tab shows. */
const FAVICON_GLYPH = 24;

/** The glyph's stroke on its 24 unit grid: 1.25 pixels at 16, above one device pixel. */
const FAVICON_STROKE = 2.5;

/** The radius of the dot that marks something unread, in the tile's top right corner. */
const DOT_RADIUS = 5;

/** The width of the ring that sets the dot apart from a tile of its own hue. */
const DOT_RING = 2;

/** The variable of the rail tile's side. */
const SIDE = TOKENS.entry(["size", "3"]).variable;

/** The variable of the rail tile's corner radius. */
const CORNER = TOKENS.entry(["radius", "5"]).variable;

/** The colors of a tile in one scheme. */
interface FaviconColors {
    /** The tile's fill. */
    readonly tile: string;
    /** The glyph's stroke, and the dot's ring. */
    readonly glyph: string;
    /** The dot's fill, the inbox's own. */
    readonly dot: string;
}

/** What a favicon shows. */
export interface FaviconDrawing {
    /** The icon on the tile: a catalog name, or a package's own drawing. */
    readonly icon: IconName;
    /** The swatch the tile fills with. */
    readonly color: SwatchName;
    /** Whether a dot marks something unread. */
    readonly isMarked: boolean;
}

/** A page's favicon: an icon on a tile, as the rail draws apps, in the browser's scheme. */
export const Favicon = {
    /** Draw a favicon as an SVG document's data address, in a theme for a display. */
    async address(
        drawing: FaviconDrawing,
        library: IconLibrary,
        theme: Theme,
        display: Display,
    ): Promise<string> {
        // read the icon as a nested drawing, centred on a tile rounded as the rail's
        const corner = radiusOf(theme, display);
        const glyph = await glyphOf(drawing.icon, FAVICON_GLYPH, library);

        // read the tile's colors in each scheme, switched by the browser's
        const light = colorsOf(drawing.color, "light", theme, display);
        const dark = colorsOf(drawing.color, "dark", theme, display);
        const style = [
            `.tile{fill:${light.tile}}.glyph{color:${light.glyph}}.dot{fill:${light.dot}}`,
            `@media (prefers-color-scheme:dark){.tile{fill:${dark.tile}}.glyph{color:${dark.glyph}}.dot{fill:${dark.dot}}}`,
        ].join("");

        // draw the tile, the glyph, and the dot for something unread
        const dot = drawing.isMarked
            ? `<circle class="glyph dot" cx="${String(FAVICON_SIDE - DOT_RADIUS - DOT_RING / 2)}" cy="${String(DOT_RADIUS + DOT_RING / 2)}" r="${String(DOT_RADIUS)}" stroke="currentColor" stroke-width="${String(DOT_RING)}"/>`
            : "";
        const svg = [
            `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(FAVICON_SIDE)} ${String(FAVICON_SIDE)}">`,
            `<style>${style}</style>`,
            `<rect class="tile" width="${String(FAVICON_SIDE)}" height="${String(FAVICON_SIDE)}" rx="${String(corner)}"/>`,
            `<g class="glyph" fill="none" stroke="currentColor" stroke-width="${String(FAVICON_STROKE)}" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>`,
            dot,
            "</svg>",
        ].join("");

        return `data:image/svg+xml,${encodeURIComponent(svg)}`;
    },
};

/** Read an icon as an SVG element on the tile, centred at the glyph's side. */
async function glyphOf(name: IconName, side: number, library: IconLibrary): Promise<string> {
    // place it in the tile's middle
    const offset = String((FAVICON_SIDE - side) / 2);
    const frame = `<svg x="${offset}" y="${offset}" width="${String(side)}" height="${String(side)}" viewBox="0 0 24 24"`;

    // read a package's own drawing as declared
    if (typeof name !== "string") {
        return `${frame}>${library.get(name).body}</svg>`;
    }
    // read a catalog icon from its sheet, its symbol turned into the frame
    else {
        await library.load(name);

        return library
            .symbol(name)
            .replace(/^<symbol id="[^"]*" viewBox="[^"]*"/u, frame)
            .replace(/<\/symbol>$/u, "</svg>");
    }
}

/** Read the rail tile's corner radius in a theme, scaled to the favicon's side. */
function radiusOf(theme: Theme, display: Display): number {
    // read the tile's side and corner in pixels
    const variables = theme.variables(display);
    const side = Number.parseFloat(present(variables[SIDE], `the theme's '${SIDE}'`));
    const corner = Number.parseFloat(present(variables[CORNER], `the theme's '${CORNER}'`));

    return Math.min(corner, side / 2) * (FAVICON_SIDE / side);
}

/** Read a swatch's tile colors in a scheme, and the dot's in the person's accent. */
function colorsOf(
    color: SwatchName,
    scheme: "light" | "dark",
    theme: Theme,
    display: Display,
): FaviconColors {
    // resolve the neutral colors under the accent, at the person's contrast
    const level = display.contrast === "more" ? 1 : 0;
    const neutral = theme.resolve(scheme, level, display.accent ?? undefined);
    const dot = neutral.color("solid");

    // fill the ink and the paper each with the other
    if (color === "foreground") {
        return { tile: neutral.color("foreground"), glyph: neutral.color("background"), dot };
    } else if (color === "background") {
        return { tile: neutral.color("background"), glyph: neutral.color("foreground"), dot };
    }
    // take any other from its hue
    else {
        const hue = theme.resolve(scheme, level, color);

        return { tile: hue.color("solid"), glyph: hue.color("label"), dot };
    }
}
