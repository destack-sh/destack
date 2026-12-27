import { type PackageId, PackageName } from "@destack/package";
import { BuildManifest } from "@destack/package/manifest";
import { BuildError } from "../error/index.ts";

/** Where builds come from, which decides the builds that may bring attached files. */
export class BuildOrigin {
    /** The name in refusals. */
    readonly #name: string;
    /** Report whether a build comes from the origin. */
    readonly #includes: (manifest: BuildManifest) => boolean;

    /** Create an origin of its name and its builds. */
    private constructor(name: string, includes: (manifest: BuildManifest) => boolean) {
        this.#name = name;
        this.#includes = includes;
    }

    /** A machine that builds for its stores: the host itself, or the runner of a space. */
    static readonly machine = new BuildOrigin("machine", () => true);

    /** The forge of one package. */
    static package(id: PackageId): BuildOrigin {
        return new BuildOrigin(
            id,
            (manifest) => BuildManifest.isPackage(manifest) && manifest.package.id === id,
        );
    }

    /** A publisher of an account, by the account's handle. */
    static account(handle: string): BuildOrigin {
        return new BuildOrigin(
            `@${handle}`,
            (manifest) =>
                BuildManifest.isPackage(manifest) &&
                PackageName.split(manifest.package.name).handle === handle,
        );
    }

    /** Refuse a build of another origin. */
    require(manifest: BuildManifest): void {
        if (!this.#includes(manifest)) {
            throw BuildError.of(
                "ORIGIN_DENIED",
                `build of '${manifest.package.name}' is forbidden: another origin than '${this.#name}'`,
            );
        }
    }
}
