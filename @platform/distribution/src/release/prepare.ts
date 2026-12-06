import type { Environment, HostCapability } from "@destack/environment";
import { Version } from "@destack/schema";
import { Release } from "@destack/update/release";
import { run } from "../distribution/command.ts";
import { print } from "../distribution/output.ts";
import { CHECKOUT } from "../distribution/checkout.ts";
import { readCommit } from "../distribution/distribution.ts";
import { Installer, PLATFORMS } from "../distribution/platform.ts";
import { RepositoryConfiguration } from "../repository/configuration.ts";
import { RepositoryRenewal } from "../repository/renewal.ts";

/** Select a release run's version and work before building or exposing signing credentials. */
export async function prepareRelease(environment: Environment<HostCapability>): Promise<void> {
    // publish only from main, reading what the feed published, which versions follow
    const configuration = new RepositoryConfiguration(environment);
    const isPublishing = environment.process.variables["GITHUB_REF"] === "refs/heads/main";
    if (isPublishing) {
        const ancestry = ["merge-base", "--is-ancestor", "HEAD", "origin/main"];
        await run("git", ancestry, environment, CHECKOUT);
    }
    const published = await RepositoryRenewal.read(
        configuration.url,
        configuration.root(),
        environment,
    );
    const release = selectRelease(published?.version, environment);

    // build when main moved past the published release's commit, else renew what is published
    const commit = await readCommit(CHECKOUT, environment);
    const isBuilding = published === undefined || !published.isBuiltFrom(commit);
    const isPublishingBuild = isPublishing && isBuilding;
    const isRenewing = published !== undefined && !isBuilding;

    // require one runner for the platforms with a signer, as one job notarizes them together
    const signed = PLATFORMS.filter(({ signer }) => signer !== undefined);
    const runners = [...new Set(signed.map(({ runner }) => runner))];
    const [signing] = runners;
    if (signing === undefined || runners.length > 1) {
        throw new Error(`sign the platforms on one runner, not on '${runners.join(", ")}'`);
    }

    // expose identical public build choices to every job
    const outputs = {
        version: release.version,
        build: String(isBuilding),
        publish: String(isPublishingBuild),
        targets: JSON.stringify(PLATFORMS.map(({ target, runner }) => ({ target, runner }))),
        verified: JSON.stringify(
            PLATFORMS.map(({ target, verifier }) => ({ target, runner: verifier })),
        ),
        signed: signed.map(({ target }) => target).join(" "),
        signer: signing,
        unsigned: globTargets(
            PLATFORMS.filter(({ signer }) => signer === undefined).map(({ target }) => target),
        ),
        installers: JSON.stringify(describeInstallers()),
        names: PLATFORMS.map(({ target }) => target).join(" "),
        renew: String(isRenewing),
        published: String(published !== undefined),
    };
    await writeOutputs(outputs, environment);

    // report the selected work
    print(
        `Destack ${release.version} from ${commit}: build ${outputs.build}, publish ${outputs.publish}, renew ${outputs.renew}, published ${outputs.published}`,
        environment,
    );
}

/** Print the version a release built here takes: this month's first, as no feed precedes it. */
export async function printReleaseVersion(environment: Environment<HostCapability>): Promise<void> {
    print(selectRelease(undefined, environment).version, environment);
}

/** Select the release after the feed's published one in its month, else this month's first. */
function selectRelease(published: string | undefined, environment: Environment): Release {
    // take the release after the published one in this month, else this month's first
    const first = Version.first(environment.clock.now());
    const isThisMonth = published !== undefined && Version.compare(published, first) >= 0;

    return new Release(isThisMonth ? Version.next(published) : first, "aarch64-apple-darwin");
}

/** Describe each installer's build: its format, name, runner, signer and the artifacts it reads. */
function describeInstallers(): Record<string, string>[] {
    return Installer.list().map(({ installer, platforms }) => {
        // require one signer across the applications an installer ships
        const signers = new Set(platforms.map(({ signer }) => signer));
        const [signer] = signers;
        if (signers.size !== 1 || signer === undefined) {
            throw new Error(`the '${installer.name}' installer requires one signer`);
        }

        return {
            format: installer.format,
            name: installer.name,
            runner: installer.runner,
            signer,
            targets: globTargets(platforms.map(({ target }) => target)),
        };
    });
}

/** Match any of the targets with a glob, which expands braces only around two or more choices. */
function globTargets(targets: readonly string[]): string {
    const [target] = targets;

    return targets.length === 1 && target !== undefined ? target : `{${targets.join(",")}}`;
}

/** Append the job outputs to the `GITHUB_OUTPUT` file. */
async function writeOutputs(
    outputs: Record<string, string>,
    environment: Environment<"files" | "process">,
): Promise<void> {
    // require the output file of the workflow step
    const output = environment.process.variables["GITHUB_OUTPUT"];
    if (output === undefined || output === "") {
        throw new Error("release preparation requires GITHUB_OUTPUT");
    }

    // write one name=value line per output
    await environment.files.writeTextFile(
        output,
        Object.entries(outputs)
            .map(([name, value]) => `${name}=${value}\n`)
            .join(""),
        { append: true },
    );
}
