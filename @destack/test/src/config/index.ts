export {
    defineConfiguration,
    TIERS_VARIABLE,
    RESULTS_VARIABLE,
    SHOW_VARIABLE,
    SPACE_VARIABLE,
    MATRIX_VARIABLE,
    OBSERVE_VARIABLE,
    scenarioPlugin,
    type ProjectConfiguration,
    type TestConfiguration,
} from "./config.ts";
export { TEST_TIERS, type TestTier } from "./tier.ts";
export type { TestMatrix } from "../project/index.ts";
export { configDefaults, mergeConfig } from "vitest/config";
export type {
    UserWorkspaceConfig as ProjectConfig,
    ViteUserConfigExport as Config,
} from "vitest/config";
