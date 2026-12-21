import type { FileSystem } from "@destack/environment";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { IconDrawing, IconSheetName } from "./icon.ts";
import { ALIASES } from "../core/catalog/alias.ts";
import type { IconSheetFile } from "../sheet/files.ts";
import { IconLibrary } from "../library/library.ts";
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

    /** Create a tier from its drawn icons. */
    constructor(
        name: IconTierName,
        outlines: ReadonlyMap<string, IconDrawing>,
        fills: ReadonlyMap<string, IconDrawing>,
    ) {
        // take the tier and its drawings
        this.name = name;
        this.outlines = outlines;
        this.fills = fills;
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
                const filled = fill(icon);
                if (filled !== undefined) {
                    fills.set(icon, IconDrawing.draw(filled));
                }
            } catch (error) {
                throw new Error(`icon '${icon}' fails to draw`, { cause: error });
            }
        }

        return new IconTier(name, outlines, fills);
    }

    /** Write the module listing the tier's names, filled and app icons by their sheet's prefix. */
    names(): string {
        // take the names, the filled ones by their sheet's prefix
        const outlines = [...this.outlines.keys()];
        const fills = [...this.fills.keys()].map((name) => `fill/${name}`);

        // list the core outlines and fills, or the app icons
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
                      "FILL_APP_ICON_NAMES",
                      "Every filled app icon's name",
                      [...this.fills.keys()].map((name) => `fill/app/${name}`),
                  ),
              ].join("\n");
    }

    /** Name each drawing, a core one by its other names too. */
    #named(drawings: ReadonlyMap<string, IconDrawing>): ReadonlyMap<string, IconDrawing> {
        // draw an icon again under each other name
        const others = Object.entries(this.name === "core" ? ALIASES : {}).flatMap(
            ([alias, name]) => {
                const drawing = drawings.get(name);

                return drawing === undefined ? [] : [[alias, drawing] as const];
            },
        );

        return new Map([...drawings, ...others]);
    }

    /** Split the core and app tiers' drawings by sheet file, app fills by their app name. */
    static files(
        core: IconTier,
        app: IconTier,
    ): ReadonlyMap<IconSheetFile, ReadonlyMap<string, IconDrawing>> {
        // file each app fill beside the core fills, under its app name
        const sheets: Record<IconSheetName, readonly (readonly [string, IconDrawing])[]> = {
            core: [...core.#named(core.outlines)],
            fill: [
                ...core.#named(core.fills),
                ...[...app.fills].map(([name, drawing]) => [`app/${name}`, drawing] as const),
            ],
            app: [...app.outlines],
        };

        // collect each file's drawings in name order
        const files = new Map<IconSheetFile, Map<string, IconDrawing>>();
        for (const sheet of IconSheetName.options) {
            for (const [name, drawing] of sheets[sheet].toSorted(byName)) {
                const file = IconLibrary.file(sheet, name);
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
    static unfilled(core: IconTier, app: IconTier): string {
        // list the outlines of each tier its fills lack
        const outlined = [
            ...[...core.#named(core.outlines).keys()].filter(
                (name) => !core.#named(core.fills).has(name),
            ),
            ...[...app.outlines.keys()]
                .filter((name) => !app.fills.has(name))
                .map((name) => `app/${name}`),
        ];

        return nameList(
            "UNFILLED",
            "Every icon's name without a filled version",
            outlined.toSorted(),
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
