/// <reference path="./supplied.d.ts" />
import type { Digest } from "@destack/schema";
import { DistributionManifest } from "../definition/distribution.ts";
import { PackageError } from "../error/index.ts";

/** The distribution a Worker's deploy supplies to its bundle as `destack:distribution`. */
export const WorkerdDistribution = {
    /** Read the supplied manifest, at run time, as only the deploy's bundle has it. */
    async read(): Promise<DistributionManifest> {
        const supplied: { readonly default: unknown } = await import("destack:distribution");

        return DistributionManifest.parse(supplied.default);
    },

    /** Import an export of a shipped image's root, absent where the deploy left it out. */
    async import(manifest: DistributionManifest, image: Digest, subpath: string): Promise<unknown> {
        // refuse an image the distribution does not ship
        const release = DistributionManifest.releases(manifest, "workerd").find(
            (each) => each.image === image,
        );
        if (release === undefined) {
            throw PackageError.of(
                "EXPORT_INVALID",
                `image '${image}' is invalid: the distribution must ship it`,
            );
        }

        // load the export from the supplied imports
        const imports = (await import("destack:imports")).default;
        const load = imports[`${release.package.name}${subpath.slice(1)}`];

        return await load?.();
    },
};
