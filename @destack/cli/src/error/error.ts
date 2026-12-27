import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { argument, t } from "@destack/locale";
import { schema } from "@destack/schema";

/** What a person runs next after a failure. */
export const Remedy = schema.object({
    /** The command. */
    next: schema.string(),
});

/** The cli package's failures, each reason with the call error code it answers. */
export const CliError = defineErrorFamily({
    reasons: {
        // not found

        COMMAND_NOT_FOUND: {
            data: Remedy.extend({
                /** The command as typed. */
                command: schema.string(),
            }),
            description: t`Could not find the command “${argument("command")}”`,
        },

        APP_NOT_FOUND: { data: Remedy, description: t`This folder has no app` },

        METHOD_NOT_FOUND: {},

        NOUN_NOT_FOUND: {},

        INVITATION_NOT_FOUND: {},

        PACKAGE_NOT_FOUND: {},

        REPOSITORY_NOT_FOUND: {},

        BRANCH_NOT_FOUND: {},

        SETTING_NOT_FOUND: {},

        // invalid

        ARGUMENT_INVALID: { data: Remedy },

        BATCH_INVALID: {},

        CHECK_INVALID: {},

        METHOD_INVALID: {},

        PACKAGE_INVALID: {},

        SETTING_INVALID: {},

        TEST_INVALID: {},

        USAGE_INVALID: {},

        // required

        SPACE_REQUIRED: { data: Remedy, description: t`No space is open` },

        // unauthenticated

        SIGN_IN_UNAUTHENTICATED: { data: Remedy, description: t`You are signed out` },

        // blocked

        APPROVAL_BLOCKED: {},

        CHANGE_BLOCKED: {},

        COMMAND_BLOCKED: {},

        DISTRIBUTION_BLOCKED: { description: t`Destack is not installed on this computer` },

        INSTALLATION_BLOCKED: {},

        PLAN_BLOCKED: {},

        // unavailable

        MACHINE_UNAVAILABLE: {
            description: t`Destack stopped before the command ended. Check what changed.`,
        },

        FOLLOW_UNAVAILABLE: {},

        // unreachable

        RELEASE_UNREACHABLE: {},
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
