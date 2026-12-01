import { TestDatabase } from "@destack/db/test";

/** Set up vault's test run. */
export default TestDatabase.setup(new URL(import.meta.url));
