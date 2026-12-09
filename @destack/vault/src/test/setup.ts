import { TestRun } from "@destack/db/test";
import { BORN_SPACE, TestPackage, TestSpace, VAULT } from "@destack/machine/test";

/** Set up vault's test run with its fixture's image. */
export default TestRun.setup(new URL(import.meta.url), {
    images: [
        (run) => TestSpace.image(TestSpace.fixture(TestPackage.options([VAULT]), BORN_SPACE), run),
    ],
});
