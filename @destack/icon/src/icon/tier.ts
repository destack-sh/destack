import type { FileSystem } from "@destack/environment";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { IconDrawing } from "./icon.ts";
import { RULES, type Rule } from "../core/rule/rule.ts";
import { Figure } from "../path/path.ts";

/** The package's source directory, holding one directory per icon tier. */
const SOURCE = fileURLToPath(new URL("../", import.meta.url));

/** The icon tiers: the interface icons and the app icons. */
export type IconTierName = "core" | "app";

/** A tier's icons drawn from its sources: outlines, a core icon's fill, an app icon's colour. */
export class IconTier {
    /** The tier. */
    readonly name: IconTierName;
    /** The outline of each icon, by name in name order. */
    readonly outlines: ReadonlyMap<string, IconDrawing>;
    /** The filled version of each icon with one, by name in name order. */
    readonly fills: ReadonlyMap<string, IconDrawing>;
    /** The colour version of each app icon, by name in name order, none for core icons. */
    readonly colors: ReadonlyMap<string, IconDrawing>;

    /** Create a tier from its drawn icons. */
    constructor(
        name: IconTierName,
        outlines: ReadonlyMap<string, IconDrawing>,
        fills: ReadonlyMap<string, IconDrawing>,
        colors: ReadonlyMap<string, IconDrawing>,
    ) {
        // take the tier and its drawings
        this.name = name;
        this.outlines = outlines;
        this.fills = fills;
        this.colors = colors;
    }

    /** Read a tier's sources, vendored marks and rules, and draw each icon. */
    static async read(name: IconTierName, files: FileSystem): Promise<IconTier> {
        // read each source's body in name order
        const drawings = join(SOURCE, name, "drawing");
        const entries = await files.readDirectory(drawings);
        const sources = entries
            .map((entry) => entry.name)
            .filter((file) => file.endsWith(".svg"))
            .toSorted();
        const bodies = new Map<string, string>();
        for (const file of sources) {
            bodies.set(
                file.slice(0, -".svg".length),
                IconDrawing.strip(await files.readTextFile(join(drawings, file))),
            );
        }

        // read each vendored brand mark, the filled version of its brand icon
        const marks = new Map<string, string>();
        const vendored = join(SOURCE, name, "vendor", "brand");
        if (await files.exists(vendored)) {
            for (const entry of await files.readDirectory(vendored)) {
                if (entry.name.endsWith(".svg")) {
                    const brand = `brand-${entry.name.slice(0, -".svg".length)}`;
                    marks.set(
                        brand,
                        Figure.mark(await files.readTextFile(join(vendored, entry.name))),
                    );
                }
            }
        }

        // resolve each icon to its source, else to its rule applied to the icons it builds on
        const rules: ReadonlyMap<string, Rule> = name === "core" ? RULES : new Map<string, Rule>();
        const resolve = (icon: string): string => {
            const body = bodies.get(icon) ?? rules.get(icon)?.draw(resolve);
            if (body === undefined) {
                throw new TypeError(`icon '${icon}' has neither a source nor a rule`);
            }

            return body;
        };

        // resolve each icon's filled version
        const fill = (icon: string): string | undefined => {
            // look up the icon's source, mark and mask
            const source = bodies.get(icon);
            const mark = marks.get(icon);
            const mask = `cut-${icon}`;

            // take a vendored mark, else derive it from the source or the rule
            if (mark !== undefined) {
                return mark;
            } else if (source === undefined) {
                return rules.get(icon)?.fill(fill, resolve, mask);
            } else {
                return Figure.read(source).filled(mask);
            }
        };

        // refuse a mark without an outline, or beside a filled body of the outline's own
        for (const brand of marks.keys()) {
            const source = bodies.get(brand);
            if (source === undefined) {
                throw new TypeError(`brand mark '${brand}' has no outline source`);
            }
            if (Figure.read(source).filled(brand) !== undefined) {
                throw new TypeError(`icon '${brand}' has both a vendored mark and a filled body`);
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
                const filled = name === "core" ? fill(icon) : undefined;
                if (filled !== undefined) {
                    fills.set(icon, IconDrawing.draw(filled));
                }
            } catch (error) {
                throw new Error(`icon '${icon}' fails to draw`, { cause: error });
            }
        }

        // read each app icon's colour version, refusing one without the other
        const colors = new Map<string, IconDrawing>();
        if (name === "app") {
            const directory = join(SOURCE, name, "color");
            for (const icon of outlines.keys()) {
                const path = join(directory, `${icon}.svg`);
                if (!(await files.exists(path))) {
                    throw new TypeError(`app icon '${icon}' has no colour version`);
                }
                colors.set(icon, IconDrawing.readColor(await files.readTextFile(path)));
            }
            for (const entry of await files.readDirectory(directory)) {
                if (!outlines.has(entry.name.slice(0, -".svg".length))) {
                    throw new TypeError(`colour version '${entry.name}' has no app icon`);
                }
            }
        }

        return new IconTier(name, outlines, fills, colors);
    }

    /** Write the module listing the tier's names, filled and app icons by their sheet's prefix. */
    names(): string {
        // take the names, the filled ones by their sheet's prefix
        const outlines = [...this.outlines.keys()];
        const fills = [...this.fills.keys()].map((name) => `fill/${name}`);

        // list the core outlines and fills, or the app icons and their colour versions
        return this.name === "core"
            ? [
                  nameList("ICON_NAMES", "Every core icon's name", outlines),
                  nameList("FILL_ICON_NAMES", "Every filled core icon's name", fills),
              ].join("\n")
            : [
                  nameList(
                      "APP_ICON_NAMES",
                      "Every app icon's name",
                      outlines.map((name) => `app/${name}`),
                  ),
                  nameList(
                      "COLOR_ICON_NAMES",
                      "Every colour app icon's name",
                      [...this.colors.keys()].map((name) => `color/${name}`),
                  ),
              ].join("\n");
    }

    /** Write the module of a sheet: its drawings as SVG symbols by name, one per line. */
    static sheet(drawings: ReadonlyMap<string, IconDrawing>): string {
        // draw each symbol on its own line
        const symbols = [...drawings].map(([name, { body }]) => {
            // prefix the ids, which every symbol of the page's one document shares
            const prefixed = body.replaceAll(/(id="|url\(#)/gu, `$1${name}-`);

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

/** Write a documented constant listing names. */
function nameList(constant: string, described: string, names: readonly string[]): string {
    return `/** ${described}, in name order. */\nexport const ${constant} = ${JSON.stringify(names)} as const;\n`;
}
