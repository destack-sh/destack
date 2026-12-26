import { type BuildReader } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/manifest";
import { nth } from "@destack/schema";
import { testHost } from "@destack/test/host";
import { describeSetting } from "../inspect/index.ts";
import { setting } from "../object/index.ts";
import type { Setting } from "../setting/index.ts";

/** Open a release of the package of some settings, whose graph declares them. */
export async function settingRelease(settings: readonly Setting[]): Promise<BuildReader> {
    // describe the settings as a build does
    const declarations = settings.map((declared) => ({
        kind: "setting",
        kindPackageId: setting.package.id,
        name: declared.name,
        description: describeSetting(declared),
    }));

    // stamp the build as their package
    const { package: owner } = nth(settings, 0);

    return await MemoryBuild.of(owner, declarations, testHost().crypto);
}
