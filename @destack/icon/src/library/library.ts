import { pick, present } from "@destack/schema";
import type { IconDescription } from "../declare/icon.ts";
import type { Emblem } from "../emblem/emblem.ts";
import { IconDrawing, type IconSheetName } from "../icon/icon.ts";
import { COMMON } from "../sheet/common.ts";
import { FILES, type IconSheetFile } from "../sheet/files.ts";
import type { IconName, IconReference } from "../name/name.ts";

/** The groups of each split sheet: files of 5 to 9 KB, compressed, and of 9 to 14 KB for flags. */
const GROUP_COUNTS = { core: 64, fill: 64, logo: 256, flag: 4 } as const;

/** The names of a sheet's groups, `000` to `255`. */
const GROUPS: readonly string[] = Array.from({ length: GROUP_COUNTS.logo }, (_, index) =>
    String(index).padStart(3, "0"),
);

/** The icons the engine and its apps draw. */
const COMMON_NAMES: ReadonlySet<string> = new Set(COMMON);

/** The id of a sheet's symbol, at the start of its line: `<symbol id="bell"`. */
const SYMBOL_ID = /^<symbol id="([^"]+)"/u;

/** The start and the end of a sheet's symbol, around its body. */
const SYMBOL_FRAME = /^<symbol [^>]*>|<\/symbol>$/gu;

/** The attribute that keeps a stroke as wide on the screen at every scale. */
const SCREEN_STROKE = ' vector-effect="non-scaling-stroke"';

/** The icons a page draws: named ones from their sheets, and those its packages declare. */
export class IconLibrary {
    /** The declared drawings by package id, then by name. */
    readonly #drawings = new Map<string, Map<string, IconDrawing>>();
    /** The loads started, by sheet file. */
    readonly #loads = new Map<IconSheetFile, Promise<void>>();
    /** The symbols of the loaded files, by file, then by id. */
    readonly #symbols = new Map<IconSheetFile, ReadonlyMap<string, string>>();
    /** The module of the emblems, once loaded. */
    #emblems: typeof import("../emblem/index.ts") | undefined;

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

    /** Read the sheet file of a symbol: the common one, or the group its id picks. */
    static file(sheet: IconSheetName, id: string): IconSheetFile {
        // pick the group of a logo, a flag or a rare icon by its name
        const groups = GROUPS.slice(0, GROUP_COUNTS[sheet]);
        const isCommon = (sheet === "core" || sheet === "fill") && COMMON_NAMES.has(id);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the generator writes a file for each group
        return `${sheet}/${isCommon ? "common" : pick(groups, id)}` as IconSheetFile;
    }

    /** Report whether a named icon's symbol is loaded. */
    isLoaded(icon: Exclude<IconName, IconReference>): boolean {
        const { sheet, id } = IconDrawing.locate(icon);

        return this.#symbols.has(IconLibrary.file(sheet, id));
    }

    /** Load a named icon's symbol, with those in its file. */
    async load(icon: Exclude<IconName, IconReference>): Promise<void> {
        const { sheet, id } = IconDrawing.locate(icon);

        return await this.#load(IconLibrary.file(sheet, id));
    }

    /** Read the emblem of an icon: its object, else the icon on a card, undefined until loaded. */
    emblem(icon: IconName): Emblem | undefined {
        // wait for the drawings
        if (this.#emblems === undefined) {
            return undefined;
        }
        const { Emblem, EMBLEMS } = this.#emblems;

        // draw the object of the same name
        const drawing = typeof icon === "string" ? EMBLEMS.get(icon) : undefined;
        if (drawing !== undefined) {
            return new Emblem(drawing);
        }
        // draw a package's own icon on a card
        else if (typeof icon !== "string") {
            return Emblem.card(this.get(icon).body);
        }
        // draw a catalog icon on a card, its strokes scaled with it
        else if (this.isLoaded(icon)) {
            const body = this.symbol(icon).replaceAll(SYMBOL_FRAME, "");

            return Emblem.card(body.replaceAll(SCREEN_STROKE, ""));
        }
        // wait for the icon's sheet
        else {
            return undefined;
        }
    }

    /** Load what the emblem of an icon draws with. */
    async loadEmblem(icon: IconName): Promise<void> {
        // load the drawings, then the sheet of an icon without one
        this.#emblems ??= await import("../emblem/index.ts");
        if (typeof icon === "string" && !this.#emblems.EMBLEMS.has(icon)) {
            await this.load(icon);
        }
    }

    /** Load every symbol and emblem, so a server draws each page in one pass. */
    async preload(): Promise<void> {
        this.#emblems ??= await import("../emblem/index.ts");

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the keys are the files
        const files = Object.keys(FILES) as IconSheetFile[];
        await Promise.all(files.map(async (file) => await this.#load(file)));
    }

    /** Load a file's symbols, once. */
    async #load(file: IconSheetFile): Promise<void> {
        // take a load started before
        const started = this.#loads.get(file);
        if (started !== undefined) {
            return await started;
        }

        // import the file and split it into its symbols, one per line
        const loading = (async () => {
            const { SYMBOLS } = await FILES[file]();
            const symbols = SYMBOLS.trim()
                .split("\n")
                .map((symbol) => {
                    const id = present(SYMBOL_ID.exec(symbol)?.[1], "the id of a sheet's symbol");

                    return [id, symbol] as const;
                });
            this.#symbols.set(file, new Map(symbols));
        })();
        this.#loads.set(file, loading);

        // forget a failed load, so the next one asks for the file again
        try {
            await loading;
        } catch (error) {
            this.#loads.delete(file);
            throw error;
        }
    }

    /** Read a named icon's symbol from its loaded file. */
    symbol(icon: Exclude<IconName, IconReference>): string {
        // read the symbol, failing for an unloaded file or a missing icon
        const { sheet, id } = IconDrawing.locate(icon);
        const file = IconLibrary.file(sheet, id);
        const symbol = this.#symbols.get(file)?.get(id);
        if (symbol === undefined) {
            throw new TypeError(`icon '${icon}' is not in loaded sheet '${file}'`);
        }

        return symbol;
    }
}
