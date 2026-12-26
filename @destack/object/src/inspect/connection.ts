import { REFUSAL_PROTOCOL } from "@destack/environment";
import { schema } from "@destack/schema";
import { CONNECTION_SCOPE_PARAMETER } from "../client/index.ts";
import { ProcedureDescription } from "../declare/description.ts";
import { CONNECTION_PING, CONNECTION_PONG, STORE_FORMAT } from "../replica/connection.ts";
import { objectStoreProcedures } from "../replica/replica.ts";
import { describeProcedures } from "./procedure.ts";

/** The connection between a store and its clients. */
export const ObjectConnectionDescription = schema.object({
    /** The tag of the connection's format. */
    format: schema.string(),
    /** The subprotocol of a refusal. */
    refusal: schema.string(),
    /** The frames of a liveness probe and its answer. */
    liveness: schema.array(schema.string()),
    /** The query parameter of the scope a socket is confined to. */
    scope: schema.string(),
    /** The procedures the store answers. */
    procedures: schema.array(ProcedureDescription),
});
/** The connection between a store and its clients. */
export type ObjectConnectionDescription = schema.Infer<typeof ObjectConnectionDescription>;

/** Describe the connection that this engine serves and opens. */
export function describeObjectConnection(): ObjectConnectionDescription {
    return {
        format: STORE_FORMAT.tag,
        refusal: REFUSAL_PROTOCOL,
        liveness: [CONNECTION_PING, CONNECTION_PONG],
        scope: CONNECTION_SCOPE_PARAMETER,
        procedures: describeProcedures(objectStoreProcedures),
    };
}
