import { CompilerPool, Workspace } from "@destack/build";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { testStore } from "@destack/build/test";
import { type FixtureWorldRun, TestDatabase } from "@destack/db/test";
import { SimulationImage } from "@destack/environment/simulation";
import { canonicalize, Digest, present } from "@destack/schema";
import type { TestProject } from "@destack/test";
import { testHost } from "@destack/test/host";
import {
    BUILDS_VARIABLE,
    LAYER_VARIABLE,
    SCENARIOS_VARIABLE,
    DESKTOP_PACKAGE,
    PLATFORM_PACKAGES,
    RUNTIME_PACKAGE,
    START_FIXTURE,
    TestDistribution,
} from "./distribution.ts";
import {
    FIXTURE_RELEASE,
    NEXT_RELEASE,
    SCENARIO_FIXTURES,
    TestFixture,
    WORLD_FIXTURES,
} from "./fixture.ts";
import { MachineDriver } from "../../test/driver.ts";
import { Toolchain } from "@destack/check/toolchain";
import { TelemetryScope } from "@destack/telemetry";

/** The directory in the run's images entry with the dependency trees its computers share. */
const TREES_DIRECTORY = "trees";

/** Set a run up with a package's own fixtures beside the machine's, by name and directory. */
export function setupRun(
    fixtures: Readonly<Record<string, string>> = {},
    worlds: readonly WorldImage[] = [],
): (project: TestProject) => Promise<() => Promise<void>> {
    return (project) => setup(project, fixtures, worlds);
}

/** Build the image of a fixture world the tests copy, in the run. */
type WorldImage = (run: FixtureWorldRun) => Promise<SimulationImage>;

/** Set the machine's own run up. */
export default setupRun();

/** Build the platform, the stacks and the fixtures, then the fixture worlds, and make a trash. */
async function setup(
    project: TestProject,
    fixtures: Readonly<Record<string, string>>,
    worlds: readonly WorldImage[],
): Promise<() => Promise<void>> {
    // measure each phase in the host's telemetry
    const host = testHost();
    const { span, log } = TelemetryScope.of(import.meta.destack.package, host.telemetry);
    const phase = <Result>(name: string, work: () => Promise<Result>) =>
        span(`destack.test.setup.${name}`, {}, work, { level: "info" });

    // build the platform's packages, the stacks and the fixtures at once, so each world only reads the run's store
    const built: Record<string, Digest> = {};
    const scenario: Record<string, string> = {};
    let layer: string | undefined;
    {
        await using store = await testStore();
        await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
        const workspace = await Workspace.open(
            fileURLToPath(new URL("../../../", import.meta.url)),
            compilers,
        );
        // ship the runtime, desktop, platform packages and the start fixture with their members
        const shipping = new Set<string>([START_FIXTURE]);

        // stamp every build alike, so a member several packages reach is one build
        const fixtureNames = await Promise.all(
            [...shipping].map(
                async (fixture) =>
                    (await workspace.package(new TestFixture(fixture).directory)).root.name,
            ),
        );
        const bundled = Object.fromEntries(
            [RUNTIME_PACKAGE, DESKTOP_PACKAGE, ...PLATFORM_PACKAGES, ...fixtureNames].map(
                (name) => [name, import.meta.destack.package.version] as const,
            ),
        );
        const builds = [
            [
                RUNTIME_PACKAGE,
                built,
                true,
                () => TestDistribution.runtime(workspace, bundled),
            ] as const,
            [
                DESKTOP_PACKAGE,
                built,
                true,
                () => TestDistribution.desktop(workspace, bundled),
            ] as const,
            ...PLATFORM_PACKAGES.map(
                (name) =>
                    [
                        name,
                        built,
                        true,
                        () => TestDistribution.platform(name, workspace, bundled),
                    ] as const,
            ),
            ...[...WORLD_FIXTURES, START_FIXTURE, ...SCENARIO_FIXTURES].map(
                (name) =>
                    [
                        name,
                        SCENARIO_FIXTURES.some((each) => each === name) ? scenario : built,
                        shipping.has(name),
                        () =>
                            MachineDriver.build(
                                name,
                                workspace,
                                shipping.has(name)
                                    ? import.meta.destack.package.version
                                    : FIXTURE_RELEASE,
                                bundled,
                            ),
                    ] as const,
            ),
            ...Object.entries(fixtures).map(
                ([name, directory]) =>
                    [
                        name,
                        scenario,
                        false,
                        () =>
                            TestDistribution.compile(
                                workspace,
                                directory,
                                FIXTURE_RELEASE,
                                bundled,
                            ),
                    ] as const,
            ),
        ];
        await phase("build", () =>
            Promise.all(
                builds.map(async ([name, digests, isShipped, build]) => {
                    // make an image of the package, and take each member it runs with
                    const { image, members } = await span(
                        "destack.test.setup.package",
                        { "destack.package.name": name },
                        build,
                    );
                    digests[name] = image;
                    if (isShipped) {
                        for (const [member, memberImage] of members) {
                            // refuse two images of one member, as every build stamps the same versions
                            const recorded = built[member];
                            if (recorded !== undefined && recorded !== memberImage) {
                                throw new TypeError(
                                    `member '${member}' is invalid: has images '${recorded}' and '${memberImage}'`,
                                );
                            }
                            built[member] = memberImage;
                        }
                    }
                }),
            ),
        );

        // make an image of the next release of the fixture updates install
        built[NEXT_RELEASE.name] = await phase("release", () =>
            TestDistribution.release(
                store,
                present(built[NEXT_RELEASE.fixture], `the run's image of ${NEXT_RELEASE.fixture}`),
                NEXT_RELEASE.version,
            ),
        );

        // write the layer every computer ships
        layer = await phase("layer", async () =>
            TestDistribution.write(await TestDistribution.bundled(store, built, []), store),
        );
    }

    // hand the images to the tests and to the templates the setup builds
    project.provide("built", built);
    const shipped = present(layer, "the run's layer");
    project.provide("layer", shipped);
    project.provide("scenarios", scenario);
    const variables = {
        [BUILDS_VARIABLE]: canonicalize(built),
        [LAYER_VARIABLE]: shipped,
        [SCENARIOS_VARIABLE]: canonicalize(scenario),
    };

    // open the run's images, keyed by the builds as well as the sources
    for (const [name, image] of Object.entries(built)) {
        log.debug("destack.test.image.opened", {
            "destack.package.name": name,
            "destack.image": image,
        });
    }
    log.info("destack.test.builds.opened", {
        "destack.test.builds": await Digest.json(built, host.crypto),
    });
    const release = await phase("run", () =>
        TestDatabase.setup(new URL(import.meta.url), variables)(project),
    );

    // build the fixture worlds the package's tests copy before any test starts, as each is large
    const images = present(project.getProvidedContext().images, "the run's images");
    const run = {
        store: SimulationImage.store({ ...images, files: host.files }),
        variables,
        dialect: TestDatabase.target(project),
    };
    await phase("worlds", async () => {
        for (const world of worlds) {
            await world(run);
        }
    });

    // move the computers' state directories into one trash, removed with the run, as Bazel's execroots
    const { files } = host;
    const trash = await files.makeTemporaryDirectory("destack-machine-trash-");
    project.provide("trash", trash);

    // place the computers' dependency trees beside the images linking into them, removed with them
    const trees = join(images.directory, TREES_DIRECTORY);
    await files.mkdir(trees, { recursive: true });
    project.provide("trees", await files.realPath(trees));

    return async () => {
        await release();
        await files.remove(trash, { recursive: true, force: true });
    };
}
