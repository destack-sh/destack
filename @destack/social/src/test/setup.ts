import { FixtureWorld, TestRun } from "@destack/db/test";
import { SOCIAL_FIXTURE } from "./social.ts";

/** Set up social's test run with its fixture world. */
export default TestRun.setup(new URL(import.meta.url), {
    worlds: [(run) => FixtureWorld.image(SOCIAL_FIXTURE, run)],
});
