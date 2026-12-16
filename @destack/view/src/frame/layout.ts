import { PanelRegion } from "@destack/package/manifest";
import { schema } from "@destack/schema";

/** The schema of a shell's layout. */
const SCHEMA = schema.object({
    /** The size of each region the person resized, in pixels, the theme's for the others. */
    sizes: schema.partialRecord(PanelRegion, schema.number().min(0)),
    /** The regions the person folded away. */
    folded: schema.array(PanelRegion),
});

/** How a person arranged a shell's regions: their sizes, and the folded ones. */
export type ShellLayout = schema.Infer<typeof SCHEMA>;

/** How a person arranged a shell's regions: their sizes, and the folded ones. */
export const ShellLayout = {
    /** The schema of a layout. */
    schema: SCHEMA,

    /** Make the layout of a shell the person did not arrange: the theme's sizes, all shown. */
    of(): ShellLayout {
        return { sizes: {}, folded: [] };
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
};
