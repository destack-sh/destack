import { expect, test } from "@destack/test";
import { AWAITING_APPROVAL, Status } from "./status.ts";

/** The waiting reasons the records below declare. */
const WAITING = ["WaitingForResources"];

/** Read the progress of a record at generation 2, judged and synced at some generations. */
function progress(observedGeneration: number, syncedGeneration: number, reason: string | null) {
    const status = { generation: 2, observedGeneration, syncedGeneration, reason, message: "" };

    return Status.progress(status, WAITING);
}

test("read a record's progress", () => {
    // read each state of a record whose latest change is generation 2
    expect({
        unobserved: progress(0, 0, null),
        earlierFailure: progress(1, 1, "RELEASE_BLOCKED"),
        failed: progress(2, 1, "RELEASE_BLOCKED"),
        approval: progress(2, 1, AWAITING_APPROVAL),
        waiting: progress(2, 1, "WaitingForResources"),
        unsynced: progress(2, 1, null),
        current: progress(2, 2, null),
    }).toEqual({
        unobserved: "waiting",
        // wait on a failure of the earlier change, as no pass judged the latest one yet
        earlierFailure: "waiting",
        // fail on an undeclared reason, a pass's failure at the latest change
        failed: "failed",
        approval: "approval",
        waiting: "waiting",
        // wait until a pass reconciles the latest change to the end
        unsynced: "waiting",
        current: "current",
    });
});
