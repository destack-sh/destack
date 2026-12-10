import type { TestProject } from "@destack/test";
import { testImages } from "@destack/test/scenario";
import { TestDatabase } from "./database.ts";

/** The verbs of a package's test run. */
export const TestRun = {
    /** Set up a package's test run: the PostgreSQL test database, then the run's image store. */
    setup(
        module: URL,
        options: {
            /** The variables that key the run's images, such as the builds its worlds read. */
            readonly variables?: Readonly<Record<string, string>>;
        } = {},
    ): (project: TestProject) => Promise<() => Promise<void>> {
        const { variables = {} } = options;

        return async (project) => {
            // create the test database on PostgreSQL, dropping the schemas of ended runs
            const dialect = TestDatabase.target(project);
            if (dialect === "postgresql") {
                await TestDatabase.provision(TestDatabase.address());
                await TestDatabase.prune();
                await TestDatabase.close();
            }
            const server = dialect === "postgresql" ? { server: TestDatabase.address() } : {};

            // open the run's images, each built when a test first restores it
            return await testImages(module, { ...variables, ...server })(project);
        };
    },
};
