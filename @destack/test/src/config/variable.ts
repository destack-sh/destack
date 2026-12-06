/** The variable listing the tiers a run includes, comma separated, every tier when absent. */
export const TIERS_VARIABLE = "DESTACK_TEST_TIERS";

/** The variable naming the file a run writes its test files' outcomes to, as Vitest's JSON. */
export const RESULTS_VARIABLE = "DESTACK_TEST_RESULTS";

/** The variable asking a run to show its pages in a headed browser, which stay open. */
export const SHOW_VARIABLE = "DESTACK_TEST_SHOW";

/** The variable listing the observations a run reads after each step, by file name. */
export const OBSERVE_VARIABLE = "DESTACK_TEST_OBSERVE";

/** The variable listing the axes a run plays each scenario across, as `path=value,value;...`. */
export const MATRIX_VARIABLE = "DESTACK_TEST_MATRIX";

/** The variable asking a run to describe and trace slow tests' worlds too, when set to 1. */
export const TRACE_VARIABLE = "DESTACK_TEST_TRACE";

/** The variable naming the space a run plays view scenarios in, as JSON, a preview when absent. */
export const SPACE_VARIABLE = "DESTACK_TEST_SPACE";
