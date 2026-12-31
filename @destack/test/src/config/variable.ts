/** The variable listing the tiers a run includes, comma separated, every tier when absent. */
export const TIERS_VARIABLE = "DESTACK_TEST_TIERS";

/** The variable naming the file a run writes its test files' outcomes to, as Vitest's JSON. */
export const RESULTS_VARIABLE = "DESTACK_TEST_RESULTS";

/** The variable asking a run to stay up and print where its pages answer. */
export const OPEN_VARIABLE = "DESTACK_TEST_OPEN";

/** The variable marking a watching run, which reloads edited modules through Vite. */
export const WATCH_VARIABLE = "DESTACK_TEST_WATCH";

/** The variable listing the observations a run reads after each step, by file name. */
export const OBSERVE_VARIABLE = "DESTACK_TEST_OBSERVE";

/** The variable listing the axes a run plays each scenario across, as `path=value,value;...`. */
export const MATRIX_VARIABLE = "DESTACK_TEST_MATRIX";

/** The variable that saves CPU profiles of each scenario's start and steps when set to 1. */
export const PROFILE_VARIABLE = "DESTACK_TEST_PROFILE";

/** The variable that traces every test's world when set to 1. */
export const TRACE_VARIABLE = "DESTACK_TEST_TRACE";

/** The variable naming the kind of tests that a Bun process compiles views for. */
export const TRANSFORM_VARIABLE = "DESTACK_TEST_TRANSFORM_MODE";

/** The variable naming the space a run plays view scenarios in, as JSON, in memory when absent. */
export const SPACE_VARIABLE = "DESTACK_TEST_SPACE";

/** The variable listing explicitly filtered test files, comma separated, all files when absent. */
export const FILES_VARIABLE = "DESTACK_TEST_FILES";
