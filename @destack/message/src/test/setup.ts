import { TestRun } from "@destack/db/test";
import { TestSpace } from "@destack/machine/test";
import { TestMessage } from "./message.ts";

/** Set up message's test run with its fixture's image. */
export default TestRun.setup(new URL(import.meta.url), {
    images: [(run) => TestSpace.image(TestMessage.fixture(), run)],
});
