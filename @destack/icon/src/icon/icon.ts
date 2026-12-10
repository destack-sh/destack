import { schema } from "@destack/schema";
import type { IconName, IconReference } from "../name/name.ts";

/** The root element of an icon source: strokes in the current color on the 24 grid. */
const SOURCE_ROOT =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">';

/** The closing tag every icon source file ends with. */
const SOURCE_END = "</svg>\n";

/** The opening of each shape element, which takes the non-scaling stroke. */
const SHAPE = /<(?:path|circle|ellipse|rect|line|polyline|polygon)\b/gu;

/** An icon's SVG body on the 24 grid. */
export type IconDrawing = schema.Infer<typeof DRAWING>;

/** An icon's SVG body on the 24 grid. */
const DRAWING = schema.object({
    /** The SVG body on the 24 grid, its strokes as wide as the icon's size sets them. */
    body: schema.string(),
});

/** An icon's SVG body on the 24 grid. */
export const IconDrawing = Object.assign(DRAWING, {
    /** Read an icon source's drawing, its stroke width left to the icon's size. */
    read(source: string): IconDrawing {
        return IconDrawing.draw(IconDrawing.strip(source));
    },

    /** Strip an icon source to its body on one line, refusing another root or a stroke width. */
    strip(source: string): string {
        // strip the root element
        if (!source.startsWith(SOURCE_ROOT) || !source.endsWith(SOURCE_END)) {
            throw new TypeError(
                `icon source must open with '${SOURCE_ROOT}' and end with '</svg>'`,
            );
        }
        const body = source.slice(SOURCE_ROOT.length, -SOURCE_END.length);

        // refuse a stroke width of its own
        if (body.includes("stroke-width")) {
            throw new TypeError("icon source must leave the stroke width to the root element");
        }

        // join the lines
        return body
            .split("\n")
            .map((line) => line.trim())
            .join("");
    },

    /** Draw a body, each shape keeping its stroke in screen pixels, its fill roles dropped. */
    draw(body: string): IconDrawing {
        const drawn = body
            .replaceAll(SHAPE, '$& vector-effect="non-scaling-stroke"')
            .replaceAll(/ data-fill="[^"]*"/gu, "");

        return { body: drawn };
    },

    /** Read the URL of a named icon's symbol: its sheet, by its name's prefix, and its id there. */
    url(icon: Exclude<IconName, IconReference>): URL {
        // read the sheet from a filled or app icon's prefix, else the core sheet
        const slash = icon.indexOf("/");
        const sheet = slash < 0 ? "core" : icon.slice(0, slash);
        const id = icon.slice(slash + 1);

        // read the sheets' directory here, since a worker's import.meta.url is not a base
        // NOTE #Robustness: Vite drops a directory URL's trailing slash, vitejs/vite#24352
        const sheets = new URL("../sheet/", import.meta.url).href;
        const directory = sheets.endsWith("/") ? sheets : `${sheets}/`;

        return new URL(`${sheet}.svg#${id}`, directory);
    },
});
