import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FileSystem } from "@destack/environment";
import type { Metadata, Targets } from "@tufjs/models";
import { TargetCustom } from "@destack/update/release";
import type { Catalog, CatalogDistribution } from "../distribution/catalog.ts";
import { DESCRIPTION_PATH } from "./layout.ts";
import { downloadNameOf, INSTALLER_FORMATS, InstallerFormat } from "../distribution/catalog.ts";

/** A signed target path of a target or installer name with its archive or installer extension. */
const TARGET_PATH = new RegExp(
    `^([a-z0-9_-]+)\\.(json|tar\\.gz|${INSTALLER_FORMATS.join("|")})$`,
    "u",
);

/** Generate download links and bootstrap installers from signed target metadata. */
export async function writeBootstrap(
    directory: string,
    targets: Metadata<Targets>,
    url: URL,
    files: FileSystem,
): Promise<void> {
    // derive downloads and bootstrap URLs from the signed target descriptions
    const downloads: Record<string, CatalogDistribution> = {};
    const cases: string[] = [];
    const versions = new Set<string>();
    for (const [path, file] of Object.entries(targets.signed.targets)) {
        // leave out the descriptions, which the next release reads
        if (path === DESCRIPTION_PATH) {
            continue;
        }

        // read its target and format
        const [, target, format] = TARGET_PATH.exec(path) ?? [];
        if (target === undefined || format === undefined) {
            throw new Error(`invalid target path: '${path}'`);
        }

        // leave out a release's manifest, which updaters read and people never download
        if (format === "json") {
            continue;
        }

        // address the download by its digest
        const sha256 = file.hashes["sha256"];
        if (sha256 === undefined || !/^[a-f0-9]{64}$/u.test(sha256)) {
            throw new Error("invalid distribution digest");
        }
        const download = new URL(`targets/${sha256}.${path}`, url).href;
        const { version } = TargetCustom.parse(file.unrecognizedFields["custom"]);
        const distribution = (downloads[target] ??= { installers: {} });
        const entry = {
            version,
            url: download,
            sha256,
            size: file.length,
            name: downloadNameOf(target, format),
        };
        versions.add(version);

        // list an archive and its installer case
        if (format === "tar.gz") {
            distribution.archive = entry;
            cases.push(`    ${target}/${format}) url='${download}'; sha256='${sha256}' ;;`);
        }
        // list a native installer under its format
        else {
            distribution.installers[InstallerFormat.parse(format)] = entry;
        }
    }

    // publish only a complete single-version selection
    const [version] = versions;
    if (versions.size !== 1 || version === undefined) {
        throw new Error("catalog requires one release version across all targets");
    }
    const catalog: Catalog = { version, downloads };

    // publish the catalog for browser selection and the installers for terminal setup
    await files.writeTextFile(
        join(directory, "downloads.json"),
        JSON.stringify(catalog, null, 4) + "\n",
    );
    const shell = await files.readTextFile(
        fileURLToPath(new URL("../installer/install.sh", import.meta.url)),
    );
    await files.writeTextFile(
        join(directory, "install"),
        shell.replace("# __DISTRIBUTIONS__", cases.join("\n")),
    );
}
