import { DISTRIBUTION_LAYER, DISTRIBUTION_MANIFEST, DistributionPlatform } from "@destack/package";
import { CHECKOUT } from "./checkout.ts";
import { Profile } from "@destack/update/release";
import { checkDistribution } from "./check.ts";
import { buildSandboxTools } from "./tools.ts";
import { PlatformBuild } from "../build/build.ts";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Release } from "@destack/update/release";
import { present, Version } from "@destack/schema";
import { Resolver } from "@destack/package/resolver";
import { FileSystemError } from "@destack/environment";
import type { Environment, HostCapability } from "@destack/environment";
import {
    buildExecutable,
    buildToolchain,
    locateRolldown,
    writeToolchainManifest,
    Platform,
    readWorkspace,
    releaseVersion,
} from "./index.ts";
import { read, run } from "./command.ts";
import { print } from "./output.ts";
import { configureApplication } from "./application.ts";
import { Signer } from "../signing/signer.ts";
import { Install, TOOLCHAIN_DIRECTORY } from "@destack/update";

/** The directory beside a built distribution with its bundles' source maps, outside archives. */
const MAPS_DIRECTORY = "maps";

/** The Linux script that installs the extracted application's commands and desktop entry. */
const LINUX_INSTALLER =
    '#!/bin/sh\nset -eu\napplication=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\n"$application/helpers/destack" self install\n"$application/helpers/destack" desktop\n';

/** Build the native window, TypeScript host, and CLI as one distribution. */
export async function buildDistribution(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // compile distributions with the pinned runtime
    const { files } = environment;
    const version = releaseVersion(environment);
    const { packageManager } = await readWorkspace(CHECKOUT, environment);
    const runtime = (await read(environment.process.executable, ["--version"], environment)).trim();
    if (`bun@${runtime}` !== packageManager) {
        throw new Error(`release builds require '${packageManager}'`);
    }

    // build each native desktop on its matching operating system
    const { os, architecture } = environment.host;
    const [selected] = arguments_;
    const release = new Release(version, selected ?? Release.target(os, architecture));
    const target = release.target;
    const platform = Platform.of(target);
    const profile = new Profile("release");
    if (os !== platform.system) {
        throw new Error("build desktop distributions on their target operating system");
    }

    // refuse a dev build's version, which the feed never publishes
    if (!Version.isRelease(release.version)) {
        throw new Error(`a distribution requires a release version, not '${release.version}'`);
    }

    // stage the distribution while the previous build stays in place
    const staging = join(CHECKOUT, "dist/.build");
    await files.mkdir(staging, { recursive: true });
    const directory = await files.makeTemporaryDirectory(`${target}-`, { directory: staging });

    // compile the executable, bundle the desktop and place the executable inside it
    await compileExecutable(directory, platform, profile, version, environment);
    const application = await bundleDesktop(directory, platform, profile, version, environment);
    const helpers = join(application, platform.bundle.helpers);
    await placeExecutable(directory, helpers, platform, environment);

    // build the sandbox's tools beside its launcher on Linux, where the sandbox runs them
    if (platform.system === "linux") {
        const scratch = await files.makeTemporaryDirectory(`${target}-tools-`, {
            directory: staging,
        });
        await buildSandboxTools(helpers, scratch, environment);
        await files.remove(scratch, { recursive: true });
    }

    // sign distributions of signed platforms before they replace the previous build
    const signer = Signer.of(platform, environment);
    if (signer !== undefined) {
        await Signer.certify(directory, platform, signer, environment);
    }
    // run the built distribution before it replaces the previous build
    await checkDistribution(directory, target, release.version, environment);
    const destination = join(CHECKOUT, "dist", release.version, target);
    await replace(directory, destination, environment);
    print(destination, environment);
}

/** Compile the executable into `bin` with the packages it loads, the toolchain beside it. */
async function compileExecutable(
    directory: string,
    platform: Platform,
    profile: Profile,
    version: string,
    environment: Environment<HostCapability>,
): Promise<void> {
    // compile the command line's entry, which runs every other process, its maps beside the distribution
    const bin = join(directory, "bin");
    await buildExecutable(
        {
            root: CHECKOUT,
            entrypoint: join(CHECKOUT, "@destack/cli/src/main.ts"),
            sharing: join(CHECKOUT, "@destack/build"),
            outfile: join(bin, Release.executable(Release.system(platform.target))),
            maps: join(directory, MAPS_DIRECTORY),
            target: platform.target,
            runtime: platform.runtime,
            version,
            profile,
        },
        environment,
    );
    // ship the engine's open packages in the toolchain, which apps on the engine import
    const members = present(
        await Resolver.members(CHECKOUT, environment.files),
        "the checkout's workspace",
    );
    const resolver = await Resolver.engine(members, environment.files, Version.parse(version));
    const engine = new Map<string, string>();
    for (const [name, member] of resolver.packages) {
        if (await PlatformBuild.isOpen(member, environment.files)) {
            engine.set(name, member);
        }
    }
    await buildToolchain(
        CHECKOUT,
        platform.target,
        join(directory, TOOLCHAIN_DIRECTORY),
        engine,
        version,
        environment,
    );

    // build the first-party releases from the checkout, reusing their store across builds
    await using releases = await PlatformBuild.build(CHECKOUT, environment, {
        version,
        mode: "release",
    });
    const shipped = DistributionPlatform.parse(`${platform.system}-${platform.architecture}`);
    await releases.writeDistribution(bin, shipped);
    await releases.writeToolchain(bin, join(directory, TOOLCHAIN_DIRECTORY));
}

