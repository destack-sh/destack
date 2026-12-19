import { IconDrawing, type IconLibrary, type IconName } from "@destack/icon";
import type { SwatchName } from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { radius, size, swatch } from "@destack/theme/tokens.stylex";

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
    /** Draw a favicon as an SVG document's data address, its colors read in a page's theme. */
    async address(drawing: FaviconDrawing, library: IconLibrary, theme: Element): Promise<string> {
        // read the icon as a nested drawing, centred on a tile rounded as the rail's
        const corner = radiusOf(theme);
        const glyph = await glyphOf(drawing.icon, FAVICON_GLYPH, library);

        // read the tile's colors in each scheme, switched by the browser's
        const light = colorsOf(drawing.color, "light", theme);
        const dark = colorsOf(drawing.color, "dark", theme);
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
        await library.load(IconDrawing.locate(name).sheet);

        return library
            .symbol(name)
            .replace(/^<symbol id="[^"]*" viewBox="[^"]*"/u, frame)
            .replace(/<\/symbol>$/u, "</svg>");
    }
}

/** Read the rail tile's corner radius in a theme, scaled to the favicon's side. */
function radiusOf(theme: Element): number {
    // measure a tile on a probe under the theme
    const tile = theme.ownerDocument.createElement("span");
    tile.style.cssText = `position: absolute; width: ${size[3]}; border-radius: ${radius[5]}`;
    theme.append(tile);
    try {
        // scale it by the tile's side
        const side = tile.getBoundingClientRect().width;
        const rounded = Number.parseFloat(getComputedStyle(tile).borderTopLeftRadius);

        return Math.min(rounded, side / 2) * (FAVICON_SIDE / side);
    } finally {
        tile.remove();
    }
}

/** Read a swatch's tile colors in a scheme, as a probe in the theme resolves them. */
function colorsOf(color: SwatchName, scheme: "light" | "dark", theme: Element): FaviconColors {
    // resolve each color on a probe under the theme, in the scheme
    const probe = theme.ownerDocument.createElement("span");
    probe.style.setProperty("color-scheme", scheme);
    theme.append(probe);
    try {
        const resolve = (value: string): string => {
            probe.style.setProperty("color", value);

            return getComputedStyle(probe).color;
        };

        return {
            tile: resolve(swatches[color].solid),
            glyph: resolve(swatches[color].label),
            dot: resolve(swatch.accentSolid),
        };
    } finally {
        probe.remove();
    }
}
