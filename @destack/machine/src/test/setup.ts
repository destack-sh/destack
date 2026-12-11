import { TestDatabase } from "@destack/db/test";
import type { TestProject } from "@destack/test";

/** Provision the test PostgreSQL database for machine tests targeting PostgreSQL. */
export default function setup(project: TestProject): Promise<void> {
    return TestDatabase.setup(project);
}
