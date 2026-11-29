import type { ClaimType } from "../claim/method.ts";
import type { RemoteStore } from "../claim/reservation.ts";
import type { ObjectType } from "../object/object.ts";

/** The universe's directory a store writes to: its claim and listing types, and their store. */
export interface UniverseDirectory {
    /** The claim type, whose methods reserve, confirm, release and replace names. */
    readonly claim: ClaimType;
    /** The listing type, which lists public objects of listed types, absent where nothing lists. */
    readonly listing?: ObjectType;
    /** The store serving the directory, absent when the writing store serves it itself. */
    readonly home?: RemoteStore;
}
