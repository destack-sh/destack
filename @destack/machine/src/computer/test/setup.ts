import { BORN_SPACE, PLATFORM_HOME, TestSpace } from "../../test/space.ts";
import { TestDistribution } from "./distribution.ts";
import { computers, home, journalHome } from "../../scenario/home.ts";

/** Set up the machine's test run with the images and scenarios its tests restore. */
export default TestDistribution.setup(new URL(import.meta.url), {
    images: [
        (run) => TestSpace.image(TestSpace.fixture({}, BORN_SPACE), run),
        (run) =>
            TestSpace.image(TestSpace.fixture({ isEnforcingEntitlements: true }, BORN_SPACE), run),
        (run) => TestSpace.image(TestSpace.fixture({}, PLATFORM_HOME), run),
    ],
    scenarios: [home, computers, journalHome],
});
