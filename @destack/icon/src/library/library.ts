import { pick, present } from "@destack/schema";
import type { IconDescription } from "../declare/icon.ts";
import type { Emblem } from "../emblem/emblem.ts";
import { IconDrawing, type IconSheetName } from "../icon/icon.ts";
import type { IconSheetFile } from "../sheet/files.ts";
import { type CatalogIconName, type IconName, IconReference } from "../name/name.ts";

/** The groups of each split sheet: files of 5 to 9 KB, compressed, and of 9 to 14 KB for flags. */
const GROUP_COUNTS = { core: 64, fill: 64, logo: 256, flag: 4 } as const;

/** The names of a sheet's groups, `000` to `255`. */
const GROUPS: readonly string[] = Array.from({ length: GROUP_COUNTS.logo }, (_, index) =>
    String(index).padStart(3, "0"),
);

/** The common sheet files, loaded directly without the rare sheet index. */
const COMMON_FILES: Readonly<
    Partial<Record<IconSheetFile, () => Promise<{ readonly SYMBOLS: string }>>>
> = {
    "core/common": async () => await import("../sheet/core/common.ts"),
    "fill/common": async () => await import("../sheet/fill/common.ts"),
};

/** The id of a sheet's symbol, at the start of its line: `<symbol id="bell"`. */
const SYMBOL_ID = /^<symbol id="([^"]+)"/u;

/** The start and the end of a sheet's symbol, around its body. */
const SYMBOL_FRAME = /^<symbol [^>]*>|<\/symbol>$/gu;

/** The attribute that keeps a stroke as wide on the screen at every scale. */
const SCREEN_STROKE = ' vector-effect="non-scaling-stroke"';

/** The icons a page draws: named ones from their sheets, and those that packages declare. */
export class IconLibrary {
    /** Read the icons that a package declares, for one that the page does not know. */
    readonly #read: (owner: IconReference["package"]) => Promise<readonly IconDescription[]>;
    /** The declared drawings by the group of their package, then by name. */
    readonly #drawings = new Map<string, Map<string, IconDrawing>>();
    /** The reads started, by the group of their package. */
    readonly #reads = new Map<string, Promise<void>>();
    /** The loads started, by sheet file. */
    readonly #loads = new Map<IconSheetFile, Promise<void>>();
    /** The symbols of the loaded files, by file, then by id. */
    readonly #symbols = new Map<IconSheetFile, ReadonlyMap<string, string>>();
    /** The module of the emblems, once loaded. */
    #emblems: typeof import("../emblem/index.ts") | undefined;
    /** The module of the rare sheet files, once loaded. */
    #files: typeof import("../sheet/files.ts") | undefined;

    /** Collect the icons that the page's packages declare, and how to read those of others. */
    constructor(
        icons: readonly IconDescription[],
        read: (
            owner: IconReference["package"],
        ) => Promise<readonly IconDescription[]> = async () => [],
    ) {
        this.#read = read;
        for (const icon of icons) {
            this.#add(icon.package, icon);
        }
    }

