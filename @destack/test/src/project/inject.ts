import type { ProvidedContext } from "vitest";
import type { TestProject } from "vitest/node";
import { environmentProvidedContext, vitestInject } from "../runner/bun.ts";

/** The run's project in its setup process, whose provided values setup builds read. */
const SETUP: { project: TestProject | undefined } = { project: undefined };

/** Values provided directly outside a Vitest worker (such as a direct Bun run). */
const DIRECT: Partial<ProvidedContext> = { ...environmentProvidedContext() };

/** Read a value the run's setup provides, in a test or in the setup process itself. */
export const inject = Object.assign(
    <Key extends keyof ProvidedContext>(key: Key): ProvidedContext[Key] => {
        // prefer direct Bun runner values, then setup project context, else Vitest
        const direct = DIRECT[key];
        if (direct !== undefined) {
            return direct;
        }
        if (SETUP.project !== undefined) {
            return SETUP.project.getProvidedContext()[key];
        }

        return vitestInject(key);
    },
    {
        /** Read the provided values of a project in its setup process. */
        setup(project: TestProject): void {
            SETUP.project = project;
        },
        /** Provide values directly for a non-Vitest runner, returning a restore function. */
        provide(values: Partial<ProvidedContext>): () => void {
            const snapshot: Partial<ProvidedContext> = { ...DIRECT };
            Object.assign(DIRECT, values);

            return () => {
                for (const key of Object.keys(DIRECT)) {
                    Reflect.deleteProperty(DIRECT, key);
                }
                Object.assign(DIRECT, snapshot);
            };
        },
    },
);
