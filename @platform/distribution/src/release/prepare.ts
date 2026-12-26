import type { Environment, HostCapability } from "@destack/environment";
import { schema, Version } from "@destack/schema";
import { run } from "../distribution/command.ts";
import { print } from "../distribution/output.ts";
import { CHECKOUT } from "../distribution/checkout.ts";
import { readCommit } from "../distribution/distribution.ts";
import { Installer, PLATFORMS, SIGNERS } from "../distribution/platform.ts";
import { RepositoryConfiguration } from "../repository/configuration.ts";
import { DESCRIPTION_PATH } from "../repository/layout.ts";
import { RepositoryRenewal } from "../repository/renewal.ts";
import { ReleaseDescription } from "./description.ts";

/** The number of a run of the release workflow, which GitHub counts up from one. */
const RunNumber = schema
    .string()
    .regex(/^[1-9]\d*$/u)
    .transform(Number);

/** Select a release run's version and work before building or exposing signing credentials. */
export async function prepareRelease(environment: Environment<HostCapability>): Promise<void> {
    // publish only from main, reading what the feed published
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

    // number the release by its run, which never repeats
    const number = RunNumber.parse(environment.process.variables["GITHUB_RUN_NUMBER"]);
    const version = Version.at(environment.clock.now(), number);

    // build when main moved past the published release's commit
    const commit = await readCommit(CHECKOUT, environment);
    const isBuilding = published === undefined || !published.isBuiltFrom(commit);
    const isPublishingBuild = isPublishing && isBuilding;

    // refuse a release that the published one cannot talk to
    if (published !== undefined && isBuilding) {
        const target = published.target(DESCRIPTION_PATH);
        const description = new ReleaseDescription(published.version);
        await description.pull(target, configuration, CHECKOUT, environment);
        await ReleaseDescription.compare(environment);
    }

    // require one signer for the signed platforms, as one job on its runner notarizes them together
    const signed = PLATFORMS.filter(({ signer }) => signer !== undefined);
    const signers = [...new Set(signed.map(({ signer }) => signer))];
    const [name] = signers;
    if (name === undefined || signers.length > 1) {
        throw new Error(`sign the platforms with one signer, not with '${signers.join(", ")}'`);
    }
    const signing = SIGNERS[name].runner;

    // expose identical public build choices to every job
    const outputs = {
        version,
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
        published: String(published !== undefined),
    };
    await writeOutputs(outputs, environment);

    // report the selected work
    print(
        `Destack ${version} from ${commit}: build ${outputs.build}, publish ${outputs.publish}, published ${outputs.published}`,
        environment,
    );
}

/** Print the version a release built here takes: this month's first, as no feed precedes it. */
export async function printReleaseVersion(environment: Environment<HostCapability>): Promise<void> {
    print(Version.first(environment.clock.now()), environment);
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
            runner: SIGNERS[signer].runner,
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
