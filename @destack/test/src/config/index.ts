export {
    defineConfiguration,
    scenarioPlugin,
    Watchdog,
    type ProjectConfiguration,
    type TestConfiguration,
} from "./config.ts";
export { TestCode } from "./code.ts";
export { TEST_TIERS, type TestTier } from "./tier.ts";
export * from "./variable.ts";
export type { TestMatrix } from "../project/index.ts";
export { configDefaults, mergeConfig } from "vitest/config";
export type {
    UserWorkspaceConfig as ProjectConfig,
    ViteUserConfigExport as Config,
} from "vitest/config";
