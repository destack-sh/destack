import type { SimulationImageStore } from "@destack/environment/simulation";
import type { TestProject } from "@destack/test";
import { testImageStore, testImages } from "@destack/test/scenario";
import { TestDatabase } from "./database.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { PackageDefinition } from "@destack/package";
import { testHost } from "@destack/test/host";
import { join } from "node:path";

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
    /** Set up a package's test run: its PostgreSQL database, then its images before any test. */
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

            // build the images, except for an override's files, which restore none
            const built = (await TestRun.isOverride(project)) ? [] : images;
            try {
                for (const image of built) {
                    await image(run);
                }
            } catch (error) {
                await release();
                throw error;
            }

            return release;
        };
    },

    /** Report whether a project runs the files an override puts on another database. */
    async isOverride(project: TestProject): Promise<boolean> {
        // read the package's databases, SQLite alone by default
        const path = join(project.config.root, "destack.json");
        const text = await testHost().files.readTextFile(path);
        const definition = PackageDefinition.read(text, path);
        const databases = definition.test?.databases ?? ["sqlite"];

        return !databases.includes(TestDatabase.target(project));
    },
};
