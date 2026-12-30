import { TestRun } from "@destack/db/test";
import { TestSpace } from "@destack/machine/test";
import { RELEASES } from "../../tests/fixture/finance.ts";
import { TestFinance } from "./finance.ts";

/** Set up finance's test run with its fixture's image. */
export default TestRun.setup(new URL(import.meta.url), {
    images: [(run) => TestSpace.image(TestFinance.fixture(RELEASES), run)],
});
