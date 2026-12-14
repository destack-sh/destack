import { type BuildReader } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/manifest";
import { testHost } from "@destack/test/host";
import { describeSetting } from "../inspect/index.ts";
import { setting } from "../object/index.ts";
import type { Setting } from "../setting/index.ts";

/** Open a release of the setting package whose graph declares some settings. */
export async function settingRelease(settings: readonly Setting[]): Promise<BuildReader> {
    const declarations = settings.map((declared) => ({
        kind: "setting",
        kindPackageId: setting.package.id,
        name: declared.name,
        description: describeSetting(declared),
    }));

    return await MemoryBuild.of(setting.package, declarations, testHost().crypto);
}
