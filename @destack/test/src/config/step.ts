import type { TestArtifactBase } from "vitest";

/** The type of the artifact a scenario records as a step begins, which the watchdog times. */
export const STEP_ARTIFACT = "destack:step";

/** The milliseconds a step may take: ten times the slowest scenario step, about a second. */
export const STEP_LIMIT = 10_000;

/** A step a scenario begins, which the watchdog times. */
export interface StepArtifact extends TestArtifactBase {
    /** The artifact's type. */
    readonly type: typeof STEP_ARTIFACT;
    /** The step as the scenario's log writes it. */
    readonly label: string;
    /** The milliseconds the step may take: the step limit for each of its takes. */
    readonly limit: number;
}

/** The artifacts the run's tests record. */
declare module "vitest" {
    /** The artifacts the run's tests record. */
    interface TestArtifactRegistry {
        /** A step a scenario begins. */
        [STEP_ARTIFACT]: StepArtifact;
    }
}
