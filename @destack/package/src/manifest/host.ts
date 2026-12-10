import { type Digest, present } from "@destack/schema";
import { PackageError } from "../error/error.ts";
import { BuildImage } from "./image.ts";
import type { BuildManifest } from "./manifest.ts";

/** The builtin builds a host links an app's images to, from the images it ships. */
export class BuildHost {
    /** The builtin build of each package name. */
    readonly builds: ReadonlyMap<string, Digest>;
    /** The links of each shipped build, from the image that ships it. */
    readonly links: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>;

    /** Keep the builtin builds and the links of every shipped build. */
    constructor(
        builds: ReadonlyMap<string, Digest>,
        links: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>,
    ) {
        this.builds = builds;
        this.links = links;
    }

    /** Index the builds of some shipped images, the builtins among them by package name. */
    static async of(
        images: readonly BuildImage[],
        manifest: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildHost> {
        // read each shipped build's links, and the package of each builtin build
        const builds = new Map<string, Digest>();
        const links = new Map<Digest, Readonly<Record<string, Digest>>>();
        for (const image of images) {
            for (const build of BuildImage.builds(image)) {
                links.set(build, BuildImage.links(image, build));
                const read = await manifest(build);
                if (read.role === "builtin") {
                    builds.set(read.package.name, build);
                }
            }
        }

        return new BuildHost(builds, links);
    }

    /** Link the builtins an image leaves to its host, refusing one the host lacks. */
    async link(
        image: BuildImage,
        manifest: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildImage> {
        // link each build to the image's builtins it requires unlinked
        const builds: Record<Digest, Readonly<Record<string, Digest>>> = { ...image.builds };
        const pending = BuildImage.builds(image);
        for (const digest of pending) {
            const own = { ...builds[digest] };
            const required = Object.keys((await manifest(digest)).requires);
            const builtins = required.filter((name) => image.builtins.includes(name));
            for (const name of builtins.filter((each) => own[each] === undefined)) {
                const provided = this.builds.get(name);
                if (provided === undefined) {
                    throw PackageError.of(
                        "BUILD_INVALID",
                        `build '${digest}' is invalid: the host ships no builtin '${name}' it requires`,
                    );
                }
                own[name] = provided;
            }
            builds[digest] = own;

            // add each newly linked builtin build with its own links
            const added = Object.values(own).filter((linked) => builds[linked] === undefined);
            for (const linked of added) {
                builds[linked] = present(this.links.get(linked), `the links of build '${linked}'`);
                pending.push(linked);
            }
        }

        return BuildImage.of(image.root, builds);
    }
}
