import { type BuildStore } from "@destack/build/store";
import { BuildImage, BuildManifest, type BuildReader } from "@destack/package/manifest";
import {
    type DependencyRelease,
    type Distribution,
    type PackageId,
    PackageName,
    PublishConfiguration,
} from "@destack/package";
import { type MethodCallOf, PackageDescription, type ResultOf } from "@destack/object";
import { Digest, found, present, schema, Version } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { NpmTarball } from "@destack/registry/npm";
import {
    channel,
    packageObject,
    type Visibility,
    release,
    type Candidate,
} from "@destack/registry/object";
import { ForgeError } from "../error/index.ts";
import { Forge } from "./forge.ts";

/** The package file every build carries, whose `publishConfig` asks its access. */
const PACKAGE_FILE = "package.json";

/** The visibility each of npm's access levels publishes a package at. */
const NPM_ACCESS = { public: "public", restricted: "private" } as const satisfies Record<
    string,
    Visibility
>;

/** The part of a package file asking its access, as npm reads it at publish. */
const PackageAccess = schema.looseObject({
    /** The settings npm publishes with. */
    publishConfig: PublishConfiguration.exactOptional(),
});

/** A package a publish releases, checked before its transaction. */
type Publication = MethodCallOf<typeof packageObject, "publish">["prepared"][number];

/** Implement packages of the forge's space. */
export function implementPackageObject(
    store: BuildStore,
    distribution: Distribution,
): typeof packageObject {
    return packageObject.implement({
        methods: {
            publish: {
                prepare: (context) => prepare(context, store, distribution),
                handle: publish,
            },
            next,
        },
    });
}

/** Check and copy up each of the account's packages in pushed images, required ones first. */
async function prepare(
    context: MethodCallOf<typeof packageObject, "publish", readonly Publication[] | undefined>,
    store: BuildStore,
    distribution: Distribution,
): Promise<readonly Publication[]> {
    // lease and read every pushed image concurrently
    const { images } = context.input;
    const request = present(context.requestId, "the release's request");
    const until = new Date(RequestId.expiry(request, context.now));
    const reads = await Promise.all(
        images.map(async (image) => {
            await store.lease(image, until);
            if (!(await store.contains(image))) {
                throw ForgeError.of("BUILD_NOT_FOUND", `image '${image}' not found`);
            }

            return { image, read: await store.image(image) };
        }),
    );

    // read each distinct manifest across all images' layers once, concurrently
    const digests = [...new Set(reads.flatMap(({ read }) => BuildImage.layers(read).flat()))];
    const manifests = new Map<Digest, BuildManifest>(
        await Promise.all(
            digests.map(async (digest) => [digest, await store.get(digest)] as const),
        ),
    );

    // take each root and its required owned packages not shipped by the engine, required ones first
    const owned = new Map<
        Digest,
        {
            readonly manifest: BuildManifest;
            readonly image: BuildImage;
            readonly given: Digest | undefined;
        }
    >();
    for (const { image, read } of reads) {
        const root = BuildManifest.package(found(manifests, read.root));
        const { handle } = PackageName.split(root.name);
        for (const digest of BuildImage.layers(read).flat()) {
            const manifest = found(manifests, digest);
            const given = digest === read.root ? image : undefined;
            const isOwned =
                BuildManifest.isPackage(manifest) &&
                PackageName.split(manifest.package.name).handle === handle &&
                (given !== undefined || distribution.release(manifest.package.id) === undefined);
            if (isOwned && (!owned.has(digest) || given !== undefined)) {
                owned.set(digest, { manifest, image: read, given });
            }
        }
    }

    // read already-released versions for owned packages once, skipping unreleased-check work for taken required ones
    const ownedIds = [
        ...new Set([...owned.values()].map(({ manifest }) => BuildManifest.package(manifest).id)),
    ];
    const ownedVersions = [
        ...new Set(
            [...owned.values()].map(({ manifest }) => BuildManifest.package(manifest).version),
        ),
    ];
    const existing =
        ownedIds.length === 0
            ? []
            : await context.read(release).findMany({
                  where: { parent: { id: { in: ownedIds } }, version: { in: ownedVersions } },
              });
    const released = new Map(existing.map((each) => [`${each.parent.id}@${each.version}`, each]));
    const pending: {
        readonly digest: Digest;
        readonly image: BuildImage;
        readonly given: Digest | undefined;
        readonly key: string;
    }[] = [];
    for (const [digest, { manifest, image, given }] of owned) {
        const required = BuildManifest.package(manifest);
        const key = `${required.id}@${required.version}`;
        if (given === undefined && released.has(key)) {
            continue;
        }
        pending.push({ digest, image, given, key });
    }

    // check each package concurrently with the ordered prefix of packages releasing before it
    const checked = await Promise.all(
        pending.map(async ({ digest, image, given }, index) => {
            // resolve and lease the package's image, then check it against earlier releases
            const resolved = given ?? (await store.putImage(BuildImage.at(image, digest)));
            if (given === undefined) {
                await store.lease(resolved, until);
            }
            const publishing = new Set(pending.slice(0, index).map((each) => each.key));

            return check(context, store, distribution, resolved, publishing, released);
        }),
    );

    // copy up all checked images and their builds once, and store every npm tarball in one batch
    const copies = new Map<
        string,
        { readonly kind: "image" | "manifest"; readonly digest: Digest }
    >();
    for (const item of checked) {
        copies.set(`image:${item.image}`, { kind: "image", digest: item.image });
        for (const build of item.builds) {
            copies.set(`manifest:${build}`, { kind: "manifest", digest: build });
        }
    }
    if (copies.size > 0) {
        await store.copyUp([...copies.values()]);
    }
    if (checked.length > 0) {
        await store.blobs.put(
            checked.map(({ tarball, tarballBytes }) => ({
                digest: tarball,
                size: tarballBytes.byteLength,
                open: async () =>
                    (async function* () {
                        yield tarballBytes;
                    })(),
            })),
        );
    }

    return checked.map(({ publication }) => publication);
}

