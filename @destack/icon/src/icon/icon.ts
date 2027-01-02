import { schema } from "@destack/schema";
import type { IconName, IconReference } from "../name/name.ts";

/** The root element of an icon source: strokes in the current color on the 24 grid. */
const SOURCE_ROOT =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">';

/** The mark on the root element of a source that mirrors where text runs right to left. */
const MIRROR_MARK = ' data-mirrored=""';

/** The closing tag every icon source file ends with. */
const SOURCE_END = "</svg>\n";

/** The opening of each shape element, which takes the non-scaling stroke. */
const SHAPE = /<(?:path|circle|ellipse|rect|line|polyline|polygon)\b/gu;

/** A sheet of named icons: core icons, filled versions, logos or flags. */
export const IconSheetName = schema.enum(["core", "fill", "logo", "flag"]);
/** A sheet of named icons. */
export type IconSheetName = schema.Infer<typeof IconSheetName>;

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

    /** Report whether an icon source mirrors where text runs right to left. */
    isMirrored(source: string): boolean {
        return source.startsWith(SOURCE_ROOT.replace(/>$/u, `${MIRROR_MARK}>`));
    },

    /** Strip an icon source to its body on one line, refusing another root or a stroke width. */
    strip(source: string): string {
        // strip the root element
        const body = unwrap(source.replace(MIRROR_MARK, ""), SOURCE_ROOT);

        // refuse a stroke width of its own
        if (body.includes("stroke-width")) {
            throw new TypeError("icon source must leave the stroke width to the root element");
        }

        return body;
    },

    /**
     * Draw a body, each shape keeping its stroke in screen pixels, its fill roles dropped.
     *
     * An upright shape turns back around its axis where `Icon` sets `--icon-upright`.
     */
    draw(body: string): IconDrawing {
        const drawn = body
            .replaceAll(SHAPE, '$& vector-effect="non-scaling-stroke"')
            .replaceAll(/ data-fill="[^"]*"/gu, "")
            .replaceAll(
                / data-upright="([^"]*)"/gu,
                ' style="scale:var(--icon-upright,1);transform-origin:$1px 0"',
            );

        return { body: drawn };
    },

    /** Draw a flag, its shapes cut to a frame, the start of an SVG element, under a faint edge. */
    flag(frame: string, body: string): IconDrawing {
        const edge = `${frame} stroke="currentColor" stroke-width="1.5" stroke-opacity=".2" vector-effect="non-scaling-stroke"/>`;

        return {
            body: `<clipPath id="flag">${frame}/></clipPath><g clip-path="url(#flag)" stroke="none">${body}${edge}</g>`,
        };
    },

    /** Locate a named icon: its sheet, by its name's prefix or `core`, and its id there. */
    locate(icon: Exclude<IconName, IconReference>): {
        readonly sheet: IconSheetName;
        readonly id: string;
    } {
        const slash = icon.indexOf("/");
        const sheet = IconSheetName.safeParse(icon.slice(0, Math.max(slash, 0))).data;

        return sheet === undefined
            ? { sheet: "core", id: icon }
            : { sheet, id: icon.slice(slash + 1) };
    },
});

/** Unwrap a source's body from its root element, joined on one line, refusing another root. */
function unwrap(source: string, root: string): string {
    // refuse another root
    if (!source.startsWith(root) || !source.endsWith(SOURCE_END)) {
        throw new TypeError(`icon source must open with '${root}' and end with '</svg>'`);
    }

    // join the lines
    return source
        .slice(root.length, -SOURCE_END.length)
        .split("\n")
        .map((line) => line.trim())
        .join("");
}
