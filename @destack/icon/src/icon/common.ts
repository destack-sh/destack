import { BunEnvironment } from "@destack/environment/bun";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatSource } from "@destack/check";
import { Toolchain } from "@destack/check/toolchain";
import { ALIASES } from "../core/catalog/alias.ts";
import { ICON_NAMES } from "../core/catalog/name.ts";

/** The module listing the common icons. */
const COMMON_PATH = fileURLToPath(new URL("../sheet/common.ts", import.meta.url));

/** The directories of the engine's packages, below the repository. */
const PACKAGES = ["@destack/ui", "@destack/view", "@destack/object"];

/** The repository's directory. */
const REPOSITORY = fileURLToPath(new URL("../../../../", import.meta.url));

/** A quoted name on a line about icons. */
const QUOTED = /"([a-z0-9]+(?:-[a-z0-9]+)*)"/gu;

/** Source files that no page runs. */
const UNSHIPPED = /\.(?:scenario|test|example)\.|\/(?:test|example|scenario)\//u;

/** List the icons the engine and some apps name in their source, as the common ones. */
async function list(directories: readonly string[]): Promise<void> {
    // read the source files
    const { files } = BunEnvironment.system;
    const names = new Set<string>([...ICON_NAMES, ...Object.keys(ALIASES)]);
    const found = new Set<string>();
    for (const directory of directories) {
        const source = join(directory, "src");
        const entries = await files.readDirectory(source, { recursive: true });
        const paths = entries
            .map((entry) => join(source, entry.name))
            .filter((path) => /\.tsx?$/u.test(path) && !UNSHIPPED.test(path));
        for (const path of paths) {
            // take each icon's name on a line about icons
            const lines = (await files.readTextFile(path)).split("\n");
            const quoted = lines
                .filter((line) => /icon/iu.test(line))
                .flatMap((line) => [...line.matchAll(QUOTED)].map(([, name = ""]) => name));
            for (const name of quoted.filter((each) => names.has(each))) {
                found.add(name);
            }
        }
    }

    // write them in name order
    const source = `/** The core icons the engine and its apps draw. */\nexport const COMMON: readonly string[] = ${JSON.stringify([...found].toSorted())};\n`;
    await files.writeTextFile(
        COMMON_PATH,
        await formatSource(COMMON_PATH, source, Toolchain.workspace()),
    );
}

/** The directories of the apps. */
const apps = BunEnvironment.system.process.arguments;

// refuse a list without the apps, which would drop their icons
if (apps.length === 0) {
    throw new TypeError("common icons are invalid: pass the directory of each app");
}
await list([...PACKAGES.map((name) => join(REPOSITORY, name)), ...apps]);
