import type { ViteUserConfig } from "vitest/config";
import { BunEnvironment } from "@destack/environment/bun";
import {
    MATRIX_VARIABLE,
    OBSERVE_VARIABLE,
    OPEN_VARIABLE,
    WATCH_VARIABLE,
} from "../config/variable.ts";
import { TestPlan } from "./plan.ts";

/** The variable naming the runtime `destack test` starts the plan in, Bun by default. */
const RUNTIME_VARIABLE = "DESTACK_TEST_RUNTIME";

/** Configure the tests of the package in the working directory by its plan. */
export default async function configuration(): Promise<ViteUserConfig> {
    // plan the package in the working directory, in the runtime this run starts
    const environment = BunEnvironment.system;
    const { variables, workingDirectory } = environment.process;
    const observed = variables[OBSERVE_VARIABLE];
    const isWatch = variables[WATCH_VARIABLE] === "1" || variables[OPEN_VARIABLE] === "1";
    const view = TestPlan.view({
        isOpen: variables[OPEN_VARIABLE] === "1",
        isMatrix: (variables[MATRIX_VARIABLE] ?? "") !== "",
        observe: observed === undefined ? [] : observed.split(","),
    });
    const plan = await TestPlan.of(workingDirectory, environment.files, view);
    const runtime = variables[RUNTIME_VARIABLE] === "node" ? "node" : "bun";

    return plan.configuration(environment, runtime, { isWatch });
}
