import { TestDatabase } from "@destack/db/test";

/** Set up finance's test run. */
export default TestDatabase.setup(new URL(import.meta.url));
