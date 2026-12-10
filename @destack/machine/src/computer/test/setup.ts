import { TestDistribution } from "./distribution.ts";

/** Set up the machine's test run with the distribution its tests start from. */
export default TestDistribution.setup(new URL(import.meta.url));
