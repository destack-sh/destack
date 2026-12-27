import { type Digest, found, present, Version } from "@destack/schema";
import { PackageError } from "../error/error.ts";
import { BuildImage } from "./image.ts";
import { BuildManifest } from "./manifest.ts";

/** The builds a host links an app's images to: its builtins, its libraries and what they reach. */
export class BuildHost {
    /** The build of each Destack package the host's builtins and libraries reach, by name. */
    readonly builds: ReadonlyMap<string, Digest>;
    /** The links of each build of the host's images. */
    readonly links: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>;

    /** Keep the host's package builds and the links of its images' builds. */
    constructor(
        builds: ReadonlyMap<string, Digest>,
        links: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>,
    ) {
        this.builds = builds;
        this.links = links;
    }

    /** Index the packages that the images' builtins and libraries reach, by name. */
    static async of(
        images: readonly BuildImage[],
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildHost> {
        // read each build once, side by side
        const digests = new Set(images.flatMap((image) => BuildImage.builds(image)));
        const manifests = new Map(
            await Promise.all(
                [...digests].map(async (build) => [build, await read(build)] as const),
            ),
        );

        // read each build's links, and take the builtins and root libraries as roots
        const roots: Digest[] = [];
        const links = new Map<Digest, Readonly<Record<string, Digest>>>();
        for (const image of images) {
            for (const build of BuildImage.builds(image)) {
                links.set(build, BuildImage.links(image, build));
                const { role } = found(manifests, build);
                if (role === "builtin" || (role === "library" && build === image.root)) {
                    roots.push(build);
                }
            }
        }

        // index each Destack package the roots reach by name
        const builds = new Map<string, Digest>();
        const queue = new Set(roots);
        for (const build of queue) {
            const manifest = found(manifests, build);
            if (BuildManifest.isPackage(manifest)) {
                const { name } = manifest.package;
                const known = builds.get(name);
                if (known !== undefined && known !== build) {
                    throw PackageError.of(
                        "BUILD_INVALID",
                        `host is invalid: it reaches two builds of package '${name}'`,
                    );
                }
                builds.set(name, build);
            }
            for (const link of Object.values(
                present(links.get(build), `the links of build '${build}'`),
            )) {
                queue.add(link);
            }
        }

        return new BuildHost(builds, links);
    }

    /** Link an image to the host's builds. */
    async link(
        image: BuildImage,
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildImage> {
        // skip reading manifests when the host ships no builds and the image requires no builtins
        if (this.builds.size === 0 && image.builtins.length === 0) {
            return BuildImage.at(image, image.root);
        }

        // read the image's builds side by side
        const manifests = new Map(
            await Promise.all(
                BuildImage.builds(image).map(async (build) => [build, await read(build)] as const),
            ),
        );

        // link each build to the host's builds
        const builds: Record<Digest, Readonly<Record<string, Digest>>> = { ...image.builds };
        const pending = BuildImage.builds(image);
        for (const digest of pending) {
            // read a host's build as the links bring it in
            const manifest = manifests.get(digest) ?? (await read(digest));
            const own: Record<string, Digest> = {};
            for (const [name, link] of Object.entries(
                present(builds[digest], `the links of build '${digest}'`),
            )) {
                own[name] = (await this.#resolve(digest, manifest, name, read)) ?? link;
            }
            const required = Object.keys(manifest.requires);
            const builtins = required.filter((name) => image.builtins.includes(name));
            for (const name of builtins.filter((each) => own[each] === undefined)) {
                const provided = await this.#resolve(digest, manifest, name, read);
                if (provided === undefined) {
                    throw PackageError.of(
                        "BUILD_INVALID",
                        `build '${digest}' is invalid: the host ships no builtin '${name}' it requires`,
                    );
                }
                own[name] = provided;
            }
            builds[digest] = own;

            // add each host build the links bring in, with its own links
            const missing = Object.values(own).filter((link) => builds[link] === undefined);
            for (const link of missing) {
                builds[link] = present(this.links.get(link), `the links of build '${link}'`);
                pending.push(link);
            }
        }

        // drop the builds the root no longer reaches
        return BuildImage.at(BuildImage.of(image.root, builds), image.root);
    }

    /** Resolve a package a build links to the host's build, refusing one outside its range. */
    async #resolve(
        digest: Digest,
        manifest: BuildManifest,
        name: string,
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<Digest | undefined> {
        // take none when the host has no build of the package
        const build = this.builds.get(name);
        if (build === undefined) {
            return undefined;
        }

        // refuse the host's version when the build's range does not meet it
        const candidate = await read(build);
        if (!BuildManifest.isPackage(candidate)) {
            throw PackageError.of("BUILD_INVALID", `host build '${build}' is invalid: no package`);
        }
        const { version } = candidate.package;
        const range = present(
            manifest.requires[name],
            `the range of '${name}' in build '${digest}'`,
        );
        if (!Version.meets(version, range)) {
            throw PackageError.of(
                "BUILD_INVALID",
                `build '${digest}' is invalid: requires '${name}' at '${range}', the host ships '${version}'`,
            );
        }

        return build;
    }
}
