import { PanelRegion } from "@destack/package/manifest";
import { schema } from "@destack/schema";

/** The schema of a shell's layout. */
const SCHEMA = schema.object({
    /** The size of each region the person resized, in pixels, the theme's for the others. */
    sizes: schema.partialRecord(PanelRegion, schema.number().min(0)),
    /** The regions the person opened or folded, the others open unless empty. */
    regions: schema.partialRecord(PanelRegion, schema.enum(["open", "folded"])),
    /** Whether the shell shows its regions beside the content, or the content alone. */
    mode: schema.enum(["all", "focus"]),
});

/** How a person arranged a shell's regions: their sizes, the folded ones, and its mode. */
export type ShellLayout = schema.Infer<typeof SCHEMA>;

/** How a person arranged a shell's regions: their sizes, the folded ones, and its mode. */
export const ShellLayout = {
    /** The schema of a layout. */
    schema: SCHEMA,

    /** Make the layout of a shell the person did not arrange: the theme's sizes, all shown. */
    of(): ShellLayout {
        return { sizes: {}, regions: {}, mode: "all" };
    },

    /** Report whether a region is folded: as the person left it, else while it is empty. */
    isFolded(layout: ShellLayout, region: PanelRegion, isEmpty: boolean): boolean {
        const chosen = layout.regions[region];

        return chosen === undefined ? isEmpty : chosen === "folded";
    },

    /** Set a region's size in pixels. */
    resize(layout: ShellLayout, region: PanelRegion, size: number): ShellLayout {
        return { ...layout, sizes: { ...layout.sizes, [region]: size } };
    },

    /** Show the content alone with the regions over it on demand, or show them all again. */
    toggleFocus(layout: ShellLayout): ShellLayout {
        return { ...layout, mode: layout.mode === "all" ? "focus" : "all" };
    },

    /** Fold a region or open a folded one. */
    toggle(layout: ShellLayout, region: PanelRegion, isEmpty: boolean): ShellLayout {
        // follow the content again where it gives the same
        const { [region]: _chosen, ...others } = layout.regions;
        const isFolded = !ShellLayout.isFolded(layout, region, isEmpty);
        if (isFolded === isEmpty) {
            return { ...layout, regions: others };
        }

        return { ...layout, regions: { ...others, [region]: isFolded ? "folded" : "open" } };
    },
};
