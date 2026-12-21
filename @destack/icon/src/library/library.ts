import { present } from "@destack/schema";
import type { IconDescription } from "../declare/icon.ts";
import { IconDrawing, type IconSheetName } from "../icon/icon.ts";
import type { IconName, IconReference } from "../name/name.ts";

/** The modules of the named icons' sheets, each imported once on first use. */
const SHEETS: Record<IconSheetName, () => Promise<{ readonly SYMBOLS: string }>> = {
    core: async () => await import("../sheet/core.ts"),
    fill: async () => await import("../sheet/fill.ts"),
    app: async () => await import("../sheet/app.ts"),
};

/** The id of a sheet's symbol, at the start of its line: `<symbol id="bell"`. */
const SYMBOL_ID = /^<symbol id="([^"]+)"/u;

/** The icons a page draws: named ones from their sheets, and those its packages declare. */
export class IconLibrary {
    /** The declared drawings by package id, then by name. */
    readonly #drawings = new Map<string, Map<string, IconDrawing>>();
    /** The sheet loads started, by sheet. */
    readonly #loads = new Map<IconSheetName, Promise<void>>();
    /** The symbols of the loaded sheets, by sheet, then by id in the sheet. */
    readonly #symbols = new Map<IconSheetName, ReadonlyMap<string, string>>();

    /** Collect the icons packages declare. */
    constructor(icons: readonly IconDescription[]) {
        this.add(icons);
    }

    /** Add the icons another package declares, such as the app of an object the page shows. */
    add(icons: readonly IconDescription[]): void {
        // group the drawings by their package
        for (const icon of icons) {
            const named = this.#drawings.get(icon.package.id) ?? new Map<string, IconDrawing>();
            named.set(icon.name, icon.drawing);
            this.#drawings.set(icon.package.id, named);
        }
    }

    /** Read the drawing of a declared icon, failing for one no package of the page declares. */
    get(icon: IconReference): IconDrawing {
        const drawing = this.#drawings.get(icon.package.id)?.get(icon.name);
        if (drawing === undefined) {
            throw new TypeError(`icon '${icon.name}' of '${icon.package.name}' is not declared`);
        }

        return drawing;
    }

    /** Report whether a sheet's symbols are loaded. */
    isLoaded(sheet: IconSheetName): boolean {
        return this.#symbols.has(sheet);
    }

    /** Load a sheet's symbols, once. */
    async load(sheet: IconSheetName): Promise<void> {
        // take a load started before
        const started = this.#loads.get(sheet);
        if (started !== undefined) {
            return await started;
        }

        // import the sheet and split it into its symbols, one per line
        const loading = (async () => {
            const { SYMBOLS } = await SHEETS[sheet]();
            const symbols = SYMBOLS.trim()
                .split("\n")
                .map((symbol) => {
                    const id = present(SYMBOL_ID.exec(symbol)?.[1], "the id of a sheet's symbol");

                    return [id, symbol] as const;
                });
            this.#symbols.set(sheet, new Map(symbols));
        })();
        this.#loads.set(sheet, loading);

        return await loading;
    }

    /** Read a named icon's symbol from its loaded sheet. */
    symbol(icon: Exclude<IconName, IconReference>): string {
        // read the symbol, failing for an unloaded sheet or a missing icon
        const { sheet, id } = IconDrawing.locate(icon);
        const symbol = this.#symbols.get(sheet)?.get(id);
        if (symbol === undefined) {
            throw new TypeError(`icon '${icon}' is not in loaded sheet '${sheet}'`);
        }

        return symbol;
    }
}
