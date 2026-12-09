import * as vitest from "vitest";
import type { ProvidedContext } from "vitest";
import type { TestProject } from "vitest/node";

/** The run's project in its setup process, whose provided values setup builds read. */
const SETUP: { project: TestProject | undefined } = { project: undefined };

/** Read a value the run's setup provides, in a test or in the setup process itself. */
export const inject = Object.assign(
    <Key extends keyof ProvidedContext>(key: Key): ProvidedContext[Key] =>
        SETUP.project === undefined ? vitest.inject(key) : SETUP.project.getProvidedContext()[key],
    {
        /** Read the provided values of a project in its setup process. */
        setup(project: TestProject): void {
            SETUP.project = project;
        },
    },
);
