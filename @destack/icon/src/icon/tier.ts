import type { FileSystem } from "@destack/environment";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { IconDrawing, IconSheetName } from "./icon.ts";
import { ALIASES } from "../core/catalog/alias.ts";
import { FLAG_ALIASES } from "../flag/catalog/alias.ts";
import { FLAGS } from "../flag/rule/flag.ts";
import type { IconSheetFile } from "../sheet/files.ts";
import { IconLibrary } from "../library/library.ts";
import { RULES, type Rule } from "../core/rule/rule.ts";
import { Figure } from "../path/path.ts";

/** The package's source directory, holding one directory per icon tier. */
const SOURCE = fileURLToPath(new URL("../", import.meta.url));

/** The id of a sheet's symbol. */
const SYMBOL_ID = /<symbol id="([^"]+)"/gu;

/** The prefix of our own drawing of a brand, which has no filled version. */
const BRAND_PREFIX = "brand-";

/** A name that states a side, whose icon points there in every text direction. */
const SIDED = /(?:^|-)(?:left|right)(?:-|$)/u;

/** The icon tiers: the core icons, drawn from source files, and the flags, drawn from rules. */
export type IconTierName = "core" | "flag";

/** The other names of each tier's icons, each with the icon it draws. */
const TIER_ALIASES: Readonly<Record<IconTierName, Readonly<Record<string, string>>>> = {
    core: ALIASES,
    flag: FLAG_ALIASES,
};

/** A tier's icons: their outlines, fills and logos. */
export class IconTier {
    /** The tier. */
    readonly name: IconTierName;
    /** The outline of each icon, by name in name order. */
    readonly outlines: ReadonlyMap<string, IconDrawing>;
    /** The filled version of each icon with one, by name in name order. */
    readonly fills: ReadonlyMap<string, IconDrawing>;
    /** The logo of each brand with one, by name in name order. */
    readonly logos: ReadonlyMap<string, IconDrawing>;
    /** The names of the icons that mirror where text runs right to left. */
    readonly mirrored: ReadonlySet<string>;

    /** Create a tier from its drawn icons. */
    constructor(
        name: IconTierName,
        outlines: ReadonlyMap<string, IconDrawing>,
        fills: ReadonlyMap<string, IconDrawing>,
        logos: ReadonlyMap<string, IconDrawing>,
        mirrored: ReadonlySet<string>,
    ) {
        // take the tier and its drawings
        this.name = name;
        this.outlines = outlines;
        this.fills = fills;
        this.logos = logos;
        this.mirrored = mirrored;
    }

