import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { CompilerPool } from "@destack/build";
import type { BuildReader } from "@destack/package/manifest";
import { testStore } from "@destack/build/test";
import { TestRun } from "@destack/db/test";
import { TestSpace } from "@destack/machine/test";
import { FORGE_FIXTURE } from "../../src/test/forge.ts";
import { nth } from "@destack/schema";
import { ANSWER_VERSIONS, FIXTURE_VERSION, type FixturePackage, FixtureSource } from "./package.ts";
import { testHost } from "@destack/test/host";
import { Toolchain } from "@destack/package/toolchain";

/** The test runner with provided values that pass the builds to each test. */
declare module "vitest" {
    /** The values the global setup provides to every test. */
    export interface ProvidedContext {
        /** The directory with the run's fixture builds, by package name and version. */
        builds: string;
    }
}

/** Open the run and build each fixture release once per run, removed at its end. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
    // set the run up with the forge's fixture image
    const release = await TestRun.setup(new URL(import.meta.url), {
        images: [(run) => TestSpace.image(FORGE_FIXTURE, run)],
    })(project);

    // build the releases into a directory, through the store builds keep across runs
    const { files } = testHost();
    const builds = await files.makeTemporaryDirectory("destack-forge-builds-");
    await build(builds);

    // provide the builds to the tests, releasing the run and removing the builds at its end
    project.provide("builds", builds);

    return async () => {
        await files.remove(builds, { recursive: true });
        await release();
    };
}

/** Build every fixture release into a directory by package name and version. */
async function build(builds: string): Promise<void> {
    // copy the sources, building on one pool of compilers over the persistent test store
    const host = testHost();
    const sources = await host.files.makeTemporaryDirectory("destack-forge-sources-");
    try {
        await using store = await testStore();
        await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());

        // build answer's releases, then greeting's on answer's first
        const answer = await FixtureSource.open("answer", sources, compilers);
        const answers = await answer.build([], ANSWER_VERSIONS);
        const greeting = await FixtureSource.open("greeting", sources, compilers);
        const greetings = await greeting.build([nth(answers, 0)], [FIXTURE_VERSION]);

        // keep each build by package and version
        const kept: readonly (readonly [FixturePackage, string, BuildReader])[] = [
            ...answers.map((built) => ["answer", built.manifest.package.version, built] as const),
            ...greetings.map(
                (built) => ["greeting", built.manifest.package.version, built] as const,
            ),
        ];
        for (const [name, version, built] of kept) {
            await host.files.mkdir(join(builds, name), { recursive: true });
            await built.writeDirectory(join(builds, name, version), host.files);
        }
    } finally {
        await host.files.remove(sources, { recursive: true });
    }
}
