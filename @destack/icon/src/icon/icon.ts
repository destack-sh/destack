import { schema } from "@destack/schema";
import type { PhosphorIconName } from "../name/name.ts";

/** The stroke weight or style an icon is drawn in. */
export type IconWeight = "thin" | "light" | "regular" | "bold" | "fill" | "duotone";

/** The SVG body of one icon in each weight. */
export type IconDrawing = Readonly<Record<IconWeight, string>>;

/** The SVG body of one icon in each weight, and how to load a Phosphor icon's by name. */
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
        /** Load a Phosphor icon's drawing from its own module, one chunk per icon. */
        async load(name: PhosphorIconName): Promise<IconDrawing> {
            // import the module the name selects and require its drawing
            const module: unknown = await import(`../phosphor/icon/${name}.ts`);
            if (!isIconModule(module)) {
                throw new TypeError(`icon module without a drawing: '${name}'`);
            }

            return module.default;
        },
    },
);

/** Check that a value is a generated icon module, which always exports its drawing by default. */
function isIconModule(value: unknown): value is { readonly default: IconDrawing } {
    return (
        typeof value === "object" &&
        value !== null &&
        "default" in value &&
        typeof value.default === "object"
    );
}
