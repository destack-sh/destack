import { join, resolve } from "node:path";
import { CompilerPool, BuildLinker, Workspace } from "@destack/build";
import { Toolchain } from "@destack/package/toolchain";
import type { Environment, HostCapability } from "@destack/environment";
import { StaticExport } from "@destack/machine";
import { WORKERD_COMPATIBILITY_DATE } from "@destack/package/runtime";
import { type Digest, found, present } from "@destack/schema";
import { PlatformBuild } from "@platform/distribution";
import { ACCOUNT_ID, CloudflareCredentials } from "../cloudflare/credential.ts";
import { ROOT, Root, WRANGLER_VARIABLES } from "../deployment/root.ts";
import { CHECKOUT, releaseVersion } from "@platform/distribution";

/** The site's package, by its directory below the checkout's root. */
const SITE = "@platform/site";

/** The site's static view, which its package declares. */
const VIEW = "site";

/** The Worker serving the site's files at destack.sh. */
const WORKER = "destack-site";

/** Export the site into .wrangler/site, for wrangler to deploy with its own login. */
export async function exportSite(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // refuse arguments, as the site has one deployment
    if (arguments_.length > 0) {
        throw new Error(`site export takes nothing more: '${arguments_.join(" ")}'`);
    }

    // write it into the checkout's .wrangler/site
    await writeSite(environment);
}

/** Export the site and deploy its Worker. */
export async function deploySite(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // refuse arguments, as the site has one deployment
    if (arguments_.length > 0) {
        throw new Error(`site deploy takes nothing more: '${arguments_.join(" ")}'`);
    }

    // deploy the exported files as the site's Worker
    const path = await writeSite(environment);
    await Root.execute(
        resolve(ROOT, "node_modules/.bin/wrangler"),
        ["deploy", "--config", path],
        {
            ...Root.inherited(environment.process.variables, WRANGLER_VARIABLES),
            ...(await CloudflareCredentials.resolve(environment)).environment,
            WRANGLER_SEND_METRICS: "false",
        },
        environment,
    );
}

/** Build the site with its releases and export it as its Worker, answering its configuration. */
async function writeSite(environment: Environment<HostCapability>): Promise<string> {
    // build the platform's releases, and the site's image in the same store
    await using platform = await PlatformBuild.build(CHECKOUT, environment, {
        version: releaseVersion(environment),
        mode: "release",
    });
    const { store } = platform;
    const image = await siteImage(platform);

    // link the site's pages, bound to the platform's browser bundle, as a machine serves a release
    const platformBundle = present(
        platform.bundles.find(
            (bundle) => bundle.runtime === "browser" && bundle.linkage === "static",
        ),
        "the platform's browser bundle",
    );
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");
    const bundle = linked.bind(platformBundle);

    // export the site's view into a fresh directory, as a machine's origin serves a release
    const directory = resolve(ROOT, ".wrangler", "site");
    const assets = join(directory, "public");
    await environment.files.remove(directory, { recursive: true, force: true });
    await new StaticExport(assets, store, environment).write(image, VIEW, bundle);

    // configure the files as the site's Worker, which serves its pages as the site's host configuration has them
    const configuration = {
        name: WORKER,
        account_id: ACCOUNT_ID,
        compatibility_date: WORKERD_COMPATIBILITY_DATE,
        assets: {
            directory: "public",
            html_handling: "auto-trailing-slash",
            not_found_handling: "404-page",
        },
    };
    const path = join(directory, "wrangler.json");
    await environment.files.writeTextFile(path, `${JSON.stringify(configuration, null, 4)}\n`);

    return path;
}

/** Build the site's package in the platform's store, answering its image. */
async function siteImage(platform: PlatformBuild): Promise<Digest> {
    // build and make an image of the site's units with the platform's compilers
    await using compilers = await CompilerPool.open(platform.store, async () =>
        Toolchain.workspace(),
    );
    const workspace = await Workspace.open(CHECKOUT, compilers, { version: platform.version });
    const site = await workspace.package(join(CHECKOUT, SITE), "release");
    const images = await site.images({}, "none");

    return found(images, SITE).image;
}