    /** Add an icon of a package. */
    #add(owner: IconReference["package"], icon: Pick<IconDescription, "name" | "drawing">): void {
        // group the drawings by their package's release
        const group = IconReference.group(owner);
        const named = this.#drawings.get(group) ?? new Map<string, IconDrawing>();
        named.set(icon.name, icon.drawing);
        this.#drawings.set(group, named);
    }

    /** Read the drawing of a declared icon, undefined until loaded. */
    #drawing(icon: IconReference): IconDrawing | undefined {
        return this.#drawings.get(IconReference.group(icon.package))?.get(icon.name);
    }

    /** Read the group file of a symbol, which its id picks. */
    static group(sheet: IconSheetName, id: string): IconSheetFile {
        const groups = GROUPS.slice(0, GROUP_COUNTS[sheet]);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the generator writes a file for each group
        return `${sheet}/${pick(groups, id)}` as IconSheetFile;
    }

    /** Read the file of a catalog icon: the common one, or its group once known to be rare. */
    #file(icon: CatalogIconName): IconSheetFile {
        // pick the group of a logo or a flag
        const { sheet, id } = IconDrawing.locate(icon);
        if (sheet !== "core" && sheet !== "fill") {
            return IconLibrary.group(sheet, id);
        }

        // look in the common file first
        const common = `${sheet}/common` as const;
        const symbols = this.#symbols.get(common);

        return symbols === undefined || symbols.has(id) ? common : IconLibrary.group(sheet, id);
    }

    /** Report whether an icon's symbol is loaded. */
    isLoaded(icon: IconName): boolean {
        // find a declared icon by its package
        if (typeof icon !== "string") {
            return this.#drawing(icon) !== undefined;
        }

        return this.#symbols.has(this.#file(icon));
    }

    /** Load an icon's symbol, with those in its file or its package. */
    async load(icon: IconName): Promise<void> {
        // load the common file, then a rare icon's group
        if (typeof icon === "string") {
            await this.#open(this.#file(icon));
            await this.#open(this.#file(icon));
        }
        // read a declared icon's package
        else if (!this.isLoaded(icon)) {
            const { package: owner } = icon;
            await once(this.#reads, IconReference.group(owner), async () => {
                for (const declared of await this.#read(owner)) {
                    this.#add(owner, declared);
                }
            });
            this.#blank(icon);
        }
    }

    /** Draw an icon blank that its package does not declare, and report it once. */
    #blank(icon: IconReference): void {
        if (!this.isLoaded(icon)) {
            this.#add(icon.package, { name: icon.name, drawing: { body: "" } });
            reportError(
                new TypeError(`icon '${icon.name}' of '${icon.package.name}' is not declared`),
            );
        }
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
        // draw another icon on a card, its strokes scaled with it
        else if (this.isLoaded(icon)) {
            const body = this.symbol(icon).replaceAll(SYMBOL_FRAME, "");

            return Emblem.card(body.replaceAll(SCREEN_STROKE, ""));
        }
        // wait for the icon
        else {
            return undefined;
        }
    }

    /** Load what the emblem of an icon draws with. */
    async loadEmblem(icon: IconName): Promise<void> {
        // load the drawings, then an icon without one
        this.#emblems ??= await import("../emblem/index.ts");
        if (typeof icon !== "string" || !this.#emblems.EMBLEMS.has(icon)) {
            await this.load(icon);
        }
    }

    /** Load every symbol and emblem, so a server draws each page in one pass. */
    async preload(): Promise<void> {
        // load the emblem drawings and the sheet index
        this.#emblems ??= await import("../emblem/index.ts");
        const { FILES } = (this.#files ??= await import("../sheet/files.ts"));

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the keys are the files
        const files = Object.keys(FILES) as IconSheetFile[];
        await Promise.all(files.map(async (file) => await this.#open(file)));
    }

    /** Load a file once. */
    async #open(file: IconSheetFile): Promise<void> {
        await once(this.#loads, file, async () => await this.#import(file));
    }

    /** Import a file and split it into its symbols, one per line. */
    async #import(file: IconSheetFile): Promise<void> {
        // load common sheets directly, else load the rare sheet index on demand
        const load =
            COMMON_FILES[file] ?? (this.#files ??= await import("../sheet/files.ts")).FILES[file];
        const { SYMBOLS } = await load();
        const symbols = SYMBOLS.trim()
            .split("\n")
            .map((symbol) => {
                const id = present(SYMBOL_ID.exec(symbol)?.[1], "the id of a sheet's symbol");

                return [id, symbol] as const;
            });
        this.#symbols.set(file, new Map(symbols));
    }

    /** Read a loaded icon's symbol, blank for a name without a drawing. */
    symbol(icon: IconName): string {
        return typeof icon === "string" ? this.#catalogSymbol(icon) : this.#declaredSymbol(icon);
    }

    /** Write a declared icon's drawing as a symbol. */
    #declaredSymbol(icon: IconReference): string {
        const { body } = present(this.#drawing(icon), `the loaded icon '${icon.name}'`);

        return `<symbol id="${icon.name}" viewBox="0 0 24 24">${body}</symbol>`;
    }

    /** Read a catalog icon's symbol from its loaded file. */
    #catalogSymbol(icon: CatalogIconName): string {
        // find the icon's file
        const { id } = IconDrawing.locate(icon);
        const file = this.#file(icon);
        const symbols = present(this.#symbols.get(file), `the loaded sheet '${file}'`);

        return symbols.get(id) ?? `<symbol id="${id}" viewBox="0 0 24 24"></symbol>`;
    }
}

/** Run a load once for its key, and again after it failed. */
async function once<Key>(
    started: Map<Key, Promise<void>>,
    key: Key,
    load: () => Promise<void>,
): Promise<void> {
    // start it unless it runs or ran
    const loading = started.get(key) ?? load();
    started.set(key, loading);

    // forget a failed one
    try {
        await loading;
    } catch (error) {
        if (started.get(key) === loading) {
            started.delete(key);
        }
        throw error;
    }
}
