import { Digest } from "@destack/schema";
import { expect, test } from "@destack/test";
import { DistributionManifest, DistributionPlatform } from "./distribution.ts";
import { PackageId } from "./package.ts";

/** The vault's package. */
const VAULT = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000a1"),
    name: "@destack/vault",
    version: "1.0.0",
};

/** The start page's package. */
const START = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000a2"),
    name: "start",
    version: "2.0.0",
};

/** The images the manifest ships. */
const LOCKS = {
    vaultArm: Digest.parse("a".repeat(64)),
    startArm: Digest.parse("c".repeat(64)),
};

/** An arm64 manifest. */
const ARM: DistributionManifest = {
    releases: [
        { package: VAULT, role: "builtin", images: { "darwin-arm64": LOCKS.vaultArm } },
        { package: START, role: "app", images: { "darwin-arm64": LOCKS.startArm } },
    ],
    isLayered: false,
};

test("refuse releases without images", () => {
    expect(() => DistributionManifest.releases(ARM, "linux-x64")).toThrow(
        new TypeError("'the linux-x64 image of @destack/vault' is missing"),
    );
});

test("read a Bun host's platform", () => {
    expect(DistributionPlatform.of({ os: "darwin", architecture: "arm64" })).toBe("darwin-arm64");
});
