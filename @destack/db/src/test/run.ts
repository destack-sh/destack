import type { SimulationImageStore } from "@destack/environment/simulation";
import type { TestProject } from "@destack/test";
import { testImageStore, testImages } from "@destack/test/scenario";
import { TestDatabase } from "./database.ts";
import type { Dialect } from "../dialect/dialect.ts";

/** A package's test run, as its setup builds the run's images in it. */
export interface TestRun {
    /** The store of the run's images. */
    readonly store: SimulationImageStore;
    /** The variables of the run, such as the builds its worlds read. */
    readonly variables: Readonly<Record<string, string>>;
    /** The dialect its databases use, the test's own when absent. */
    readonly dialect?: Dialect;
}

/** The verbs of a package's test run. */
export const TestRun = {
    /** Set up a package's test run: the PostgreSQL test database, then the run's images before any test. */
    setup(
        module: URL,
        options: {
            /** The variables that key the run's images, such as the builds its worlds read. */
            readonly variables?: Readonly<Record<string, string>>;
            /** Build an image the tests restore, outside any test's timeout. */
            readonly images?: readonly ((run: TestRun) => Promise<unknown>)[];
        } = {},
    ): (project: TestProject) => Promise<() => Promise<void>> {
        const { variables = {}, images = [] } = options;

        return async (project) => {
            // create the test database on PostgreSQL, dropping the schemas of ended runs
            const dialect = TestDatabase.target(project);
            if (dialect === "postgresql") {
                await TestDatabase.provision(TestDatabase.address());
                await TestDatabase.prune();
                await TestDatabase.close();
            }
            const server = dialect === "postgresql" ? { server: TestDatabase.address() } : {};

            // open the run's images
            const release = await testImages(module, { ...variables, ...server })(project);
            const run = { store: await testImageStore(), variables, dialect };

            // build the images, releasing the store on failure
            try {
                for (const image of images) {
                    await image(run);
                }
            } catch (error) {
                await release();
                throw error;
            }

            return release;
        };
    },
};
