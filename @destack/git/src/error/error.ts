import { defineErrorFamily, type ReasonOf } from "@destack/error";

/** The git package's failures, each reason with the call error code it answers. */
export const GitError = defineErrorFamily({
    reasons: {
        // not found
        REMOTE_NOT_FOUND: {},

        // invalid
        NAME_INVALID: {},
        SNAPSHOT_INVALID: {},

        // unsupported
        REMOTE_UNSUPPORTED: {},

        // unavailable
        REMOTE_UNAVAILABLE: {},

        // unreachable
        REMOTE_UNREACHABLE: {},
        STORAGE_UNREACHABLE: {},

        // broken
        COMMAND_BROKEN: {},
        REMOTE_BROKEN: {},
    },
});

/** A stable cause of git failures. */
export type GitReason = ReasonOf<typeof GitError>;
