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

    return [Status.progress(status, CONDITIONS), Status.cause(status, CONDITIONS)];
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
        unobserved: ["waiting", { name: "place", progress: "waiting", condition: null }],
        partial: ["waiting", { name: "limit", progress: "waiting", condition: null }],
        // wait without the earlier change's failure, as the latest change has yet to decide it
        stale: ["waiting", { name: "limit", progress: "waiting", condition: null }],
        waiting: ["waiting", { name: "limit", progress: "waiting", condition: at(2, MOVING) }],
        // rank approval over a wait, and a failure over both
        approval: ["approval", { name: "limit", progress: "approval", condition: at(2, APPROVAL) }],
        failed: ["failed", { name: "limit", progress: "failed", condition: at(2, BLOCKED) }],
        current: ["current", null],
    });
});

test("count other conditions at the latest generation only", () => {
    // fail on a claim at the latest generation, and leave one from an earlier generation out
    const synced = { place: at(2, SYNCED), limit: at(2, SYNCED) };
    expect({
        taken: read({ ...synced, claim: at(2, { ...BLOCKED, reason: "NameTaken" }) }),
        earlier: read({ ...synced, claim: at(1, { ...BLOCKED, reason: "NameTaken" }) }),
    }).toEqual({
        taken: [
            "failed",
            {
                name: "claim",
                progress: "failed",
                condition: at(2, { ...BLOCKED, reason: "NameTaken" }),
            },
        ],
        earlier: ["current", null],
    });
});
