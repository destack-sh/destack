import { testSimulation } from "@destack/test/world";
import { expect, test } from "@destack/test";
import type { Crypto } from "@destack/environment";
import { type Digest, present } from "@destack/schema";
import { PackageId, type PackageRole } from "../definition/index.ts";
import { BuildHost } from "./host.ts";
import { BuildImage } from "./image.ts";
import type { BuildManifest } from "./manifest.ts";
import { MemoryBuild } from "./memory.ts";

/** The id of each package the tests build. */
const IDS = new Map([
    ["@example/app", PackageId.parse("package-00000000-0000-7000-8000-00000000a001")],
    ["@example/view", PackageId.parse("package-00000000-0000-7000-8000-00000000a002")],
    ["@example/icon", PackageId.parse("package-00000000-0000-7000-8000-00000000a003")],
    ["@example/kit", PackageId.parse("package-00000000-0000-7000-8000-00000000a004")],
]);

test("link an app to the host's build of a package its builtins reach", async () => {
    // build a builtin view over icons 2, and an app built earlier over view and icons 1
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const manifests = new Map<Digest, BuildManifest>();
    const write = writer(crypto, manifests);
    const icon1 = await write("@example/icon", "2026.1.0", "library");
    const icon2 = await write("@example/icon", "2026.2.0", "library");
    const view = await write("@example/view", "2026.2.0", "builtin", ["@example/icon"]);
    const app = await write("@example/app", "2026.1.0", "app", ["@example/view", "@example/icon"]);

    // ship the view with icons 2, and leave the view to the host in the app's image
    const read = async (digest: Digest) => present(manifests.get(digest), `build '${digest}'`);
    const host = await BuildHost.of(
        [BuildImage.of(view, { [view]: { "@example/icon": icon2 }, [icon2]: {} })],
        read,
    );
    const image = BuildImage.of(app, { [app]: { "@example/icon": icon1 }, [icon1]: {} }, [
        "@example/view",
    ]);

    // expect one build of the icons, the host's, as a page loads one build of each package
    expect(await host.link(image, read)).toEqual(
        BuildImage.of(app, {
            [app]: { "@example/icon": icon2, "@example/view": view },
            [view]: { "@example/icon": icon2 },
            [icon2]: {},
        }),
    );
});

test("link an app to the host's build of a library it ships", async () => {
    // build a kit shipped by the host over icons 2, and an app built earlier over kit 1 and icons 1
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const manifests = new Map<Digest, BuildManifest>();
    const write = writer(crypto, manifests);
    const icon1 = await write("@example/icon", "2026.1.0", "library");
    const icon2 = await write("@example/icon", "2026.2.0", "library");
    const kit1 = await write("@example/kit", "2026.1.0", "library", ["@example/icon"]);
    const kit2 = await write("@example/kit", "2026.2.0", "library", ["@example/icon"]);
    const app = await write("@example/app", "2026.1.0", "app", ["@example/kit"]);

    // ship kit 2, and keep kit 1 and icons 1 in the app's image
    const read = async (digest: Digest) => present(manifests.get(digest), `build '${digest}'`);
    const host = await BuildHost.of(
        [BuildImage.of(kit2, { [kit2]: { "@example/icon": icon2 }, [icon2]: {} })],
        read,
    );
    const image = BuildImage.of(app, {
        [app]: { "@example/kit": kit1 },
        [kit1]: { "@example/icon": icon1 },
        [icon1]: {},
    });

    // expect the host's kit and icons alone, as the app's builds of them leave the image
    expect(await host.link(image, read)).toEqual(
        BuildImage.of(app, {
            [app]: { "@example/kit": kit2 },
            [kit2]: { "@example/icon": icon2 },
            [icon2]: {},
        }),
    );
});

/** Write builds of packages in memory, recording each manifest by digest. */
function writer(crypto: Crypto, manifests: Map<Digest, BuildManifest>) {
    return async (
        name: string,
        version: string,
        role: PackageRole,
        requires: readonly string[] = [],
    ): Promise<Digest> => {
        // identify each package by its fixed id
        const id = present(IDS.get(name), `the id of '${name}'`);
        const reader = await MemoryBuild.of({ id, name, version }, [], crypto, {
            role,
            requires: Object.fromEntries(requires.map((each) => [each, "*"])),
        });
        const digest = await reader.digest();
        manifests.set(digest, reader.manifest);

        return digest;
    };
}
