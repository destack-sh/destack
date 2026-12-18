import { TestRun } from "@destack/db/test";
import { TestSpace } from "@destack/machine/test";
import { TestNotification } from "./notification.ts";
import { ACTIVITY_FIXTURE } from "./activity.ts";

/** Set up notification's test run with its fixtures' images. */
export default TestRun.setup(new URL(import.meta.url), {
    images: [
        (run) => TestSpace.image(TestNotification.fixture(), run),
        (run) => TestSpace.image(ACTIVITY_FIXTURE, run),
    ],
});
