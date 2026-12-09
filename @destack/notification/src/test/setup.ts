import { FixtureWorld, TestRun } from "@destack/db/test";
import { TestNotification } from "./notification.ts";

/** Set up notification's test run with its fixture world. */
export default TestRun.setup(new URL(import.meta.url), {
    worlds: [(run) => FixtureWorld.image(TestNotification.fixture(), run)],
});