    /** Read the core icons' sources, vendored logos and rules, and draw each icon. */
    static async read(files: FileSystem): Promise<IconTier> {
        // read each source's body in name order
        const drawings = join(SOURCE, "core", "drawing");
        const entries = await files.readDirectory(drawings);
        const sources = entries
            .map((entry) => entry.name)
            .filter((file) => file.endsWith(".svg"))
            .toSorted();
        const texts = await Promise.all(
            sources.map(async (file) => {
                const source = await files.readTextFile(join(drawings, file));

                return [file.slice(0, -".svg".length), source] as const;
            }),
        );
        const bodies = new Map(
            texts.map(([icon, source]) => [icon, IconDrawing.strip(source)] as const),
        );
        const marked = new Set(
            texts.filter(([, source]) => IconDrawing.isMirrored(source)).map(([icon]) => icon),
        );

        // read each vendored logo
        const logos = new Map<string, IconDrawing>();
        const vendored = join(SOURCE, "core", "vendor", "brand");
        if (await files.exists(vendored)) {
            const marks = (await files.readDirectory(vendored)).map((entry) => entry.name);
            for (const file of marks.filter((each) => each.endsWith(".svg")).toSorted()) {
                const mark = Figure.mark(await files.readTextFile(join(vendored, file)));
                logos.set(file.slice(0, -".svg".length), IconDrawing.draw(mark));
            }
        }

        // resolve each icon to its source, else to its rule applied to the icons it builds on
        const rules: ReadonlyMap<string, Rule> = RULES;
        const isMirrored = (icon: string): boolean =>
            marked.has(icon) || (rules.get(icon)?.isMirrored(isMirrored) ?? false);
        const resolve = (icon: string): string => {
            const body = bodies.get(icon) ?? rules.get(icon)?.draw(resolve, isMirrored);
            if (body === undefined) {
                throw new TypeError(`icon '${icon}' has neither a source nor a rule`);
            }

            return body;
        };

        // resolve each icon's filled version
        const fill = (icon: string): string | undefined => {
            // derive it from the source or the rule
            const source = bodies.get(icon);
            const mask = `cut-${icon}`;

            return source === undefined
                ? rules.get(icon)?.fill(fill, resolve, isMirrored, mask)
                : Figure.read(source).filled(mask);
        };

        // refuse a brand icon with a fill, and an icon drawn twice
        for (const [icon, source] of bodies) {
            if (icon.startsWith(BRAND_PREFIX) && Figure.read(source).filled(icon) !== undefined) {
                throw new TypeError(`brand icon '${icon}' has a filled body`);
            }
        }
        for (const ruled of rules.keys()) {
            if (bodies.has(ruled)) {
                throw new TypeError(`icon '${ruled}' has both a source and a rule`);
            }
        }

        // draw each icon's outline, and its filled version where it has one
        const outlines = new Map<string, IconDrawing>();
        const fills = new Map<string, IconDrawing>();
        for (const icon of [...bodies.keys(), ...rules.keys()].toSorted()) {
            try {
                outlines.set(icon, IconDrawing.draw(resolve(icon)));
                const filled = fill(icon);
                if (filled !== undefined) {
                    fills.set(icon, IconDrawing.draw(filled));
                }
            } catch (error) {
                throw new Error(`icon '${icon}' fails to draw`, { cause: error });
            }
        }

        // list those that mirror
        const mirrored = new Set([...outlines.keys()].filter(isMirrored));

        return new IconTier("core", outlines, fills, logos, mirrored);
    }

    /** Draw each flag from its rule. */
    static flags(): IconTier {
        const outlines = new Map([...FLAGS].map(([code, flag]) => [code, flag.draw()] as const));

        return new IconTier("flag", outlines, new Map(), new Map(), new Set());
    }

    /** Write the module listing the tier's names, all but core outlines by their sheet's prefix. */
    names(): string {
        // take the names, the filled ones by their sheet's prefix
        const outlines = [...this.outlines.keys()];
        const fills = [...this.fills.keys()].map((name) => `fill/${name}`);

        // list the core outlines, fills and logos
        if (this.name === "core") {
            return [
                nameList("ICON_NAMES", "Every core icon's name", outlines),
                nameList("FILL_ICON_NAMES", "Every filled core icon's name", fills),
                nameList(
                    "LOGO_NAMES",
                    "Every logo's name",
                    [...this.logos.keys()].map((name) => `logo/${name}`),
                ),
            ].join("\n");
        }
        // list the flags, those that draw another one too
        else {
            const codes = [...this.#named(this.outlines).keys()].toSorted();

            return nameList(
                "FLAG_NAMES",
                "Every flag's name",
                codes.map((code) => `flag/${code}`),
            );
        }
    }

    /** Name each drawing, by its other names too. */
    #named(drawings: ReadonlyMap<string, IconDrawing>): ReadonlyMap<string, IconDrawing> {
        // draw an icon again under each other name
        const others = Object.entries(TIER_ALIASES[this.name]).flatMap(([alias, name]) => {
            const drawing = drawings.get(name);

            return drawing === undefined ? [] : [[alias, drawing] as const];
        });

        return new Map([...drawings, ...others]);
    }

    /** Read the names in the common sheet file. */
    static async common(files: FileSystem): Promise<ReadonlySet<string>> {
        const source = await files.readTextFile(join(SOURCE, "sheet", "core", "common.ts"));

        return new Set([...source.matchAll(SYMBOL_ID)].map(([, name = ""]) => name));
    }

