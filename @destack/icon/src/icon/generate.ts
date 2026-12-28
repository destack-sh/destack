import type { FileSystem } from "@destack/environment";
import { BunEnvironment } from "@destack/environment/bun";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatSource } from "@destack/check";
import { Toolchain } from "@destack/check/toolchain";
import { IconTier } from "./tier.ts";

/** The package's source directory, holding the sheets and one directory per icon tier. */
const SOURCE = dirname(dirname(fileURLToPath(import.meta.url)));

/** Draw the tiers, then write their sheets and their names. */
async function generate(files: FileSystem): Promise<void> {
    // draw the tiers
    const core = await IconTier.read("core", files);
    const app = await IconTier.read("app", files);
    const flag = IconTier.flags();

    // write the sheets' files
    const sheets = IconTier.files(core, app, flag);
    for (const [file, drawings] of sheets) {
        const path = join(SOURCE, "sheet", `${file}.ts`);
        await files.mkdir(dirname(path), { recursive: true });
        await files.writeTextFile(path, IconTier.sheet(drawings));
    }

    // write their imports and the names without a fill
    const modules = {
        files: IconTier.imports([...sheets.keys()]),
        unfilled: IconTier.unfilled(core, app),
    };
    for (const [module, source] of Object.entries(modules)) {
        const path = join(SOURCE, "sheet", `${module}.ts`);
        await files.writeTextFile(path, await formatSource(path, source, Toolchain.workspace()));
    }

    // list each tier's names
    for (const tier of [core, app, flag]) {
        const path = join(SOURCE, tier.name, "catalog", "name.ts");
        await files.writeTextFile(
            path,
            await formatSource(path, tier.names(), Toolchain.workspace()),
        );
    }
}

await generate(BunEnvironment.system.files);
