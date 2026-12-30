import { BUNDLE_FORMAT } from "@destack/build/bundle";
import { DATABASE_FORMAT } from "@destack/db/database";
import { SPACE_ARCHIVE_FORMAT } from "@destack/machine";
import { DEVICE_FORMAT } from "@destack/machine/computer";
import { STORE_FORMAT } from "@destack/object/client";
import { IMAGE_FORMAT, MANIFEST_FORMAT } from "@destack/package/manifest";
import { CHECKOUT } from "../distribution/checkout.ts";
import type { Environment, HostCapability } from "@destack/environment";
import { join } from "node:path";
import { readReleaseKeys } from "../key/key.ts";
import { RootHistory } from "./renewal.ts";
import { Release, type Target } from "@destack/update/release";
import { Installer, Platform, readCommit, releaseVersion } from "../distribution/index.ts";
import {
    Install,
    Manifest,
    type FormatRange,
    TOOLCHAIN_DIRECTORY,
    TOOLCHAIN_MANIFEST,
} from "@destack/update";
import { run } from "../distribution/command.ts";
import { RepositoryConfiguration } from "./index.ts";
import { writeBootstrap } from "./bootstrap.ts";
import { ReleaseRepository } from "@destack/update/publish";
import type * as publish from "@destack/update/publish";
import { print } from "../distribution/output.ts";
import { Version } from "@destack/schema";

/** Stored on-disk data format ranges recorded in every signed release manifest. */
const STORED_FORMATS: Readonly<Record<string, FormatRange>> = {
    database: { current: DATABASE_FORMAT.current, oldest: DATABASE_FORMAT.oldest },
    store: { current: STORE_FORMAT.current, oldest: STORE_FORMAT.oldest },
    device: { current: DEVICE_FORMAT.current, oldest: DEVICE_FORMAT.oldest },
    archive: { current: SPACE_ARCHIVE_FORMAT.current, oldest: SPACE_ARCHIVE_FORMAT.oldest },
    manifest: { current: MANIFEST_FORMAT.current, oldest: MANIFEST_FORMAT.oldest },
    image: { current: IMAGE_FORMAT.current, oldest: IMAGE_FORMAT.oldest },
    bundle: { current: BUNDLE_FORMAT.current, oldest: BUNDLE_FORMAT.oldest },
};

/** Sign the selected targets' releases, archives and installers into `dist/update`. */
export async function signUpdate(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // read the version every component of the distribution ships at
    const version = releaseVersion(environment);
    const selected = arguments_;

    // load the online signing keys without the offline root key
    const keys = await readReleaseKeys(environment);
    const configuration = new RepositoryConfiguration(environment);

    // read the feed's authenticated root history, ending at the root authorizing this release
    const { history, root } = await RootHistory.read(
        configuration.url,
        configuration.root(),
        environment,
    );

    // refuse a dev build, which the feed never publishes
    if (!Version.isRelease(version)) {
        throw new Error(`the feed publishes no dev build: '${version}'`);
    }

    // sign each selected target's release from its signed archive, the archive for install.sh, and its toolchain
    if (selected.length === 0) {
        throw new Error("select the targets to publish");
    }
    const directory = join(CHECKOUT, "dist", version);
    const commit = await readCommit(CHECKOUT, environment);
    const unpacked = await environment.files.makeTemporaryDirectory("destack-release-");
    const distributions: publish.Distribution[] = [];
    for (const target of selected) {
        const release = new Release(version, target);
        const archive = join(directory, `destack-${release.directory}.tar.gz`);
        const files = join(unpacked, target);
        await environment.files.mkdir(files);
        await run("tar", ["-xzf", archive, "-C", files], environment);
        const toolchain = await readToolchain(directory, files, release.target, environment);
        distributions.push(
            {
                kind: "release",
                target,
                version,
                commit,
                directory: files,
                formats: STORED_FORMATS,
            },
            { kind: "installer", target, version, commit, archive, format: "tar.gz" },
            { kind: "toolchain", target, version, commit, ...toolchain },
        );
    }

    // sign each installer whose applications are all selected
    for (const { installer, platforms } of Installer.list()) {
        if (platforms.every(({ target }) => selected.includes(target))) {
            distributions.push({
                kind: "installer",
                target: installer.name,
                version,
                commit,
                archive: join(
                    directory,
                    `destack-${version}-${installer.name}.${installer.format}`,
                ),
                format: installer.format,
            });
        }
    }

    // write the signed repository, then remove the unpacked releases
    let targets: Awaited<ReturnType<typeof ReleaseRepository.create>>;
    try {
        targets = await ReleaseRepository.create(
            join(CHECKOUT, "dist/update"),
            environment.clock.now(),
            root,
            keys,
            distributions,
            environment,
        );
    } finally {
        await environment.files.remove(unpacked, { recursive: true, force: true });
    }

    // write the download catalog of its targets
    await writeBootstrap(
        join(CHECKOUT, "dist/update"),
        targets,
        configuration.url,
        environment.files,
    );

    // retain every rotation needed by clients bootstrapping from the embedded root
    for (const rotation of history) {
        await environment.files.writeFile(
            join(CHECKOUT, "dist/update/metadata", `${rotation.signed.version}.root.json`),
            ReleaseRepository.encode(rotation),
        );
    }
    print(`Signed Destack ${version} for ${distributions.length} targets.`, environment);
}

/** Read a target's toolchain: its files from its CI artifact, its manifest from its release. */
async function readToolchain(
    directory: string,
    release: string,
    target: Target,
    environment: Environment<"files">,
): Promise<{ readonly directory: string; readonly manifest: Manifest }> {
    // read the manifest in the release's resources
    const { bundle, signer } = Platform.of(target);
    const helpers = join(release, bundle.application, bundle.helpers);
    const resources = Install.resources(join(helpers, "destack"));
    const listed = join(resources, TOOLCHAIN_MANIFEST);
    const manifest = Manifest.parse(await environment.files.readTextFile(listed));

    // take the files from the artifact of the job that signed them, else the build's
    const artifact = `${TOOLCHAIN_DIRECTORY}-${signer === undefined ? "unsigned" : "signed"}-${target}`;

    return { directory: join(directory, TOOLCHAIN_DIRECTORY, artifact), manifest };
}
