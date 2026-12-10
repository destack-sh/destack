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
import { type Digest, present, schema, Version } from "@destack/schema";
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
    // lease the pushed images through the publish
    const { images } = context.input;
    const request = present(context.requestId, "the release's request");
    const until = new Date(RequestId.expiry(request, context.now));
    const owned = new Map<
        Digest,
        {
            readonly manifest: BuildManifest;
            readonly image: BuildImage;
            readonly given: Digest | undefined;
        }
    >();
    for (const image of images) {
        // require a pushed image
        await store.lease(image, until);
        if (!(await store.contains(image))) {
            throw ForgeError.of("BUILD_NOT_FOUND", `image '${image}' not found`);
        }
        const read = await store.image(image);

        // take the root, and the required packages of its handle the engine does not ship, required ones
        //  first, each once, as given when a root
        const root = BuildManifest.package(await store.get(read.root));
        const { handle } = PackageName.split(root.name);
        for (const digest of BuildImage.layers(read).flat()) {
            const manifest = await store.get(digest);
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

    // check each in its own image, skipping a required one already released, as pnpm's recursive publish does
    const publishing = new Set<string>();
    const candidates: Publication[] = [];
    for (const [digest, { manifest, image, given }] of owned) {
        // leave a required package's version released before alone
        const required = BuildManifest.package(manifest);
        const [taken] = await context.read(release).findMany({
            where: { parent: { id: required.id }, version: required.version },
            limit: 1,
        });
        if (given === undefined && taken !== undefined) {
            continue;
        }

        // check each given root and each unreleased required one, counting it as released for those after it
        const checked = given ?? (await store.putImage(BuildImage.at(image, digest)));
        await store.lease(checked, until);
        const candidate = await check(context, store, distribution, checked, publishing);
        publishing.add(`${candidate.package.id}@${candidate.package.version}`);
        candidates.push(candidate);
    }

    return candidates;
}
/** Check and copy up one package's image before the publish's transaction. */
async function check(
    context: MethodCallOf<typeof packageObject, "publish", readonly Publication[] | undefined>,
    store: BuildStore,
    distribution: Distribution,
    image: Digest,
    publishing: ReadonlySet<string>,
): Promise<Publication> {
    // read the image's root build
    const { account, commit } = context.input;
    const read = await store.image(image);
    const contents = await store.contents(read.root);

    // require the root build's graph, which every release carries for its readers
    const released = BuildManifest.package(contents.manifest);
    const { id, name, version } = released;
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
    await requirePublished(context, id, entries, publishing);

    // answer the release of this version again when another image of the same build published it
    const [taken] = await context
        .read(release)
        .findMany({ where: { parent: { id }, version }, limit: 1 });
    const isRepeated =
        taken !== undefined &&
        taken.image !== image &&
        (await store.image(taken.image)).root === read.root;

    // require each image below whole in the store, an image of its package, as pullers pull it from there
    for (const below of read.below) {
        const isStored = await store.contains(below.image);
        const owner = isStored
            ? BuildManifest.package(await store.get((await store.image(below.image)).root)).id
            : undefined;
        if (owner !== below.package) {
            throw ForgeError.of(
                "BUILD_INVALID",
                `image '${image}' is invalid: its image below '${below.image}' is not a stored image of package '${below.package}'`,
            );
        }
    }

    // copy up the image and its own builds, leaving the builds of the images below to their releases
    const belowImages = await Promise.all(read.below.map((each) => store.image(each.image)));
    const builds = BuildImage.own(read, belowImages).map((build) => ({
        kind: "manifest" as const,
        digest: build,
    }));
    await store.copyUp([{ kind: "image", digest: image }, ...builds]);

    // pack the tarball npm clients download once, and store it for the release to refer to
    const { bytes, listed } = await NpmTarball.pack(store, image, context.environment);
    const tarball = await store.blobs.write(
        (async function* () {
            yield bytes;
        })(),
    );

    // read the visibility the package file asks through npm's access
    const authored = PackageAccess.parse(
        JSON.parse(new TextDecoder().decode(await contents.load(PACKAGE_FILE))),
    );
    const access = authored.publishConfig?.access;

    return {
        package: { id, name, version },
        ...(access === undefined ? {} : { visibility: NPM_ACCESS[access] }),
        release: {
            image: isRepeated ? taken.image : image,
            commit,
            version,
            role: contents.manifest.role,
            declarations: await contents.declarations(),
            npm: listed,
            tarball,
            presentation: await presentationOf(contents),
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
              color: declared.color,
          };
}

/** Refuse a hosted locked package whose locked version is unreleased or yanked, like Cargo. */
async function requirePublished(
    context: MethodCallOf<typeof packageObject, "publish", readonly Publication[] | undefined>,
    root: PackageId,
    entries: Readonly<Record<string, DependencyRelease>>,
    publishing: ReadonlySet<string>,
): Promise<void> {
    // read the hosted dependencies and their releases in two reads
    const dependencies = Object.values(entries).flatMap((entry) =>
        entry.kind === "destack" && entry.package.id !== root ? [entry.package] : [],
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
        const found = releases.get(key);
        const locked = `${dependency.name}@${dependency.version}`;

        // refuse a version yanked, which new dependents skip
        if (found !== undefined && found.yankedAt !== null) {
            throw ForgeError.of(
                "DEPENDENCY_BLOCKED",
                `cannot release with dependency '${locked}': yanked`,
            );
        }
        // refuse a version neither released nor in this publish
        else if (found === undefined && !publishing.has(key)) {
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
    // publish each package in the order its checks ran, required ones first
    const { account } = context.input;
    for (const published of context.prepared) {
        // create the package the first time, readable as asked, else as its package file asks
        const { id, name } = published.package;
        const visibility = context.input.visibility ?? published.visibility;
        await context.mutate(context.caller, [
            packageObject.call("create", {
                id,
                account,
                name: PackageName.split(name).local,
                role: published.release.role,
                ...(visibility === undefined ? {} : { visibility }),
            }),
        ]);

        // insert the release, which advances the package's role and vocabulary
        const [created] = await context.mutate(context.self, [
            release.call("create", { parent: { id }, ...published.release }),
        ]);

        // point the publish's channel at the release
        await context.mutate(context.self, [
            channel.call("create", {
                parent: { id },
                name: context.input.channel,
                release: { id: present(created, "a published release").id },
            }),
        ]);
    }

    return {
        releases: context.prepared.map((published) => ({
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
