import type { Crypto } from "@destack/environment";
import { canonicalize, Digest, found, present, schema, Version, Format } from "@destack/schema";
import type { DependencyRelease } from "../definition/dependency.ts";
import { DependencyName } from "../definition/package.ts";
import { BuildManifest } from "./manifest.ts";
import type { BuildReader } from "./reader.ts";
import type { ImportMap, PackageOutput } from "./output.ts";
import type { Runtime } from "../runtime/index.ts";
import { PackageError } from "../error/error.ts";

/** The format of an image. */
export const IMAGE_FORMAT = new Format("@destack/package", "image", { current: 1, oldest: 1 });

/** The format field of an image's stored form, read before the rest. */
const ImageFormat = schema.looseObject({ format: schema.string() });

/** A root build and every build it runs with, each with the build its requirements resolve to. */
const image = schema
    .object({
        /** The image's format. */
        format: IMAGE_FORMAT.field(),
        /** The digest of the root build's manifest. */
        root: Digest,
        /** Each build, the root's among them, with the build each requirement resolves to. */
        builds: schema.record(Digest, schema.record(DependencyName, Digest)),
        /** The builtin packages its builds require unlinked, which the host that runs it links. */
        builtins: schema.array(DependencyName),
    })
    .superRefine((value, context) => {
        // require the root and every resolved build among the builds
        const targets = [
            value.root,
            ...Object.values(value.builds).flatMap((each) => Object.values(each)),
        ];
        for (const target of targets) {
            if (value.builds[target] === undefined) {
                context.addIssue({
                    code: "custom",
                    path: ["builds", target],
                    message: `build '${target}' is missing: the image resolves to it`,
                });
            }
        }
    });

