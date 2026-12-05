import { expect, test } from "@destack/test";
import { AWAITING_APPROVAL, type Decision, Status } from "./status.ts";

/** The conditions the records below declare, in order. */
const CONDITIONS = ["place", "limit"];

/** Observe a decision at a generation. */
function at(observedGeneration: number, decision: Decision) {
    return { ...decision, observedGeneration, changedAt: 0 };
}

/** A synced decision. */
const SYNCED = { status: "true", reason: "Synced", message: "" } as const;
/** A decision waiting on a move. */
const MOVING = { status: "unknown", reason: "Moving", message: "moving" } as const;
/** A decision waiting on approval. */
const APPROVAL = { status: "unknown", reason: AWAITING_APPROVAL, message: "" } as const;
/** A failed decision. */
const BLOCKED = { status: "false", reason: "RELEASE_BLOCKED", message: "blocked" } as const;

/** Read a record's progress and cause at generation 2 with some conditions. */
function read(conditions: Status["conditions"]) {
    const status = { generation: 2, conditions };

    return [Status.progress(status, CONDITIONS), Status.cause(status, CONDITIONS)?.name ?? null];
}

test("read a record's progress from its conditions", () => {
    // read each state of a record whose latest change is generation 2
    expect({
        unobserved: read({}),
        partial: read({ place: at(2, SYNCED) }),
        stale: read({ place: at(2, SYNCED), limit: at(1, BLOCKED) }),
        waiting: read({ place: at(2, SYNCED), limit: at(2, MOVING) }),
        approval: read({ place: at(2, MOVING), limit: at(2, APPROVAL) }),
        failed: read({ place: at(2, MOVING), limit: at(2, BLOCKED) }),
        current: read({ place: at(2, SYNCED), limit: at(2, SYNCED) }),
    }).toEqual({
        // wait on the first declared condition yet to observe
        unobserved: ["waiting", "place"],
        partial: ["waiting", "limit"],
        // wait on a failure of the earlier change, as the condition has not decided the latest one
        stale: ["waiting", "limit"],
        waiting: ["waiting", "limit"],
        // rank approval over a wait, and a failure over both
        approval: ["approval", "limit"],
        failed: ["failed", "limit"],
        current: ["current", null],
    });
});

test("count other conditions at the latest generation only", () => {
    // fail on a claim at the latest generation, and leave one from an earlier generation out
    const synced = { place: at(2, SYNCED), limit: at(2, SYNCED) };
    expect({
        taken: read({ ...synced, claim: at(2, { ...BLOCKED, reason: "NameTaken" }) }),
        earlier: read({ ...synced, claim: at(1, { ...BLOCKED, reason: "NameTaken" }) }),
    }).toEqual({ taken: ["failed", "claim"], earlier: ["current", null] });
});