/** Check one package's image and pack its npm tarball before the publish's transaction. */
async function check(
    context: MethodCallOf<typeof packageObject, "publish", readonly Publication[] | undefined>,
    store: BuildStore,
    distribution: Distribution,
    image: Digest,
    publishing: ReadonlySet<string>,
    released: ReadonlyMap<string, { readonly image: Digest }>,
): Promise<{
    readonly image: Digest;
    readonly builds: readonly Digest[];
    readonly tarball: Digest;
    readonly tarballBytes: Uint8Array<ArrayBuffer>;
    readonly publication: Publication;
}> {
    // read the image's root build
    const { account, commit } = context.input;
    const read = await store.image(image);
    const contents = await store.contents(read.root);

    // require the root build's graph, which every release carries for its readers
    const releasedPackage = BuildManifest.package(contents.manifest);
    const { id, name, version } = releasedPackage;
    if (!(await store.isIndexed(read.root))) {
        throw ForgeError.of(
            "BUILD_INVALID",
            `image '${image}' of ${name} '${version}' is invalid: missing graph in its root build`,
        );
    }

    // refuse a dev build, as every release is built from a commit at a release version
    if (!Version.isRelease(version)) {
        throw ForgeError.of(
            "BUILD_INVALID",
            `image '${image}' is invalid: its root is a dev build, not a release`,
        );
    }

    // require the package's name to be the publishing account's, and not another package's
    const home = schema.identifier("space").parse(context.scope);
    const named = await Forge.find(name, context, home);
    if (named.accountId !== account.id) {
        throw ForgeError.of(
            "BUILD_INVALID",
            `image '${image}' is invalid: its root is a build of '${name}', not of the publishing account`,
        );
    } else if (named.package !== undefined && named.package.id !== id) {
        throw ForgeError.of("NPM_NAME_EXISTS", "npm name already exists");
    }

    // refuse a builtin under a handle the host's builtins do not ship under
    if (contents.manifest.role === "builtin") {
        Forge.requireBuiltin(name, distribution);
    }

    // refuse a locked package hosted here, the versions this publish releases counting as released
    const entries = await store.entriesOf(read);
    await requirePublished(context, id, entries, publishing, distribution);

    // answer the release of this version again when another image of the same build published it
    const taken = released.get(`${id}@${version}`);
    const isRepeated =
        taken !== undefined &&
        taken.image !== image &&
        (await store.image(taken.image)).root === read.root;

    // pack the tarball npm clients download once and read the package's metadata
    const [{ bytes, listed }, packageFile, declarations, presentation] = await Promise.all([
        NpmTarball.pack(store, image, context.environment),
        contents.load(PACKAGE_FILE),
        contents.declarations(),
        presentationOf(contents),
    ]);
    const tarball = await Digest.of(bytes, context.environment.crypto);
    const authored = PackageAccess.parse(JSON.parse(new TextDecoder().decode(packageFile)));
    const access = authored.publishConfig?.access;

    return {
        image,
        builds: BuildImage.builds(read),
        tarball,
        tarballBytes: bytes,
        publication: {
            package: { id, name, version },
            ...(access === undefined ? {} : { visibility: NPM_ACCESS[access] }),
            release: {
                image: isRepeated ? taken.image : image,
                commit,
                version,
                role: contents.manifest.role,
                declarations,
                npm: listed,
                tarball,
                presentation,
            },
        },
    };
}
/** Read how a build presents its package, none for a library, which declares no package. */
async function presentationOf(contents: BuildReader): Promise<Candidate["presentation"]> {
    const declared = await PackageDescription.of(contents);

    return declared === undefined
        ? null
        : {
              title: declared.title,
              description: declared.description,
              icon: declared.icon,
          };
}

