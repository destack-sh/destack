import { FixtureWorld, TestRun } from "@destack/db/test";
import { ACCOUNT_FIXTURE } from "./account.ts";

/** Set up account's test run with its fixture world. */
export default TestRun.setup(new URL(import.meta.url), {
    worlds: [(run) => FixtureWorld.image(ACCOUNT_FIXTURE, run)],
});
