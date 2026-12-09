import { BORN_SPACE, PLATFORM_HOME, TestSpace } from "../../test/space.ts";
import { TestComputer } from "./computer.ts";
import { TestDistribution } from "./distribution.ts";

/** Set up the machine's test run with the images its tests restore. */
export default TestDistribution.setup(new URL(import.meta.url), {
    images: [
        (run) => TestComputer.universe(run),
        (run) => TestComputer.image(TestComputer.fixture([]), run),
        (run) => TestSpace.image(TestSpace.fixture({}, BORN_SPACE), run),
        (run) => TestSpace.image(TestSpace.fixture({}, PLATFORM_HOME), run),
    ],
});
