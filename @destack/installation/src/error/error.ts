import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { t } from "@destack/locale";
import { ScopeMove } from "@destack/object";

/** The installation package's failures, each reason with the call error code it answers. */
export const InstallationError = defineErrorFamily({
    reasons: {
        // not found
        ACTIVE_TRANSFER_NOT_FOUND: {},
        BLOB_NOT_FOUND: {},
        BUILD_NOT_FOUND: {},
        DEPENDENCY_NOT_FOUND: {},
        GRAPH_NOT_FOUND: {},
        HANDOFF_NOT_FOUND: {},
        HOSTNAME_NOT_FOUND: {},
        INSTALLATION_NOT_FOUND: {},
        PLACEMENT_NOT_FOUND: {},
        REPOSITORY_NOT_FOUND: {},
        RESOURCE_NOT_FOUND: {},
        REVISION_NOT_FOUND: {},
        RUNTIME_BUILD_NOT_FOUND: {},
        SNAPSHOT_NOT_FOUND: {},
        STACK_NOT_FOUND: {},
        TRANSFER_NOT_FOUND: {},
        TRANSFER_TO_CALLER_NOT_FOUND: {},
        VIEW_NOT_FOUND: {},

        // exists
        INSTALLATION_EXISTS: {},

        // conflict
        BUILD_CONFLICT: {},
        INSTALLATION_CONFLICT: {},
        PLACEMENT_CONFLICT: {},

        // invalid
        BACKUP_INVALID: {},
        DEFINITION_INVALID: {},
        EXPIRY_IN_PAST_INVALID: {},
        INSTALLATIONS_INVALID: {},
        MANIFEST_INVALID: {},
        METADATA_INVALID: {},
        PACKAGE_INVALID: {},
        ROUTE_INVALID: {},
        SUBMISSION_KIND_INVALID: {},
        VERSION_INVALID: {},

        // required
        HOME_REQUIRED: {},

        // denied
        DATABASE_DENIED: {},
        KEY_DENIED: {},
        NETWORK_DENIED: {},
        PARTITION_TOKEN_DENIED: {},
        PERMISSION_DENIED: {},
        PUSH_DENIED: {},
        SPACE_ONLY_DENIED: {},

        // blocked
        MOUNT_BLOCKED: {},
        BACKUP_BLOCKED: {},
        BINDING_BLOCKED: {},
        BUILD_BLOCKED: {},
        CAPABILITY_BLOCKED: {},
        DATABASE_BLOCKED: {},
        DEPENDENCY_BLOCKED: {},
        DEPENDENT_BLOCKED: {},
        EDIT_BLOCKED: {},
        FENCE_BLOCKED: {},
        HANDLER_BLOCKED: {},
        HOME_BLOCKED: { description: t`Every space has a Home.` },
        HOSTNAME_BLOCKED: {},
        INSTALLATION_BLOCKED: { description: t`The app cannot run. Open Apps to check it.` },
        MIGRATION_BLOCKED: {
            description: t`The app’s new version does not fit the data in this space.`,
        },
        OUTPUT_ENTRY_BLOCKED: {},
        PLAN_BLOCKED: { description: t`The app could not be updated.` },
        PROVIDER_BLOCKED: {},
        REDIRECT_BLOCKED: {},
        RELEASE_BLOCKED: {},
        RUNNER_BLOCKED: {},
        REPLICA_BLOCKED: {},
        REPOSITORIES_BLOCKED: {},
        RESOURCE_BLOCKED: {},
        RESOURCE_PROVIDER_BLOCKED: {},
        RESTORE_BLOCKED: {},
        ROLLBACK_BLOCKED: {},
        SERVING_BLOCKED: {},
        SETTINGS_BLOCKED: { description: t`Fill in the app’s settings to open it.` },
        TARGET_BLOCKED: {},
        TRANSFER_BLOCKED: {},

        // exhausted
        REDIRECT_EXHAUSTED: {},

        // unsupported
        BACKUP_UNSUPPORTED: {
            description: t`This backup is from another version of Destack and cannot be restored.`,
        },
        BINDABLE_UNSUPPORTED: {},
        PROCESS_UNSUPPORTED: {},
        RELEASE_UNSUPPORTED: {},
        RESOURCE_UNSUPPORTED: {},
        RESTORE_UNSUPPORTED: {},
        SNAPSHOT_UNSUPPORTED: {},

        // moved
        SCOPE_MOVED: { data: ScopeMove },

        // unavailable
        BUILD_UNAVAILABLE: {},
        CAPTURE_UNAVAILABLE: {},
        FOLLOW_UNAVAILABLE: {},
        INSTALLATION_UNAVAILABLE: { description: t`The app is starting.` },
        INSTANCE_UNAVAILABLE: {},
        REGISTRY_UNAVAILABLE: {},
        RELEASE_UNAVAILABLE: { description: t`The app has no release yet.` },
        RESOURCE_UNAVAILABLE: {},
        SERVING_UNAVAILABLE: {
            description: t`The app did not start. Destack tries again in a moment.`,
        },
    },
});

/** A stable cause of installation failures. */
export type InstallationReason = ReasonOf<typeof InstallationError>;
