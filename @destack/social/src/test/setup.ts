import { TestRun } from "@destack/db/test";
import { TestSpace } from "@destack/machine/test";
import { SOCIAL_FIXTURE } from "./social.ts";

/** Set up social's test run with its fixture's image. */
export default TestRun.setup(new URL(import.meta.url), {
    images: [(run) => TestSpace.image(SOCIAL_FIXTURE, run)],
});
