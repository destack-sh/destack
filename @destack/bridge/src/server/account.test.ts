import { ConnectionError } from "@destack/connection";
import { loan } from "@destack/connection/object";
import { InstallationError } from "@destack/installation/error";
import { expect, refusal, test } from "@destack/test";
import { SourceAccount } from "./account.ts";

/** The loan of an account. */
const LOAN = loan.reference(
    "space-01996ab0-0000-7000-8000-000000000440",
    "loan-01996ab0-0000-7000-8000-000000000441",
);

/** Read the problem of a failed lease. */
async function lease(error: Error): Promise<string | undefined> {
    const [, , message] = await refusal(SourceAccount.lease(LOAN, () => Promise.reject(error)));

    return message;
}

test("separate an ended account from a missing permission", async () => {
    const missing = InstallationError.of("INSTALLATION_NOT_FOUND", "installation not found");
    const blocked = ConnectionError.of(
        "CONNECTION_BLOCKED",
        "cannot use connection 'connection-1': disconnected",
    );
    const denied = ConnectionError.of(
        "LOAN_DENIED",
        "loan 'loan-1' is forbidden: its person cannot lend",
    );
    expect([await lease(missing), await lease(blocked), await lease(denied)]).toEqual([
        "source is unavailable: 'Unauthorized'",
        "source is unavailable: 'Unauthorized'",
        "source is unavailable: 'Forbidden'",
    ]);
});
