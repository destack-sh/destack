import { CHECKOUT } from "../distribution/checkout.ts";
import { join } from "node:path";
import { type Installer, releaseVersion } from "../distribution/index.ts";
import { MacSigning } from "../signing/apple.ts";
import { run } from "../distribution/command.ts";
import { Profile } from "@destack/update/release";
import type { Environment, HostCapability } from "@destack/environment";

/** The format of a disk image, whose small files take twice the space on APFS. */
const IMAGE_FORMAT = ["-format", "ULFO", "-fs", "HFS+"] as const;

/** Build a disk image of a target's application, from the notarized one or the archive. */
export async function buildMacInstaller(
    installer: Installer,
    environment: Environment<HostCapability>,
    notarized?: string,
): Promise<string> {
    // require macOS, and stage below a private temporary directory
    if (environment.host.os !== "darwin") {
        throw new Error("build the macOS application on macOS");
    }
    const { files } = environment;
    const version = releaseVersion(environment);
    const output = join(CHECKOUT, "dist", version);
    const staging = await files.makeTemporaryDirectory("destack-macos-");
    const image = join(staging, "image");
    const title = new Profile("release").title;
    const signing = new MacSigning(environment);
    try {
        // copy the notarized application into the image, else the archive's
        await files.mkdir(image);
        const source =
            notarized ?? (await unpack(installer.name, staging, output, version, environment));
        const application = join(image, `${title}.app`);
        await run("ditto", [source, application], environment);

        // sign and notarize the archive's, as a second signature needs a ticket of its own
        if (notarized === undefined) {
            await signing.sign(application);
            await signing.notarize(application);
        }
        await signing.verify(application);
        const name = `destack-${version}-${installer.name}.${installer.format}`;

        return await createImage(title, name, image, staging, output, signing);
    } finally {
        await files.remove(staging, { recursive: true, force: true });
    }
}

/** Unpack a target's application from its distribution archive. */
async function unpack(
    target: string,
    staging: string,
    output: string,
    version: string,
    environment: Environment<"files" | "process">,
): Promise<string> {
    // unpack the application from its archive, its compiled CLI payload unchanged
    await environment.files.mkdir(join(staging, target));
    await run(
        "tar",
        [
            "-xzf",
            join(output, `destack-${version}-${target}.tar.gz`),
            "-C",
            join(staging, target),
            "Destack.app",
        ],
        environment,
    );

    return join(staging, target, "Destack.app");
}

/** Create, verify and sign the disk image and move it into the output directory. */
async function createImage(
    title: string,
    name: string,
    image: string,
    staging: string,
    output: string,
    signing: MacSigning,
): Promise<string> {
    // let Finder provide the standard installation interaction
    const { environment } = signing;
    await environment.files.symlink("/Applications", join(image, "Applications"));
    const temporary = join(staging, name);
    await run(
        "hdiutil",
        ["create", "-volname", title, "-srcfolder", image, ...IMAGE_FORMAT, temporary],
        environment,
    );

    // verify and sign the image before moving it into the output
    await run("hdiutil", ["verify", temporary], environment);
    await signing.image(temporary);
    await environment.files.rename(temporary, join(output, name));

    return join(output, name);
}
