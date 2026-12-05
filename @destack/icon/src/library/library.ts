import type { IconDescription } from "../declare/icon.ts";
import type { IconDrawing } from "../icon/icon.ts";
import type { IconReference } from "../name/name.ts";

/** The icons the packages of a page declare, drawn by reference. */
export class IconLibrary {
    /** The drawings by package id, then by name. */
    readonly #drawings: ReadonlyMap<string, ReadonlyMap<string, IconDrawing>>;

    /** Collect the icons packages declare. */
    constructor(icons: readonly IconDescription[]) {
        // group the drawings by their package
        const drawings = new Map<string, Map<string, IconDrawing>>();
        for (const icon of icons) {
            const named = drawings.get(icon.package.id) ?? new Map<string, IconDrawing>();
            named.set(icon.name, icon.weights);
            drawings.set(icon.package.id, named);
        }
        this.#drawings = drawings;
    }

    /** Read the drawing of a declared icon, failing for one no package of the page declares. */
    get(icon: IconReference): IconDrawing {
        const drawing = this.#drawings.get(icon.package.id)?.get(icon.name);
        if (drawing === undefined) {
            throw new TypeError(`icon '${icon.name}' of '${icon.package.name}' is not declared`);
        }

        return drawing;
    }
}
