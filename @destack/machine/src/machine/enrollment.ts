import { UniverseOrigin } from "@destack/account/address";
import { schema } from "@destack/schema";

/** An enrollment the universe verified. */
export const MachineEnrollment = schema.object({
    /** Whether its account enrolled the machine or a provider runs it for the platform. */
    kind: schema.enum(["self", "managed"]),
    /** The account the machine belongs to. */
    accountId: schema.identifier("account"),
    /** The universe the machine enrolled at, whose issuer signs its credentials. */
    universe: UniverseOrigin.schema,
    /** Whether the enrollment is valid, or was revoked. */
    status: schema.enum(["enrolled", "revoked"]),
});
/** An enrollment the universe verified. */
export type MachineEnrollment = schema.Infer<typeof MachineEnrollment>;