/** A root build and every build it runs with, each with the build its requirements resolve to. */
export const BuildImage = Object.assign(image, {
    /** Make an image of a root build and its builds, the root linking none by default. */
    of(
        root: Digest,
        builds: Readonly<Record<Digest, Readonly<Record<string, Digest>>>> = {},
        builtins: readonly string[] = [],
    ): BuildImage {
        const names = [...new Set(builtins)].toSorted();

        return {
            format: IMAGE_FORMAT.tag,
            root,
            builds: { [root]: {}, ...builds },
            builtins: names,
        };
    },

    /** Make an image of the same builds on another root build, linking what the root linked. */
    reroot(value: BuildImage, root: Digest): BuildImage {
        const { [value.root]: links = {}, ...others } = value.builds;

        return BuildImage.of(root, { ...others, [root]: links }, value.builtins);
    },

    /** Compute the digest of an image with its root stamped at another version and toolchain. */
    async atVersion(
        value: BuildImage,
        root: BuildManifest,
        version: Version,
        crypto: Crypto,
        destack: Version = root.destack,
    ): Promise<Digest> {
        // leave npm units untouched, and restamp a package manifest's version and toolchain alone
        if (
            !BuildManifest.isPackage(root) ||
            (root.package.version === version && root.destack === destack)
        ) {
            return await BuildImage.digest(value, crypto);
        }
        const restamped = await Digest.json(
            { ...root, destack, package: { ...root.package, version } },
            crypto,
        );

        return await BuildImage.digest(BuildImage.reroot(value, restamped), crypto);
    },

    /** Make an image of a root with one build per package, hoisted as npm does, linked by name. */
    async hoisted(
        root: Digest,
        builds: Readonly<Record<string, Digest>>,
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildImage> {
        // link each build's requirements and peers to the builds of those names
        const links: Record<Digest, Record<string, Digest>> = {};
        for (const build of [root, ...Object.values(builds)]) {
            const manifest = await read(build);
            const peers = Object.values(manifest.outputs).flatMap((output) =>
                Object.keys(output.peers),
            );
            const resolved = [...Object.keys(manifest.requires), ...peers].flatMap((name) => {
                const target = builds[name];

                return target === undefined || target === build ? [] : [[name, target] as const];
            });
            links[build] = Object.fromEntries(resolved);
        }

        return BuildImage.of(root, links);
    },

    /** Serialize an image as its canonical bytes, whose digest identifies it. */
    serialize(value: BuildImage): Uint8Array<ArrayBuffer> {
        return new TextEncoder().encode(canonicalize(value));
    },

    /** Read an image's bytes from a store that verified their digest, as its writer wrote them. */
    deserialize(bytes: Uint8Array<ArrayBuffer>): BuildImage {
        // refuse an image outside the format's range
        const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        const { format } = ImageFormat.parse(parsed);
        if (IMAGE_FORMAT.compare(format) !== "readable") {
            throw PackageError.of(
                "BUILD_INVALID",
                `image is invalid: its format is '${format}', not '${IMAGE_FORMAT.tag}'`,
            );
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the verified digest fixes the bytes a parsed image wrote
        return parsed as BuildImage;
    },

    /** Take the digest of an image, its address in every store. */
    digest(value: BuildImage, crypto: Crypto): Promise<Digest> {
        return Digest.of(BuildImage.serialize(value), crypto);
    },

    /** Read every build of an image with its package: the root's, its links, then the rest. */
    async releases(
        value: BuildImage,
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<DependencyRelease[]> {
        // order the root and its own links first, so their names come before nested ones
        const linked = Object.values(BuildImage.links(value, value.root));
        const ordered = [...new Set([value.root, ...linked, ...BuildImage.builds(value)])];

        return await Promise.all(
            ordered.map(async (manifest): Promise<DependencyRelease> => {
                // take a Destack package's build, else an npm unit's
                const { package: built } = await read(manifest);

                return "id" in built
                    ? { kind: "destack", package: built, manifest }
                    : { kind: "npm", package: built, manifest };
            }),
        );
    },

    /** Read an image's builds hoisted by package name, as npm hoists: the root's links first. */
    async entries(
        value: BuildImage,
        read: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<Record<string, DependencyRelease>> {
        // keep the first build of each name, the root and its links coming first
        const entries: Record<string, DependencyRelease> = {};
        for (const entry of await BuildImage.releases(value, read)) {
            entries[entry.package.name] ??= entry;
        }

        return entries;
    },

    /** List every build an image has: its root's, then the others in digest order. */
    builds(value: BuildImage): Digest[] {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- an image keys its builds by digest
        const builds = Object.keys(value.builds) as Digest[];
        const others = builds.filter((digest) => digest !== value.root);

        return [value.root, ...others.toSorted()];
    },

    /** Read the build each requirement of a listed build resolves to, by name. */
    links(value: BuildImage, build: Digest): Readonly<Record<string, Digest>> {
        return present(value.builds[build], `build '${build}' of image root '${value.root}'`);
    },

    /** Read the image of one of an image's builds: it and every build its links reach. */
    at(value: BuildImage, root: Digest): BuildImage {
        // walk from the build through the builds each reached build links
        const builds: Record<Digest, Readonly<Record<string, Digest>>> = {};
        const pending = [root];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            if (builds[next] === undefined) {
                const links = BuildImage.links(value, next);
                builds[next] = links;
                pending.push(...Object.values(links));
            }
        }

        return BuildImage.of(root, builds, value.builtins);
    },

    /** Layer an image's builds so each layer links only earlier layers. */
    layers(value: BuildImage): Digest[][] {
        // read each build's depth once, skipping edges back into a cycle
        const depths = new Map<Digest, number>();
        const visiting = new Set<Digest>();
        const depth = (manifest: Digest): number => {
            // answer a known depth, else walk the links
            const known = depths.get(manifest);
            if (known !== undefined) {
                return known;
            }
            visiting.add(manifest);
            const targets = Object.values(BuildImage.links(value, manifest)).filter(
                (each) => !visiting.has(each),
            );
            const below = targets.map((each) => depth(each));
            visiting.delete(manifest);
            const at = below.length === 0 ? 0 : Math.max(...below) + 1;
            depths.set(manifest, at);

            return at;
        };

        // group the builds by depth, the shallowest first
        const layers: Digest[][] = [];
        for (const manifest of BuildImage.builds(value)) {
            const at = depth(manifest);
            (layers[at] ??= []).push(manifest);
        }

        return layers;
    },

    /** Find the build a requirement of a build resolves to, absent for one the runtime links. */
    resolve(value: BuildImage, build: Digest, name: string): Digest | undefined {
        return BuildImage.links(value, build)[name];
    },

    /** Read the builds a runtime loads of an image, from what its root runs or every export. */
    async loads(
        value: BuildImage,
        runtime: Runtime,
        read: (build: Digest) => Promise<BuildReader | undefined>,
        entries: "run" | "export" = "run",
    ): Promise<ReadonlySet<Digest>> {
        // start at each output's workloads and the exports its views and scenario page mount, or at every export
        const readers = new Map<Digest, Promise<BuildReader | undefined>>();
        const once = (digest: Digest) => {
            const reading = readers.get(digest) ?? read(digest);
            readers.set(digest, reading);

            return reading;
        };
        const first = present(await once(value.root), `the root of image ${value.root}`);
        const pending = (await first.outputs(runtime)).flatMap((output) => {
            const mounted = new Set(
                [
                    ...Object.values(output.views),
                    ...(output.scenario === undefined ? [] : [output.scenario]),
                ].map((view) => view.entrypoint),
            );
            const started =
                entries === "export"
                    ? Object.keys(output.exports)
                    : [
                          ...Object.values(output.workloads).map((each) => each.entrypoint),
                          ...Object.entries(output.exports)
                              .filter(([, exported]) => mounted.has(exported.path))
                              .map(([subpath]) => subpath),
                      ];

            return started.map((subpath) => ({ manifest: value.root, subpath }));
        });

        // follow each export once to the image's builds its chunks import
        const loaded = new Set<Digest>([value.root]);
        const visited = new Set<string>();
        const expanded = new Set<Digest>();
        const units: Digest[] = [];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const key = `${next.manifest} ${next.subpath}`;
            const opened = visited.has(key) ? undefined : await once(next.manifest);
            visited.add(key);
            if (opened !== undefined) {
                // follow every export of the root
                const output = present(
                    (await opened.outputs(runtime))[0],
                    `the ${runtime} output of ${next.manifest}`,
                );
                if (
                    entries === "export" &&
                    next.manifest === value.root &&
                    !expanded.has(next.manifest)
                ) {
                    expanded.add(next.manifest);
                    for (const subpath of Object.keys(output.exports)) {
                        pending.push({ ...next, subpath });
                    }
                }

                // take each imported package's build
                const { imports } = present(
                    output.exports[next.subpath],
                    `the export ${next.subpath} of ${next.manifest}`,
                );
                for (const specifier of imports) {
                    const build = BuildImage.resolve(
                        value,
                        next.manifest,
                        DependencyName.of(specifier),
                    );
                    const imported = build === undefined ? undefined : await once(build);
                    // take an npm unit's build with its links later
                    if (
                        build !== undefined &&
                        imported !== undefined &&
                        !BuildManifest.isPackage(imported.manifest)
                    ) {
                        units.push(build);
                    }
                    // follow a package's build through the export it imports
                    else if (build !== undefined) {
                        loaded.add(build);
                        pending.push({
                            manifest: build,
                            subpath: DependencyName.subpath(specifier),
                        });
                    }
                }
            }
        }

        // add each npm unit the runtime loads
        for (let unit = units.pop(); unit !== undefined; unit = units.pop()) {
            const reader = await once(unit);
            const isLoadable =
                reader !== undefined && BuildManifest.outputs(reader.manifest, runtime).length > 0;
            if (!loaded.has(unit) && isLoadable) {
                loaded.add(unit);
                units.push(...Object.values(BuildImage.links(value, unit)));
            }
        }

        return loaded;
    },

    /** Map an image's modules on a runtime below a URL prefix. */
    async imports(
        value: BuildImage,
        runtime: Runtime,
        base: string,
        read: (build: Digest) => Promise<BuildReader>,
    ): Promise<ImportMap> {
        // open each build once, side by side
        const readings = BuildImage.builds(value).map(
            async (build) => [build, await read(build)] as const,
        );
        const readers = new Map(await Promise.all(readings));

        // read the npm units the Destack builds past the root link, by name
        const shared = new Map<string, Map<Digest, string>>();
        for (const build of BuildImage.builds(value)) {
            const { manifest } = found(readers, build);
            const links =
                BuildManifest.isPackage(manifest) && build !== value.root
                    ? Object.values(BuildImage.links(value, build))
                    : [];
            for (const unit of links) {
                const { manifest: linked } = found(readers, unit);
                if (!BuildManifest.isPackage(linked)) {
                    const { name, version } = linked.package;
                    shared.set(
                        name,
                        (shared.get(name) ?? new Map<Digest, string>()).set(unit, version),
                    );
                }
            }
        }

        // resolve the imports of each reached build, reading a round of outputs side by side
        const map: ImportMap = { imports: {}, scopes: {} };
        const scopes = new Map<Digest, Record<string, string>>([[value.root, map.imports]]);
        const outputs = new Map<Digest, readonly PackageOutput[]>();
        const links: { scope: Record<string, string>; name: string; manifest: Digest }[] = [];
        let round = [value.root];
        while (round.length > 0) {
            // read the round's outputs
            const opened = round.map(
                async (build) => [build, await found(readers, build).outputs(runtime)] as const,
            );
            round = [];
            for (const [digest, listed] of await Promise.all(opened)) {
                outputs.set(digest, listed);
                const dependent = found(readers, digest);
                const own = dependent.manifest.package.name;
                for (const output of listed) {
                    // take each imported package's build
                    const names = new Set(
                        Object.values(output.exports).flatMap((exported) =>
                            exported.imports.map((specifier) => DependencyName.of(specifier)),
                        ),
                    );
                    const dependencies = [...names].flatMap((name) => {
                        // take the build itself for its package's name, as a package imports its exports by it
                        if (name === own) {
                            return [{ name, manifest: digest }];
                        }

                        // take a shared unit of an npm package at a version the dependent accepts, so the page loads one copy
                        const range = dependent.manifest.requires[name];
                        const unit = [...(shared.get(name) ?? [])].find(
                            ([, version]) => range !== undefined && Version.meets(version, range),
                        );
                        if (unit !== undefined) {
                            return [{ name, manifest: unit[0] }];
                        }

                        // take the image's build of a name
                        const pinned = BuildImage.resolve(value, digest, name);

                        return pinned === undefined ? [] : [{ name, manifest: pinned }];
                    });
                    for (const { name, manifest } of dependencies) {
                        // link the dependency in its dependent's scope
                        links.push({ scope: found(scopes, digest), name, manifest });

                        // reach the dependency once, with a scope of its own
                        if (!scopes.has(manifest)) {
                            scopes.set(manifest, (map.scopes[`${base}${manifest}/`] ??= {}));
                            round.push(manifest);
                        }
                    }
                }
            }
        }

        // map each linked dependency's exports to its files below its build's prefix
        for (const { scope, name, manifest } of links) {
            for (const output of found(outputs, manifest)) {
                for (const [subpath, exported] of Object.entries(output.exports)) {
                    const specifier = subpath === "." ? name : `${name}${subpath.slice(1)}`;
                    scope[specifier] = `${base}${manifest}/${exported.path}`;
                }
            }
        }

        return map;
    },

    /** Map an image's modules for a process it shares with other images. */
    async scope(
        value: BuildImage,
        runtime: Runtime,
        base: string,
        read: (build: Digest) => Promise<BuildReader>,
    ): Promise<ImportMap> {
        // map every export the image's builds import
        const map = await BuildImage.imports(value, runtime, base, read);

        // map the root's exports at the top, below its build's prefix
        const prefix = `${base}${value.root}/`;
        const root = await read(value.root);
        const { name } = BuildManifest.package(root.manifest);
        const exports = (await root.outputs(runtime)).flatMap((output) =>
            Object.entries(output.exports).map(([subpath, exported]) => {
                const specifier = subpath === "." ? name : `${name}${subpath.slice(1)}`;

                return [specifier, `${prefix}${exported.path}`] as const;
            }),
        );

        // scope the root's own imports to its prefix
        const scope = { ...map.scopes[prefix], ...map.imports };

        return { imports: Object.fromEntries(exports), scopes: { ...map.scopes, [prefix]: scope } };
    },
});

/** A root build and every build it runs with, each with the build its requirements resolve to. */
export type BuildImage = schema.Infer<typeof image>;
