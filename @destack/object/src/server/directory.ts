import type { ClaimType } from "../claim/method.ts";
import type { RemoteStore } from "../claim/reservation.ts";

/** The universe's directory a store writes to: its claim type, and its store. */
export interface UniverseDirectory {
    /** The claim type, whose methods reserve, confirm, release and replace names. */
    readonly claim: ClaimType;
    /** The store serving the directory, absent when the writing store serves it itself. */
    readonly home?: RemoteStore;
}
