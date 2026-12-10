import type { Host } from "@destack/environment";
import { Digest, nth, present, schema } from "@destack/schema";
import { PackageError } from "../error/index.ts";
import { CLOUD_RUNTIMES, COMPUTER_RUNTIMES, type Runtime } from "../runtime/index.ts";
import { PackageRole } from "./definition.ts";
import { type PackageId, type PackageRelease, PackageVersion } from "./package.ts";

/** The file of a distribution listing the releases it ships, which that release alone reads. */
export const DISTRIBUTION_MANIFEST = "distribution.json";

/** The directory of a distribution with its releases' builds, read in place as a layer. */
export const DISTRIBUTION_LAYER = "releases";

/** The module a Worker's bundle reads its distribution's manifest from, supplied by its deploy. */
export const DISTRIBUTION_MODULE = "destack:distribution";

/** The module a Worker's bundle imports its releases' exports from, supplied by its deploy. */
export const IMPORTS_MODULE = "destack:imports";

/** The platforms an image runs on: a Bun host's `os-architecture`, or workerd. */
const platformSchema = schema.enum([
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
    "win32-arm64",
    "win32-x64",
    "workerd",
]);

/** The platform a distribution's image runs on, as its manifest keys the image. */
export const DistributionPlatform = Object.assign(platformSchema, {
    /** Read the platform of a Bun host. */
    of(host: Pick<Host, "os" | "architecture">): DistributionPlatform {
        return `${host.os}-${host.architecture}`;
    },

    /** Read the runtimes a platform's machines run builds on. */
    targets(platform: DistributionPlatform): readonly Runtime[] {
        return platform === "workerd" ? CLOUD_RUNTIMES : COMPUTER_RUNTIMES;
    },
});
/** The platform a distribution's image runs on. */
export type DistributionPlatform = schema.Infer<typeof platformSchema>;

/** The structure of a distribution's manifest. */
const manifest = schema.object({
    /** The shipped releases, each with what its package is and its image on each platform. */
    releases: schema.array(
        schema.object({
            /** The released package name and version. */
            package: PackageVersion,
            /** What the package is. */
            role: PackageRole,
            /** The digest of the release's image on each platform it ships for. */
            images: schema.partialRecord(platformSchema, Digest),
        }),
    ),
    /** Whether the distribution ships its releases' builds beside the manifest as a layer. */
    isLayered: schema.boolean(),
});

/** The releases a Destack distribution ships, each with its role, wherever their builds lie. */
export const DistributionManifest = Object.assign(manifest, {
    /** Read the distribution a manifest ships on a platform, its builtins by their role. */
    distribution(value: DistributionManifest, platform: DistributionPlatform): Distribution {
        const builtins = value.releases
            .filter((release) => release.role === "builtin")
            .map((release) => release.package.id);

        return new Distribution(DistributionManifest.releases(value, platform), new Set(builtins));
    },

    /** Read the releases with their images on a platform, as machines resolve them. */
    releases(value: DistributionManifest, platform: DistributionPlatform): PackageRelease[] {
        return value.releases.map((release) => ({
            package: release.package,
            image: present(
                release.images[platform],
                `the ${platform} image of ${release.package.name}`,
            ),
        }));
    },
});
/** The releases a Destack distribution ships. */
export type DistributionManifest = schema.Infer<typeof manifest>;

/** The releases a host ships with it, by package: a prefilled cache of its registry. */
export class Distribution {
    /** Every release the host ships, by package. */
    readonly releases: ReadonlyMap<PackageId, PackageRelease>;
    /** The releases the host runs in its own process and provides its apps, by package. */
    readonly builtins: ReadonlyMap<PackageId, PackageRelease>;
    /** The images of every release the host ships, which it trusts to run in its process. */
    readonly images: ReadonlySet<Digest>;

    /** Ship releases, the builtins among them by package. */
    constructor(releases: readonly PackageRelease[], builtins: ReadonlySet<PackageId>) {
        // index the releases and their images
        this.releases = new Map(releases.map((release) => [release.package.id, release]));
        this.images = new Set(releases.map((release) => release.image));

        // take each builtin's release, refusing a builtin the releases lack
        this.builtins = new Map(
            [...builtins].map((packageId) => [
                packageId,
                present(this.releases.get(packageId), `the release of builtin '${packageId}'`),
            ]),
        );
    }

    /** Read the release the host ships of a package, undefined for none. */
    release(packageId: PackageId): PackageRelease | undefined {
        return this.releases.get(packageId);
    }

    /** Read the engine version every release ships at, refusing none or several. */
    version(): string {
        const versions = new Set([...this.releases.values()].map((each) => each.package.version));
        if (versions.size !== 1) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `distribution is invalid: ships versions '${[...versions].join("', '")}', not one`,
            );
        }

        return nth([...versions], 0);
    }
}
