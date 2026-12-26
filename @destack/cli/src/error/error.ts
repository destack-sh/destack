import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { schema } from "@destack/schema";

/** The cli package's failures, each reason with the call error code it answers. */
export const CliError = defineErrorFamily({
    reasons: {
        // not found

        INSTALLATION_NOT_FOUND: {},

        METHOD_NOT_FOUND: {},

        NOUN_NOT_FOUND: {},

        INVITATION_NOT_FOUND: {},

        PACKAGE_NOT_FOUND: {},

        RELEASE_NOT_FOUND: {},

        REPOSITORY_NOT_FOUND: {},

        BRANCH_NOT_FOUND: {},

        SETTING_NOT_FOUND: {},

        // exists

        INSTALLATION_NAME_EXISTS: {},

        // invalid

        BATCH_INVALID: {},

        CHECK_INVALID: {},

        METHOD_INVALID: {},

        PACKAGE_INVALID: {},

        SETTING_INVALID: {},

        TEST_INVALID: {},

        USAGE_INVALID: {},

        // required

        SPACE_REQUIRED: {},

        // unauthenticated

        SIGN_IN_UNAUTHENTICATED: {},

        // blocked

        APPROVAL_BLOCKED: {
            data: schema.object({
                /** The approval that waits, absent for a plan of another object. */
                approval: schema.identifier("approval").exactOptional(),
            }),
        },

        COMMAND_BLOCKED: {},

        DISTRIBUTION_BLOCKED: {},

        INSTALLATION_BLOCKED: {},

        PLAN_BLOCKED: {},

        // unavailable

        FOLLOW_UNAVAILABLE: {},

        // unreachable

        RESTART_UNREACHABLE: {},

        // broken

        GIT_SETUP_BROKEN: {},

        MACHINE_START_BROKEN: {},

        SETTING_BROKEN: {},

        // cancelled

        COMMAND_CANCELLED: {},
    },
});

/** A stable cause of cli failures. */
export type CliReason = ReasonOf<typeof CliError>;
