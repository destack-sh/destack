import type { FileSystem } from "@destack/environment";
import { BunEnvironment } from "@destack/environment/bun";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatSource } from "@destack/check";
import { Toolchain } from "@destack/check/toolchain";
import { IconTier } from "./tier.ts";

/** The engine's packages, whose icons are common. */
const PACKAGES = ["@destack/ui", "@destack/view", "@destack/object"];

/** The repository's directory. */
const REPOSITORY = fileURLToPath(new URL("../../../../", import.meta.url));

/** A quoted name after an icon's property, or as a choice of a condition. */
const QUOTED = /(?<=icon\w*\??\s*[:=]\s*\{?\s*|\?\s*|"\s*:\s*)"([a-z0-9]+(?:-[a-z0-9]+)*)"/giu;

/** Source files that no page runs. */
const UNSHIPPED = /\.(?:scenario|test|example)\.|\/(?:test|example|scenario)\//u;

/** The package's source directory, holding the sheets and one directory per icon tier. */
const SOURCE = dirname(dirname(fileURLToPath(import.meta.url)));

/** Read the names that packages write on lines about icons. */
async function scan(files: FileSystem, packages: readonly string[]): Promise<readonly string[]> {
    // list the source files that pages run
    const sources = await Promise.all(
        packages.map(async (directory) => {
            const source = join(directory, "src");
            const entries = await files.readDirectory(source, { recursive: true });

            return entries.map((entry) => join(source, entry.name));
        }),
    );
    const paths = sources.flat().filter((path) => /\.tsx?$/u.test(path) && !UNSHIPPED.test(path));

    // read the names on each line about icons
    const texts = await Promise.all(paths.map(async (path) => await files.readTextFile(path)));
    const lines = texts.flatMap((text) => text.split("\n")).filter((line) => /icon/iu.test(line));

    return lines.flatMap((line) => [...line.matchAll(QUOTED)].map(([, name = ""]) => name));
}

/** Draw the tiers, then write their sheets and their names, with the common icons of some apps. */
async function generate(files: FileSystem, apps: readonly string[]): Promise<void> {
    // draw the tiers
    const core = await IconTier.read(files);
    const flag = IconTier.flags();

    // collect the common icons, those in the sheet too when no app is given
    const engine = PACKAGES.map((name) => join(REPOSITORY, name));
    const names = await scan(files, [...engine, ...apps]);
    const common = new Set([...names, ...(apps.length === 0 ? await IconTier.common(files) : [])]);

    // write the sheets' files
    const sheets = IconTier.files(core, flag, common);
    for (const [file, drawings] of sheets) {
        const path = join(SOURCE, "sheet", `${file}.ts`);
        await files.mkdir(dirname(path), { recursive: true });
        await files.writeTextFile(path, IconTier.sheet(drawings));
    }

    // write their imports and the names without a fill and those that mirror
    const modules = {
        files: IconTier.imports([...sheets.keys()]),
        unfilled: IconTier.unfilled(core),
        mirrored: IconTier.mirrored(core),
    };
    for (const [module, source] of Object.entries(modules)) {
        const path = join(SOURCE, "sheet", `${module}.ts`);
        await files.writeTextFile(path, await formatSource(path, source, Toolchain.workspace()));
    }

    // list each tier's names
    for (const tier of [core, flag]) {
        const path = join(SOURCE, tier.name, "catalog", "name.ts");
        await files.writeTextFile(
            path,
            await formatSource(path, tier.names(), Toolchain.workspace()),
        );
    }
}

await generate(BunEnvironment.system.files, BunEnvironment.system.process.arguments);
