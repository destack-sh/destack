import { TestDatabase } from "./database.ts";

/** Set up db's test run. */
export default TestDatabase.setup(new URL(import.meta.url));
