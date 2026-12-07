import { schema } from "@destack/schema";
import type { PhosphorIconName } from "../name/name.ts";

/** The directory of the Phosphor icons' SVG files. */
const DRAWINGS = new URL("../phosphor/drawing/", import.meta.url);

/** The stroke weight or style an icon is drawn in. */
export type IconWeight = "thin" | "light" | "regular" | "bold" | "fill" | "duotone";

/** The SVG body of one icon in each weight. */
export type IconDrawing = Readonly<Record<IconWeight, string>>;

/** The SVG body of one icon in each weight. */
export const IconDrawing = Object.assign(
    schema.object({
        /** The thinnest strokes. */
        thin: schema.string(),
        /** Light strokes. */
        light: schema.string(),
        /** Regular strokes. */
        regular: schema.string(),
        /** Bold strokes. */
        bold: schema.string(),
        /** Filled shapes. */
        fill: schema.string(),
        /** Strokes over a faint fill. */
        duotone: schema.string(),
    }),
    {
        /** Read the URL of a Phosphor icon's SVG file. */
        url(name: PhosphorIconName): URL {
            // NOTE #Robustness: Vite drops a directory URL's trailing slash, vitejs/vite#24352
            const directory = DRAWINGS.href.endsWith("/") ? DRAWINGS.href : `${DRAWINGS.href}/`;

            return new URL(`${name}.svg`, directory);
        },
    },
);
