import { FixtureWorld, TestRun } from "@destack/db/test";
import { TestMessage } from "./message.ts";

/** Set up message's test run with its fixture world. */
export default TestRun.setup(new URL(import.meta.url), {
    worlds: [(run) => FixtureWorld.image(TestMessage.fixture(), run)],
});
