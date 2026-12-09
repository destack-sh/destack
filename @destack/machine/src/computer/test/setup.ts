import { FixtureWorld } from "@destack/db/test";
import { BORN_SPACE, PLATFORM_HOME, TestSpace } from "../../test/space.ts";
import { TestComputer } from "./computer.ts";
import { TestDistribution } from "./distribution.ts";

/** Set up the machine's test run with its fixture worlds. */
export default TestDistribution.setup(new URL(import.meta.url), {
    worlds: [
        (run) => FixtureWorld.image(TestComputer.universe(), run),
        (run) => FixtureWorld.image(TestComputer.homeFixture([]), run),
        (run) => FixtureWorld.image(TestSpace.fixture({}, BORN_SPACE), run),
        (run) => FixtureWorld.image(TestSpace.fixture({}, PLATFORM_HOME), run),
    ],
});