/** Bundle the native desktop with Tauri and return its application directory. */
async function bundleDesktop(
    directory: string,
    platform: Platform,
    profile: Profile,
    version: string,
    environment: Environment<HostCapability>,
): Promise<string> {
    // build the native window with the profile's identity and icons
    const output = join(CHECKOUT, "dist/.native");
    const tauri = join(CHECKOUT, "@destack/desktop/node_modules/@tauri-apps/cli/tauri.js");
    const configuration = await configureApplication(
        CHECKOUT,
        output,
        profile,
        version,
        environment,
    );
    const { target, bundle } = platform;
    const arguments_ = ["run", tauri, "build", "--target", target, "--config", configuration];
    arguments_.push(
        ...(bundle.tauri === undefined ? ["--no-bundle"] : ["--bundles", bundle.tauri]),
    );

    // compile the crates the lockfile lists
    arguments_.push("--", "--locked");
    await run(
        environment.process.executable,
        arguments_,
        environment,
        join(CHECKOUT, "@destack/desktop/native"),
        { CARGO_TARGET_DIR: output, DESTACK_PROFILE: profile.name },
    );
    const { files } = environment;

    // copy the Tauri application bundle
    const compiled = join(output, target, "release");
    const application = join(directory, bundle.application);
    if (bundle.tauri === "app") {
        await files.copy(join(compiled, `bundle/macos/${profile.title}.app`), application);

        return application;
    }

    // copy the bare executable into the application directory
    await files.mkdir(application);
    await files.copyFile(
        join(compiled, basename(bundle.executable)),
        join(application, bundle.executable),
    );

    // add the Linux menu artwork and installer
    if (platform.system === "linux") {
        await files.copyFile(
            fileURLToPath(
                import.meta.resolve(`@platform/brand/icon/icon${profile.suffix}-rounded.svg`),
            ),
            join(application, "icon.svg"),
        );
        await files.writeTextFile(join(application, "install.sh"), LINUX_INSTALLER, {
            mode: 0o755,
        });
    }

    return application;
}

/** Move the executable and its resources into the application, linked from `bin`. */
async function placeExecutable(
    directory: string,
    helpers: string,
    platform: Platform,
    environment: Environment<"files">,
): Promise<void> {
    // create the platform's helper directory and its resources
    const { files } = environment;
    const bin = join(directory, "bin");
    const name = Release.executable(Release.system(platform.target));
    const resources = Install.resources(join(helpers, name));
    await files.mkdir(helpers, { recursive: true });
    await files.mkdir(resources, { recursive: true });

    // move the shipped packages into the resources
    for (const each of [DISTRIBUTION_MANIFEST, DISTRIBUTION_LAYER]) {
        await files.rename(join(bin, each), join(resources, each));
    }

    // copy rolldown's native library where the executable loads it
    const library = await locateRolldown(CHECKOUT, platform, files);
    const libraries = Install.libraries(join(helpers, name));
    await files.mkdir(libraries, { recursive: true });
    await files.copyFile(library, join(libraries, basename(library)));

    // list the toolchain beside the application in its resources
    const toolchain = join(directory, TOOLCHAIN_DIRECTORY);
    await writeToolchainManifest(toolchain, resources, environment);

    // move the executable the desktop starts into the helpers, linked from bin
    await files.rename(join(bin, name), join(helpers, name));
    await files.symlink(relative(bin, join(helpers, name)), join(bin, name));
}

/** Move a staged distribution to its destination, moving the previous build aside. */
async function replace(
    directory: string,
    destination: string,
    environment: Environment<"files">,
): Promise<void> {
    // move the previous build aside when one exists
    const { files } = environment;
    await files.mkdir(dirname(destination), { recursive: true });
    await files
        .rename(destination, `${directory}.previous`)
        .catch((error: unknown) => FileSystemError.absent(error));

    // move the staged build into place
    await files.rename(directory, destination);
}