/** Refuse a hosted locked package whose locked version is unreleased or yanked, like Cargo. */
async function requirePublished(
    context: MethodCallOf<typeof packageObject, "publish", readonly Publication[] | undefined>,
    root: PackageId,
    entries: Readonly<Record<string, DependencyRelease>>,
    publishing: ReadonlySet<string>,
    distribution: Distribution,
): Promise<void> {
    // read the hosted dependencies the host does not ship at their version, and their releases in two reads
    const dependencies = Object.values(entries).flatMap((entry) =>
        entry.kind === "destack" &&
        entry.package.id !== root &&
        distribution.release(entry.package.id)?.package.version !== entry.package.version
            ? [entry.package]
            : [],
    );
    const hosted = await context
        .read(packageObject)
        .findMany({ where: { id: { in: dependencies.map((each) => each.id) } } });
    const released = await context
        .read(release)
        .findMany({ where: { parent: { id: { in: hosted.map((each) => each.id) } } } });
    const releases = new Map(released.map((each) => [`${each.parent.id}@${each.version}`, each]));

    // refuse a hosted dependency whose locked version is yanked or not released, by this publish or before
    const ids = new Set(hosted.map((each) => each.id));
    for (const dependency of dependencies.filter((each) => ids.has(each.id))) {
        const key = `${dependency.id}@${dependency.version}`;
        const existing = releases.get(key);
        const locked = `${dependency.name}@${dependency.version}`;

        // refuse a version yanked, which new dependents skip
        if (existing !== undefined && existing.yankedAt !== null) {
            throw ForgeError.of(
                "DEPENDENCY_BLOCKED",
                `cannot release with dependency '${locked}': yanked`,
            );
        }
        // refuse a version neither released nor in this publish
        else if (existing === undefined && !publishing.has(key)) {
            throw ForgeError.of(
                "DEPENDENCY_BLOCKED",
                `cannot release with dependency '${locked}': not published`,
            );
        }
    }
}
/** Create each checked package once and insert its release, required ones first. */
async function publish(
    context: MethodCallOf<typeof packageObject, "publish">,
): Promise<ResultOf<typeof packageObject, "publish">> {
    // create each package, then its release, then point the channel, preserving required-first order
    const { account } = context.input;
    const { prepared } = context;
    if (prepared.length > 0) {
        await context.mutate(
            context.caller,
            prepared.map((published) => {
                const { id, name } = published.package;
                const visibility = context.input.visibility ?? published.visibility;

                return packageObject.call("create", {
                    id,
                    account,
                    name: PackageName.split(name).local,
                    role: published.release.role,
                    ...(visibility === undefined ? {} : { visibility }),
                });
            }),
        );
        const created = await context.mutate(
            context.self,
            prepared.map((published) =>
                release.call("create", {
                    parent: { id: published.package.id },
                    ...published.release,
                }),
            ),
        );
        await context.mutate(
            context.self,
            prepared.map((published, index) =>
                channel.call("create", {
                    parent: { id: published.package.id },
                    name: context.input.channel,
                    release: { id: present(created[index], "a published release").id },
                }),
            ),
        );
    }

    return {
        releases: prepared.map((published) => ({
            package: published.package,
            image: published.release.image,
        })),
    };
}
/** Read the version the package's next release takes. */
async function next(
    context: MethodCallOf<typeof packageObject, "next">,
): Promise<ResultOf<typeof packageObject, "next">> {
    // read the package's newest release, yanked or not
    const newest = await Forge.newest(context.target.id, context);

    return { version: Version.parse(Version.after(newest, context.now)) };
}
