import type { Identifier } from "@destack/schema";
import type { Snapshot, Transaction } from "@destack/db/database";
import type { Authorization } from "../server/authorization.ts";
import type { ObjectStore } from "../server/store.ts";
import type { StoredStep } from "./step.ts";

/** Where a call executes: a store's transaction at the home, or predicting the home. */
export type Execution = {
    /** The store executing the call. */
    readonly kind: "store";
    /** The store, which runs further calls and writes the event log. */
    readonly store: ObjectStore;
    /** The transaction of the call's writes, committed or recorded as a prediction. */
    readonly transaction: Transaction;
    /** The snapshot a call reads at a requested position or branch, absent for its transaction. */
    readonly view?: Snapshot;
    /** The signal aborting a streaming call when the caller disconnects or the store drains. */
    readonly signal?: AbortSignal;
    /** The identifier the call's record takes. */
    readonly callId: Identifier<"call">;
    /** The call that ran this one inside its transaction, absent for a sent call. */
    readonly parentId?: Identifier<"call">;
} & (
    | {
          /** The home executes the call. */
          readonly isPredicted: false;
          /** The authorization of the call's caller. */
          readonly authorization: Authorization;
      }
    | {
          /** The store predicts its home's execution, whose authorization decides the call. */
          readonly isPredicted: true;
          /** The steps of the requests the prediction undoes, by request. */
          readonly requests?: ReadonlyMap<string, readonly StoredStep[]>;
      }
);
