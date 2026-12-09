import { FixtureWorld } from "@destack/db/test";
import { TestComputer, TestDistribution } from "@destack/machine/computer/test";
import { fileURLToPath } from "node:url";

/** The fixture packages terminal tests install, by name and directory. */
const FIXTURES = Object.fromEntries(
    ["notebooks", "starter", "viewer", "greeter"].map((name) => [
        name,
        fileURLToPath(new URL(`../../tests/fixture/${name}/`, import.meta.url)),
    ]),
);

/** Set up the CLI's test run with its fixtures and the home world terminals copy. */
export default TestDistribution.setup(new URL(import.meta.url), {
    fixtures: FIXTURES,
    worlds: [(run) => FixtureWorld.image(TestComputer.homeFixture([]), run)],
});
