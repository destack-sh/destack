import { PanelRegion } from "@destack/package/manifest";
import { schema } from "@destack/schema";

/** How a shell's bottom region lines up: between the side regions, or across under them. */
export const ShellAlignment = schema.enum(["center", "justify"]);

/** How a shell's bottom region lines up: between the side regions, or across under them. */
export type ShellAlignment = schema.Infer<typeof ShellAlignment>;

/** The schema of a shell's layout. */
const SCHEMA = schema.object({
    /** The size of each region the person resized, in pixels, the theme's for the others. */
    sizes: schema.partialRecord(PanelRegion, schema.number().min(0)),
    /** The regions the person folded away. */
    folded: schema.array(PanelRegion),
    /** How the bottom region lines up. */
    alignment: ShellAlignment,
});

/** How a person arranged a shell's regions: their sizes, the folded ones, and the bottom's line. */
export type ShellLayout = schema.Infer<typeof SCHEMA>;

/** How a person arranged a shell's regions: their sizes, the folded ones, and the bottom's line. */
export const ShellLayout = {
    /** The schema of a layout. */
    schema: SCHEMA,

    /** Make the layout of a shell the person did not arrange: the theme's sizes, all shown. */
    of(): ShellLayout {
        return { sizes: {}, folded: [], alignment: "center" };
    },

    /** Report whether the person folded a region away. */
    isFolded(layout: ShellLayout, region: PanelRegion): boolean {
        return layout.folded.includes(region);
    },

    /** Set a region's size in pixels. */
    resize(layout: ShellLayout, region: PanelRegion, size: number): ShellLayout {
        return { ...layout, sizes: { ...layout.sizes, [region]: size } };
    },

    /** Fold a region away, or unfold a folded one. */
    toggle(layout: ShellLayout, region: PanelRegion): ShellLayout {
        return ShellLayout.isFolded(layout, region)
            ? { ...layout, folded: layout.folded.filter((each) => each !== region) }
            : { ...layout, folded: [...layout.folded, region] };
    },

    /** Line the bottom region up between the side regions, or across under them. */
    align(layout: ShellLayout, alignment: ShellAlignment): ShellLayout {
        return { ...layout, alignment };
    },

    /** Step a region on: show it, run the bottom across, then fold it between the sides again. */
    cycle(layout: ShellLayout, region: PanelRegion): ShellLayout {
        // show a folded region
        if (ShellLayout.isFolded(layout, region)) {
            return ShellLayout.toggle(layout, region);
        }
        // fold a side region
        else if (region !== "bottom") {
            return ShellLayout.toggle(layout, region);
        }
        // run a bottom between the sides across
        else if (layout.alignment === "center") {
            return ShellLayout.align(layout, "justify");
        }
        // fold a bottom running across, between the sides once shown again
        else {
            return ShellLayout.align(ShellLayout.toggle(layout, region), "center");
        }
    },
};
