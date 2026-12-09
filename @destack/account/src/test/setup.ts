import { TestRun } from "@destack/db/test";
import { ACCOUNT_FIXTURE, TestAccount } from "./account.ts";

/** Set up account's test run with its fixture's image. */
export default TestRun.setup(new URL(import.meta.url), {
    images: [(run) => TestAccount.image(ACCOUNT_FIXTURE, run)],
});