    /** Split the tiers' drawings by sheet file, the common icons in files of their own. */
    static files(
        core: IconTier,
        flag: IconTier,
        common: ReadonlySet<string>,
    ): ReadonlyMap<IconSheetFile, ReadonlyMap<string, IconDrawing>> {
        // list the drawings of each sheet
        const sheets: Record<IconSheetName, readonly (readonly [string, IconDrawing])[]> = {
            core: [...core.#named(core.outlines)],
            fill: [...core.#named(core.fills)],
            logo: [...core.logos],
            flag: [...flag.#named(flag.outlines)],
        };

        // collect each file's drawings in name order
        const files = new Map<IconSheetFile, Map<string, IconDrawing>>();
        for (const sheet of IconSheetName.options) {
            for (const [name, drawing] of sheets[sheet].toSorted(byName)) {
                const isCommon = (sheet === "core" || sheet === "fill") && common.has(name);
                const file = isCommon
                    ? (`${sheet}/common` as const)
                    : IconLibrary.group(sheet, name);
                const drawings = files.get(file) ?? new Map<string, IconDrawing>();
                drawings.set(name, drawing);
                files.set(file, drawings);
            }
        }

        return new Map([...files].toSorted(byName));
    }

    /** Write the module importing each sheet file. */
    static imports(files: readonly IconSheetFile[]): string {
        const imports = files.map(
            (file) => `    "${file}": async () => await import("./${file}.ts"),\n`,
        );

        return [
            "/** The modules of the sheets' files, each imported once on first use. */",
            "export const FILES = {",
            `${imports.join("")}} as const;`,
            "",
            "/** A file of a sheet, such as `core/common`. */",
            "export type IconSheetFile = keyof typeof FILES;",
            "",
        ].join("\n");
    }

    /** Write the module listing the names without a filled version. */
    static unfilled(core: IconTier): string {
        // list the outlines without a fill
        const fills = core.#named(core.fills);
        const outlined = [...core.#named(core.outlines).keys()].filter(
            (name) => !name.startsWith(BRAND_PREFIX) && !fills.has(name),
        );

        return nameList(
            "UNFILLED",
            "Every icon's name without a filled version, apart from the brands",
            outlined.toSorted(),
        );
    }

    /** Write the module listing the names that mirror where text runs right to left. */
    static mirrored(core: IconTier): string {
        // take the outlines that mirror
        const marked = new Map([...core.outlines].filter(([name]) => core.mirrored.has(name)));

        // list them with their other names, apart from those that state a side
        const names = [...core.#named(marked).keys()].filter((name) => !SIDED.test(name));

        return nameList(
            "MIRRORED_NAMES",
            "Every icon's name that mirrors where text runs right to left",
            names.toSorted(),
        );
    }

    /** Write the module of a sheet file: its drawings as SVG symbols by name, one per line. */
    static sheet(drawings: ReadonlyMap<string, IconDrawing>): string {
        // draw each symbol on its own line
        const symbols = [...drawings].map(([name, { body }]) => {
            // prefix the ids, which every symbol of the page's one document shares
            const prefixed = body.replaceAll(/(id="|url\(#)/gu, `$1${name.replaceAll("/", "-")}-`);

            return `<symbol id="${name}" viewBox="0 0 24 24">${prefixed}</symbol>`;
        });

        // refuse a symbol a template literal would read as code
        const escaped = symbols.find((symbol) => /[`\\]|\$\{/u.test(symbol));
        if (escaped !== undefined) {
            throw new TypeError(
                `icon symbol must not hold a backtick, backslash or '\${': '${escaped}'`,
            );
        }

        return `/** The sheet's SVG symbols, one per line. */\nexport const SYMBOLS = \`\n${symbols.join("\n")}\n\`;\n`;
    }
}

/** Order named entries by name. */
function byName(one: readonly [string, unknown], other: readonly [string, unknown]): number {
    return one[0] < other[0] ? -1 : 1;
}

/** Write a documented constant listing names. */
function nameList(constant: string, described: string, names: readonly string[]): string {
    return `/** ${described}, in name order. */\nexport const ${constant} = ${JSON.stringify(names)} as const;\n`;
}
