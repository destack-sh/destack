import { InstallationVersion } from "@destack/object";
import { PackageId, PackageRelease } from "@destack/package";
import type { Digest } from "@destack/schema";
import { StackError } from "@destack/stack/error";

/** The releases a host ships with it, by package: a prefilled cache of its registry. */
export class Distribution {
    /** Every release the host ships, by package. */
    readonly #releases: ReadonlyMap<PackageId, PackageRelease>;
    /** The releases the host runs in its own process and provides its apps, by package. */
    readonly #builtins: Map<PackageId, PackageRelease>;
    /** The images of every release the host ships, which it trusts to run in its process. */
    readonly #images: Set<Digest>;

    /** Ship some releases, some of them builtins the host runs in its process. */
    constructor(
        releases: readonly PackageRelease[],
        builtins: ReadonlyMap<PackageId, PackageRelease>,
    ) {
        this.#releases = new Map(releases.map((each) => [PackageId.parse(each.package.id), each]));
        this.#builtins = new Map(builtins);
        this.#images = new Set([...releases, ...builtins.values()].map((each) => each.image));
    }

    /** The releases the host ships, by package. */
    get releases(): ReadonlyMap<PackageId, PackageRelease> {
        return this.#releases;
    }

    /** The releases the host runs in its own process, by package. */
    get builtins(): ReadonlyMap<PackageId, PackageRelease> {
        return this.#builtins;
    }

    /** The images of every release the host ships, which it trusts to run in its process. */
    get images(): ReadonlySet<Digest> {
        return this.#images;
    }

    /** Read the release the host ships of a package, its builtin first. */
    release(packageId: PackageId): PackageRelease | undefined {
        return this.#builtins.get(packageId) ?? this.#releases.get(packageId);
    }

    /** Read the release the host ships of a package, refusing a package it ships none of. */
    require(packageId: PackageId): PackageRelease {
        const release = this.release(packageId);
        if (release === undefined) {
            throw StackError.of(
                "TARGET_BLOCKED",
                `cannot follow the distribution's release of '${packageId}': this machine provides none`,
            );
        }

        return release;
    }

    /** Report whether a selection runs the host's release: the distribution's or its version. */
    follows(packageId: PackageId, selection: InstallationVersion): boolean {
        const release = this.release(packageId);

        return (
            InstallationVersion.isDistribution(selection) ||
            (selection.kind === "release" && selection.version === release?.package.version)
        );
    }

    /** Link a package's release in place of the earlier one, as a newer distribution does. */
    link(release: PackageRelease): void {
        // replace the earlier release's image with this one's
        const id = PackageId.parse(release.package.id);
        const replaced = this.#builtins.get(id);
        if (replaced !== undefined) {
            this.#images.delete(replaced.image);
        }
        this.#builtins.set(id, release);
        this.#images.add(release.image);
    }
}
