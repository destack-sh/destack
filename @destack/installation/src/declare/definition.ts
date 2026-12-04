import type { DependencyRelease, PackageBuild, PackageId } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import type { Digest } from "@destack/schema";
import { ObjectDescription, PackageDescription, SERVER_EXPORT } from "@destack/object";

/** The database every space has, which no package declares. */
export const MAIN_DATABASE = "main";

/** List the Destack builds but the root's whose packages serve and store types in a space. */
export async function installableBuilds(
    entries: Readonly<Record<string, DependencyRelease>>,
    root: PackageId,
    read: (packageId: PackageId, manifest: Digest) => Promise<BuildReader>,
): Promise<PackageBuild[]> {
    // list the image's Destack builds other than its root's
    const destack = Object.values(entries).flatMap((entry) =>
        entry.kind === "destack" && entry.package.id !== root
            ? [{ package: entry.package, manifest: entry.manifest }]
            : [],
    );

    // read each build, keeping the installable ones
    const installable = await Promise.all(
        destack.map(async (built) => {
            // read the build's description, types and server export
            const dependency = await read(built.package.id, built.manifest);
            const declared = await PackageDescription.of(dependency);
            const types = await ObjectDescription.read(dependency);
            const isServing = Object.values(dependency.manifest.outputs).some((output) =>
                Object.hasOwn(output.exports, SERVER_EXPORT),
            );

            // take one that describes itself, serves, and stores a type in a space
            const isInstallable =
                declared !== undefined &&
                isServing &&
                types.some((type) => ObjectDescription.isInSpace(type));

            return isInstallable ? [built] : [];
        }),
    );

    return installable.flat();
}
