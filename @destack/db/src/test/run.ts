import type { TestProject } from "@destack/test";
import { testImageStore, testImages } from "@destack/test/scenario";
import { TestDatabase } from "./database.ts";
import type { FixtureWorldImage } from "./fixture.ts";

/** The verbs of a package's test run. */
export const TestRun = {
    /** Set up a package's test run: the test database, the run's images and the fixture worlds. */
    setup(
        module: URL,
        options: {
            /** The variables that key the run's images, such as the builds its worlds read. */
            readonly variables?: Readonly<Record<string, string>>;
            /** The fixture worlds the tests copy. */
            readonly worlds?: readonly FixtureWorldImage[];
        } = {},
    ): (project: TestProject) => Promise<() => Promise<void>> {
        const { variables = {}, worlds = [] } = options;

        return async (project) => {
            // create the test database
            await TestDatabase.provision(TestDatabase.address());

            // drop the schemas of ended runs on PostgreSQL
            const dialect = TestDatabase.target(project);
            if (dialect === "postgresql") {
                await TestDatabase.prune();
                await TestDatabase.close();
            }
            const server = dialect === "postgresql" ? { server: TestDatabase.address() } : {};

            // open the run's images
            const release = await testImages(module, { ...variables, ...server })(project);
            const run = { store: await testImageStore(), variables, dialect };

            // build the fixture worlds, releasing the images on failure
            try {
                for (const world of worlds) {
                    await world(run);
                }
            } catch (error) {
                await release();
                throw error;
            }

            return release;
        };
    },
};
