import type { FileSystem } from "@destack/environment";
import { BunEnvironment } from "@destack/environment/bun";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatSource } from "@destack/check";
import { Toolchain } from "@destack/check/toolchain";
import { IconDrawing } from "./icon.ts";
import { RULES, type Rule } from "../core/rule/rule.ts";
import { Figure } from "../path/path.ts";

/** The package's source directory, holding one directory per icon tier. */
const SOURCE = dirname(dirname(fileURLToPath(import.meta.url)));

/** The outputs of each icon tier: modules and symbol files, and filled modules for core icons. */
const TIERS = {
    core: ["icon", "fill", "symbol"],
    app: ["icon", "symbol"],
} as const;

/** Write one module per icon of a tier from its SVG source, and return the icons' names. */
async function generate(tier: keyof typeof TIERS, files: FileSystem): Promise<readonly string[]> {
    // locate the tier's sources
    const drawings = join(SOURCE, tier, "drawing");

    // list the sources in name order
    const entries = await files.readDirectory(drawings);
    const sources = entries
        .map((entry) => entry.name)
        .filter((file) => file.endsWith(".svg"))
        .toSorted();

    // replace the modules
    for (const version of TIERS[tier]) {
        const directory = join(SOURCE, tier, version);
        if (await files.exists(directory)) {
            await files.remove(directory, { recursive: true });
        }
        await files.mkdir(directory);
    }

    // read each source's body
    const bodies = new Map<string, string>();
    for (const file of sources) {
        bodies.set(
            file.slice(0, -".svg".length),
            IconDrawing.strip(await files.readTextFile(join(drawings, file))),
        );
    }

    // read each vendored brand mark, the filled version of its brand icon
    const marks = new Map<string, string>();
    const vendored = join(SOURCE, tier, "vendor", "brand");
    if (await files.exists(vendored)) {
        for (const entry of await files.readDirectory(vendored)) {
            if (entry.name.endsWith(".svg")) {
                const name = `brand-${entry.name.slice(0, -".svg".length)}`;
                marks.set(name, Figure.mark(await files.readTextFile(join(vendored, entry.name))));
            }
        }
    }

    // resolve each icon to its source, else to its rule applied to the icons it builds on
    const rules: ReadonlyMap<string, Rule> = tier === "core" ? RULES : new Map<string, Rule>();
    const resolve = (name: string): string => {
        const body = bodies.get(name) ?? rules.get(name)?.draw(resolve);
        if (body === undefined) {
            throw new TypeError(`icon '${name}' has neither a source nor a rule`);
        }

        return body;
    };
    // resolve each icon's filled version, where it has one
    const fill = (name: string): string | undefined => {
        // look up the icon's source, mark and mask
        const source = bodies.get(name);
        const mark = marks.get(name);
        const mask = `cut-${name}`;

        // take a vendored mark, else derive the filled version from the source or the rule
        if (mark !== undefined) {
            return mark;
        } else if (source === undefined) {
            return rules.get(name)?.fill(fill, resolve, mask);
        } else {
            return Figure.read(source).filled(mask);
        }
    };

    // refuse a mark without an outline, or beside a filled body of the outline's own
    for (const name of marks.keys()) {
        const source = bodies.get(name);
        if (source === undefined) {
            throw new TypeError(`brand mark '${name}' has no outline source`);
        }
        if (Figure.read(source).filled(name) !== undefined) {
            throw new TypeError(`icon '${name}' has both a vendored mark and a filled body`);
        }
    }
    for (const name of rules.keys()) {
        if (bodies.has(name)) {
            throw new TypeError(`icon '${name}' has both a source and a rule`);
        }
    }

    // write each icon's module, and its filled version's where it has one
    const names = [...bodies.keys(), ...rules.keys()].toSorted();
    for (const name of names) {
        // draw both versions, naming the icon when either fails
        let outline: string;
        let filled: string | undefined;
        try {
            outline = resolve(name);
            filled = tier === "core" ? fill(name) : undefined;
        } catch (error) {
            throw new Error(`icon '${name}' fails to draw`, { cause: error });
        }

        // write the outline module
        await write(
            join(SOURCE, tier, "icon", `${name}.ts`),
            `the ${name} ${tier} icon`,
            outline,
            files,
        );

        // write the icon's symbol file, which a view draws an icon by name from
        const symbol = `<symbol id="icon" viewBox="0 0 24 24">${IconDrawing.draw(outline).body}</symbol>`;
        await files.writeTextFile(
            join(SOURCE, tier, "symbol", `${name}.svg`),
            `<svg xmlns="http://www.w3.org/2000/svg">${symbol}</svg>\n`,
        );

        // write the filled module where it has one
        if (filled !== undefined) {
            await write(
                join(SOURCE, tier, "fill", `${name}.ts`),
                `the filled ${name} ${tier} icon`,
                filled,
                files,
            );
        }
    }

    return names;
}

/** Write a module exporting a drawing, described as what it draws. */
async function write(
    path: string,
    described: string,
    body: string,
    files: FileSystem,
): Promise<void> {
    const drawn = IconDrawing.draw(body);
    const source = `import type { IconDrawing } from "../../icon/icon.ts";\n\n/** The SVG body of ${described}. */\nconst icon = ${JSON.stringify(drawn)} satisfies IconDrawing;\n\nexport default icon;\n`;
    await files.writeTextFile(path, await formatSource(path, source, Toolchain.workspace()));
}

/** Write the module listing every icon name of a tier, which names validate against. */
async function writeNames(
    tier: keyof typeof TIERS,
    names: readonly string[],
    files: FileSystem,
): Promise<void> {
    // list the names as one constant in the tier's catalog
    const path = join(SOURCE, tier, "catalog", "name.ts");
    const constant = tier === "core" ? "ICON_NAMES" : "APP_ICON_NAMES";
    const source = `/** Every ${tier} icon's name, in name order. */\nexport const ${constant} = ${JSON.stringify(names)} as const;\n`;
    await files.writeTextFile(path, await formatSource(path, source, Toolchain.workspace()));
}

// generate both tiers and their names
for (const tier of ["core", "app"] as const) {
    await writeNames(
        tier,
        await generate(tier, BunEnvironment.system.files),
        BunEnvironment.system.files,
    );
}
