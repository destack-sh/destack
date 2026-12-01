import { TestDatabase } from "@destack/db/test";

/** Set up notification's test run. */
export default TestDatabase.setup(new URL(import.meta.url));
