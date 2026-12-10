import type { PackageBuildOptions } from "../../../src/index.ts";
import { testEngine } from "../../../src/test/engine.ts";

/** Compile public modules and their declarations, their dependencies external. */
export const request = {
    dependencies: {},
    links: {},
    engine: await testEngine(),
    mode: "release",
    outputs: {
        library: {
            kind: "module",
            runtime: "bun",
        },
    },
} satisfies Omit<PackageBuildOptions, "directory">;
