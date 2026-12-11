import { TestRun } from "@destack/db/test";
import { TestSpace } from "@destack/machine/test";
import { TestNotification } from "./notification.ts";

/** Set up notification's test run with its fixture's image. */
export default TestRun.setup(new URL(import.meta.url), {
    images: [(run) => TestSpace.image(TestNotification.fixture(), run)],
});
