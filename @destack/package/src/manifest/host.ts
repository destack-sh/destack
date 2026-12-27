import { type Digest, found, present, Version } from "@destack/schema";
import { PackageError } from "../error/error.ts";
import { BuildImage } from "./image.ts";
import { BuildManifest } from "./manifest.ts";

/** The builds a host links an app's images to: its builtins, its libraries and what they reach. */
export class BuildHost {
    /** The build of each Destack package the host's builtins and libraries reach, by name. */
    readonly builds: Readonly<Record<string, Digest>>;
    /** The links of each build of the host's images, their builtins among them. */
    readonly links: BuildImage["builds"];

    /** Take the host's package builds and the links of its images' builds. */
    constructor({ builds, links }: Pick<BuildHost, "builds" | "links">) {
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

        // take the builtins and root libraries as roots
        const roots: Digest[] = [];
        const linked = new Map<Digest, Readonly<Record<string, Digest>>>();
        for (const image of images) {
            for (const build of BuildImage.builds(image)) {
                linked.set(build, BuildImage.links(image, build));
                const { role } = found(manifests, build);
                if (role === "builtin" || (role === "library" && build === image.root)) {
                    roots.push(build);
                }
            }
        }

        // index each Destack package the roots reach by name
        const builds: Record<string, Digest> = {};
        const queue = new Set(roots);
        for (const build of queue) {
            const manifest = found(manifests, build);
            if (BuildManifest.isPackage(manifest)) {
                const { name } = manifest.package;
                const known = builds[name];
                if (known !== undefined && known !== build) {
                    throw PackageError.of(
                        "BUILD_INVALID",
                        `host is invalid: it reaches two builds of package '${name}'`,
                    );
                }
                builds[name] = build;
            }
            for (const link of Object.values(found(linked, build))) {
                queue.add(link);
            }
        }

        // link each image's builds to the host's
        const host = new BuildHost({ builds, links: {} });
        const links: Record<Digest, Readonly<Record<string, Digest>>> = {};
        for (const image of images) {
            for (const build of BuildImage.builds(image)) {
                links[build] = await host.#links(image, build, async (digest) =>
                    found(manifests, digest),
                );
            }
        }

        return new BuildHost({ builds, links });
    }

    /** Link an image to the host's builds. */
    async link(
        image: BuildImage,
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildImage> {
        // skip reading manifests when the host ships no builds and the image requires no builtins
        if (Object.keys(this.builds).length === 0 && image.builtins.length === 0) {
            return BuildImage.at(image, image.root);
        }

        // link the builds the root reaches, a level at a time
        const builds: Record<Digest, Readonly<Record<string, Digest>>> = {};
        let level: readonly Digest[] = [image.root];
        while (level.length > 0) {
            const linked = await Promise.all(
                level.map(
                    async (build) =>
                        [
                            build,
                            this.#hosted(image, build) ?? (await this.#links(image, build, read)),
                        ] as const,
                ),
            );
            for (const [build, links] of linked) {
                builds[build] = links;
            }
            const reached = new Set(linked.flatMap(([, links]) => Object.values(links)));
            level = [...reached].filter((build) => builds[build] === undefined);
        }

        return BuildImage.of(image.root, builds);
    }

    /** Take a host's build's links, with the image's own to npm units, none for another build. */
    #hosted(image: BuildImage, build: Digest): Readonly<Record<string, Digest>> | undefined {
        const links = this.links[build];
        const own = Object.entries(image.builds[build] ?? {}).filter(
            ([name]) => this.builds[name] === undefined,
        );

        return links === undefined ? undefined : { ...links, ...Object.fromEntries(own) };
    }

    /** Link one build of an image: to the host's builds, else to the image's. */
    async #links(
        image: BuildImage,
        build: Digest,
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<Readonly<Record<string, Digest>>> {
        // take the builtins the image leaves to the host among what the build requires
        const manifest = await read(build);
        const links = BuildImage.links(image, build);
        const builtins = Object.keys(manifest.requires).filter(
            (name) => links[name] === undefined && image.builtins.includes(name),
        );
        const lacking = builtins.find((name) => this.builds[name] === undefined);
        if (lacking !== undefined) {
            throw PackageError.of(
                "BUILD_INVALID",
                `build '${build}' is invalid: the host ships no builtin '${lacking}' it requires`,
            );
        }

        // link each name to the host's build of it, in range, else to the image's
        const resolved = await Promise.all(
            [...Object.keys(links), ...builtins].map(async (name) => {
                const target =
                    (await this.#resolve(build, manifest, name, read)) ??
                    present(links[name], `the link of '${name}' in build '${build}'`);

                return [name, target] as const;
            }),
        );

        return Object.fromEntries(resolved);
    }

    /** Resolve a package a build links to the host's build, refusing one outside its range. */
    async #resolve(
        digest: Digest,
        manifest: BuildManifest,
        name: string,
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<Digest | undefined> {
        // take none when the host has no build of the package
        const build = this.builds[name];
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
