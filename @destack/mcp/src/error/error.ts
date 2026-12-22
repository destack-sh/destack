import { defineErrorFamily, type ReasonOf } from "@destack/error";

/** The MCP package's failures, each reason with the call error code it answers. */
export const McpError = defineErrorFamily({
    reasons: {
        // not found
        OBJECT_NOT_FOUND: {},
        METHOD_NOT_FOUND: {},
        FIELD_NOT_FOUND: {},

        // invalid
        OBJECT_INVALID: {},
        RESOURCE_URI_INVALID: {},
        SPACE_INVALID: {},
        METHOD_INVALID: {},
        FIELD_INVALID: {},
    },
});
/** A stable cause of MCP failures. */
export type McpReason = ReasonOf<typeof McpError>;
