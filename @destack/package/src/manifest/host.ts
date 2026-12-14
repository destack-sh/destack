import { type Digest, present } from "@destack/schema";
import { PackageError } from "../error/error.ts";
import { BuildImage } from "./image.ts";
import { BuildManifest } from "./manifest.ts";

/** The builds a host links an app's images to: its builtins, its libraries and what they reach. */
export class BuildHost {
    /** The build of each Destack package the host's builtins and libraries reach, by name. */
    readonly builds: ReadonlyMap<string, Digest>;
    /** The links of each shipped build, from the image that ships it. */
    readonly links: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>;

    /** Keep the builds the host reaches and the links of every shipped build. */
    constructor(
        builds: ReadonlyMap<string, Digest>,
        links: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>,
    ) {
        this.builds = builds;
        this.links = links;
    }

    /** Index each package some shipped images' builtins and libraries reach, by name. */
    static async of(
        images: readonly BuildImage[],
        manifest: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildHost> {
        // read each shipped build's links, each builtin build, and each shipped library
        const shipped: Digest[] = [];
        const links = new Map<Digest, Readonly<Record<string, Digest>>>();
        for (const image of images) {
            for (const build of BuildImage.builds(image)) {
                links.set(build, BuildImage.links(image, build));
                const { role } = await manifest(build);
                if (role === "builtin" || (role === "library" && build === image.root)) {
                    shipped.push(build);
                }
            }
        }

        // index each Destack package they reach by name, as a page loads one build of each
        const builds = new Map<string, Digest>();
        const reached = new Set(shipped);
        for (const build of reached) {
            const read = await manifest(build);
            if (BuildManifest.isPackage(read)) {
                const { name } = read.package;
                if ((builds.get(name) ?? build) !== build) {
                    throw PackageError.of(
                        "BUILD_INVALID",
                        `host is invalid: it reaches two builds of package '${name}'`,
                    );
                }
                builds.set(name, build);
            }
            for (const linked of Object.values(
                present(links.get(build), `the links of build '${build}'`),
            )) {
                reached.add(linked);
            }
        }

        return new BuildHost(builds, links);
    }

    /** Link an image to its host's builtins and to the host's build of each package it reaches. */
    async link(
        image: BuildImage,
        manifest: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildImage> {
        // link each build to the host's build of each package the host reaches, and to its builtins
        const builds: Record<Digest, Readonly<Record<string, Digest>>> = { ...image.builds };
        const pending = BuildImage.builds(image);
        for (const digest of pending) {
            const own = Object.fromEntries(
                Object.entries(present(builds[digest], `the links of build '${digest}'`)).map(
                    ([name, linked]) => [name, this.builds.get(name) ?? linked],
                ),
            );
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

        // keep the builds the root reaches, leaving out the image's own builds the host replaced
        return BuildImage.at(BuildImage.of(image.root, builds), image.root);
    }
}
