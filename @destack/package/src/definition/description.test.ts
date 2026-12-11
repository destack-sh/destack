import { expect, refusal, test } from "@destack/test";
import { PackageJson } from "./description.ts";

test("list runtime dependencies and peers", () => {
    // declare a dependency, a peer, an optional dependency, an optional peer, and one its metadata alone lists
    const declared = {
        dependencies: { zod: "4.6.5" },
        peerDependencies: { "solid-js": "2.0.0", vite: "8.0.0", zod: "4.6.5" },
        optionalDependencies: { sharp: "0.34.0" },
        peerDependenciesMeta: { vite: { optional: true }, typescript: { optional: true } },
    };

    // count a peer the package also requires as a dependency only
    expect({
        names: PackageJson.runtimeDependencies(declared),
        peers: PackageJson.peers(declared),
        optional: ["zod", "solid-js", "vite", "sharp", "typescript"].map((name) =>
            PackageJson.isOptional(declared, name),
        ),
    }).toEqual({
        names: ["zod", "sharp", "solid-js", "vite", "typescript"],
        peers: ["solid-js", "vite", "typescript"],
        optional: [false, false, true, true, true],
    });
});

test("release workspace dependencies", () => {
    const authored = {
        name: "@example/notes",
        dependencies: { "@destack/object": "workspace:*", zod: "4.1.0" },
        peerDependencies: {
            "@destack/view": "workspace:^",
            "@destack/style": "workspace:*",
            "@destack/object": "workspace:*",
        },
        peerDependenciesMeta: { "@destack/style": { optional: true } },
        optionalDependencies: { "@destack/sync": "workspace:*" },
        devDependencies: { "@destack/test": "workspace:*" },
    };
    expect(
        PackageJson.release(authored, {
            "@destack/object": "2026.11.2",
            "@destack/view": "2026.11.3-dev",
        }),
    ).toEqual({
        name: "@example/notes",
        dependencies: { "@destack/object": "latest", zod: "4.1.0" },
        peerDependencies: {
            "@destack/view": "*",
            "@destack/style": "*",
            "@destack/object": ">=2026.11.2",
        },
        peerDependenciesMeta: { "@destack/style": { optional: true } },
        optionalDependencies: { "@destack/sync": "latest" },
        devDependencies: { "@destack/test": "latest" },
    });
});

test("refuse a share outside the package and its runtime dependencies", async () => {
    // accept the declared ones, refuse the dev dependency by name
    expect({
        accepted: await refusal(() =>
            PackageJson.requireSingletons(withSingletons(["@example/view", "solid-js", "vite"])),
        ),
        refused: await refusal(() =>
            PackageJson.requireSingletons(withSingletons(["solid-js", "zod"])),
        ),
    }).toEqual({
        accepted: "done",
        refused: [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "singleton 'zod' of '@example/view' is invalid: not a runtime dependency",
        ],
    });
});

/** Read a view library's package file with some singletons. */
function withSingletons(singletons: string[]): PackageJson {
    return PackageJson.parse({
        package: {
            id: "package-00000000-0000-7000-8000-00000000b002",
            name: "@example/view",
            version: "2026.12.0",
        },
        definition: {
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-00000000-0000-7000-8000-00000000b002",
            role: "library",
            language: "typescript",
            singletons,
        },
        bin: {},
        dependencies: { "solid-js": "2.0.3" },
        peerDependencies: { vite: "8.4.1" },
        peerDependenciesMeta: {},
        optionalDependencies: {},
        engines: {},
        devDependencies: { zod: "4.6.7" },
    });
}
