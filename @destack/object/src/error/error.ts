import { argument, t } from "@destack/locale";
import { defineErrorFamily, type FamilyError, type ReasonOf } from "@destack/error";
import { ValidationError, type SchemaIssue } from "@orpc/contract";
import {
    ApprovalDenial,
    GrantDenial,
    Issues,
    ParentBlock,
    PartitionRoute,
    ScopeMove,
    TransitionBlock,
} from "./detail.ts";
import { schema } from "@destack/schema";
import { Denial } from "@destack/access";

/** The object package's failures, each reason with the call error code it answers. */
export const ObjectError = defineErrorFamily({
    reasons: {
        // not found
        ADDRESS_NOT_FOUND: {},
        BINDING_NOT_FOUND: {},
        BRANCH_NOT_FOUND: {},
        BUILD_NOT_FOUND: {},
        CONNECTION_NOT_FOUND: {},
        EPHEMERAL_STORAGE_NOT_FOUND: {},
        HOME_OR_REPLICA_NOT_FOUND: {},
        HANDLER_NOT_FOUND: {},
        HANDLER_SESSION_NOT_FOUND: {},
        HOST_NOT_FOUND: {},
        INSTALLATION_NOT_FOUND: {},
        INSTANCE_NOT_FOUND: {},
        OBJECT_NOT_FOUND: { description: t`Deleted, or no longer shared with you.` },
        PACKAGE_NOT_FOUND: {},
        PATH_NOT_FOUND: {},
        PUBLICATION_NOT_FOUND: {},
        REFERENCE_NOT_FOUND: {},
        REQUEST_NOT_FOUND: { description: t`You can only undo your own recent changes.` },
        ROUTE_NOT_FOUND: {},
        SCOPE_NOT_FOUND: {},
        SCOPE_OUTSIDE_REQUEST_NOT_FOUND: {},
        SOCKET_HANDLER_NOT_FOUND: {},
        TYPE_NOT_FOUND: {},
        VERSION_NOT_FOUND: {},
        VIEW_NOT_FOUND: {},

        // exists
        ID_EXISTS: { description: t`Another one already exists here.` },
        NAME_EXISTS: { description: t`The name is taken. Choose another.` },
        OBJECT_EXISTS: { description: t`Another one already exists here.` },

        // conflict
        APPROVALS_CONFLICT: {},
        BUILD_CONFLICT: { description: t`Reload the page to get the new version.` },
        GENERATION_CONFLICT: {},
        REQUEST_CONFLICT: { description: t`You cannot undo this change.` },
        REVISION_CONFLICT: {
            description: t`Someone else changed this at the same time. Try again.`,
        },

        // invalid
        ADDRESS_INVALID: {},
        AGGREGATE_AT_POSITION_INVALID: {},
        ARCHIVE_INVALID: {},
        BODY_INVALID: {},
        BODY_SIZE_INVALID: { description: t`The change is too large. Make it smaller.` },
        BROADCAST_INVALID: {},
        CALL_INVALID: {},
        CALL_OUTSIDE_BRANCH_INVALID: {},
        CALL_UNBRANCHABLE_INVALID: {},
        CLAIM_INVALID: {},
        CONVERSION_INVALID: {},
        CURSOR_INVALID: {},
        DECLARATION_INVALID: {},
        DELEGATE_INVALID: {},
        ELEMENT_INVALID: {},
        ENTRY_INVALID: {},
        EVENTS_INVALID: {},
        EVENT_INVALID: {},
        EXTERNAL_STORES_SPLIT_INVALID: {},
        FILE_INVALID: { description: t`The file is damaged, too large or of another kind.` },
        CHOICE_INVALID: {
            data: schema.object({
                /** The label of what takes the choice. */
                label: schema.string(),
                /** The choices in words. */
                choices: schema.string(),
            }),
            description: t`${argument("label")} takes ${argument("choices")}.`,
        },
        FLAG_INVALID: {},
        FRAME_INVALID: {},
        HOMES_INVALID: {},
        HOME_INVALID: {},
        INCLUDE_INVALID: {},
        INPUT_INVALID: { data: Issues },
        KEY_INVALID: {},
        LAYOUT_INVALID: {},
        METHOD_INVALID: {},
        MOVE_INVALID: {},
        OBJECT_INVALID: {},
        OBSERVATION_INVALID: {},
        ORDER_INVALID: {},
        PAGE_LIMIT_INVALID: {},
        PARENT_TYPE_INVALID: {},
        PART_INVALID: {},
        PERMISSION_INVALID: {},
        PLACE_INVALID: {},
        PRESENCE_INVALID: {},
        PUBLICATION_INVALID: {},
        QUORUM_INVALID: {},
        READABLE_INVALID: {},
        READ_INVALID: {},
        REFERENCE_INVALID: {},
        RELATION_ACROSS_ORIGIN_INVALID: {},
        RELATION_BY_KEY_INVALID: {},
        RELEASE_INVALID: {},
        RUN_INVALID: {},
        SCOPES_INVALID: {},
        SCOPE_INVALID: {},
        SCOPE_OUTSIDE_CHAIN_INVALID: {},
        SELECTION_INVALID: {},
        SELF_APPROVAL_INVALID: {},
        SNOOZE_INVALID: {},
        STORAGE_INVALID: {},
        SUSPENSION_INVALID: {},
        TEXT_EDIT_INVALID: {},
        TEXT_FIELD_INVALID: {},
        TEMPLATE_INVALID: {},
        TEMPLATES_INVALID: {},
        TRASH_INVALID: {},
        VERIFICATION_INVALID: {},
        VERSION_INVALID: {},
        VIEW_INVALID: {},
        WATCH_INVALID: {},

        // required
        APPROVERS_REQUIRED: {},
        ARCHIVE_REQUIRED: {},
        BRANCHES_REQUIRED: {},
        COMBINATION_REQUIRED: {},
        EVENT_TYPE_REQUIRED: {},
        FIELD_REQUIRED: {},
        FLAG_REQUIRED: {},
        FIRST_COMMENT_REQUIRED: {},
        HOME_HANDLER_REQUIRED: {},
        INSTALLATION_REQUIRED: {},
        LISTING_REQUIRED: {},
        PARENT_REQUIRED: {},
        PUSH_REQUIRED: {},
        READING_REQUIRED: {},
        REPLICA_RECEIVER_REQUIRED: {},
        START_REQUIRED: {},
        STATE_REQUIRED: {},
        TEMPLATES_REQUIRED: {},
        TEXT_REQUIRED: {},
        TRASH_REQUIRED: {},
        VERSION_REQUIRED: {},
        WRITER_REQUIRED: {},

        // unauthenticated
        CALLER_UNAUTHENTICATED: {},
        CREDENTIAL_UNAUTHENTICATED: {},
        HOST_SECRET_UNAUTHENTICATED: {},
        LINK_SECRET_UNAUTHENTICATED: {},
        SIGNATURE_UNAUTHENTICATED: {},
        TIMESTAMP_OUTSIDE_TOLERANCE_UNAUTHENTICATED: {},

        // denied
        MOUNT_REFUSES_CALLER_DENIED: {},
        APPROVAL_DENIED: {
            data: ApprovalDenial,
            description: t`Someone has to approve this first.`,
        },
        CALLER_KIND_DENIED: {},
        WRITE_DENIED: { description: t`You do not have access.` },
        CHAIN_REPLICAS_DENIED: {},
        CHECK_DENIED: {},
        CREATOR_KIND_DENIED: {},
        DECIDER_DENIED: {},
        EXPLAIN_DENIED: {},
        FIELD_DENIED: { description: t`You do not have access.` },
        FOLLOWER_DENIED: {},
        FOLLOWER_OUTSIDE_TARGET_DENIED: {},
        GRANT_DENIED: { data: GrantDenial, description: t`You do not have access.` },
        GRANT_REFUSES_METHOD_DENIED: {},
        HANDLER_CALLER_DENIED: {},
        INSERT_DENIED: { description: t`You do not have access.` },
        LOOKUP_DENIED: {},
        MACHINE_PROCEDURE_DENIED: {},
        PERMISSION_DENIED: { data: Denial, description: t`You do not have access.` },
        PUBLISHER_OUTSIDE_SCOPE_DENIED: {},
        REVEAL_DENIED: {},
        ROW_OUTSIDE_SCOPE_DENIED: {},
        STORE_ONLY_DENIED: {},
        TABLE_DENIED: {},

        // blocked
        BRANCH_BLOCKED: {},
        CALL_BLOCKED: { description: t`This does not work here.` },
        CONNECTION_BLOCKED: {
            description: t`This needs a connection. Try again once you are online.`,
        },
        DELETION_BLOCKED: { description: t`Not found in the trash.` },
        ENCLOSING_SCOPE_BLOCKED: {},
        MERGE_BLOCKED: {},
        OBJECT_BLOCKED: { description: t`This is not possible right now.` },
        PARENT_BLOCKED: {
            data: ParentBlock,
            description: t`This stays in the trash. ${argument("reason")}`,
        },
        PURGE_BLOCKED: { description: t`Already deleted forever.` },
        QUEUE_BLOCKED: {
            description: t`This cannot be sent later. Try again while you are online.`,
        },
        RECOVERY_BLOCKED: { description: t`The time to restore has passed.` },
        REPLICA_BLOCKED: {},
        REQUEST_BLOCKED: {},
        SECRET_BLOCKED: {},
        THREAD_BLOCKED: {},
        TRASH_BLOCKED: { description: t`This is in the trash. Restore it first.` },
        TRANSITION_BLOCKED: {
            data: TransitionBlock,
            description: t`${argument("title")} cannot move from ${argument("from")} to ${argument("to")}.`,
        },
        VERSION_BLOCKED: {},

        // exhausted
        RATE_EXHAUSTED: {
            description: t`Too many changes at once. Wait a moment, then try again.`,
        },
        SHARE_EXHAUSTED: {
            description: t`You shared with many new email addresses today. Try again tomorrow.`,
        },
        STORAGE_EXHAUSTED: { description: t`The space has no storage left.` },

        // moved
        PARTITION_MOVED: { data: PartitionRoute },
        SCOPE_MOVED: { data: ScopeMove },

        // unsupported
        STORE_FORMAT_UNSUPPORTED: {},

        // unavailable
        BUILD_FILE_UNAVAILABLE: {},
        CLAIM_UNAVAILABLE: {},
        CONNECTION_UNAVAILABLE: {},
        DATABASE_UNAVAILABLE: {
            description: t`Something stopped in your browser.`,
        },
        HOST_UNAVAILABLE: {},
        INSTANCE_UNAVAILABLE: {},
        REPLICA_UNAVAILABLE: {},
        SERVER_UNAVAILABLE: {},
        SETTLEMENT_UNAVAILABLE: {},
        WAKE_UP_UNAVAILABLE: {},
        WORKLOAD_UNAVAILABLE: {},

        // unreachable
        HOST_UNREACHABLE: {},
        INSTANCE_UNREACHABLE: {},
        OUTCOME_UNREACHABLE: {
            description: t`No answer came. Check whether it worked before you try again.`,
        },

        // broken
        DECLARATION_BROKEN: {},
        HOST_BROKEN: {},
        INSTANCE_BROKEN: {},
        OUTCOME_BROKEN: {},
        WORKLOAD_BROKEN: {},
        OUTPUT_BROKEN: { data: Issues },
    },
});

/** A stable cause of object failures. */
export type ObjectReason = ReasonOf<typeof ObjectError>;

/** Refuse input its schema rejects, with its issues, as a procedure refuses invalid input. */
export function refuseInput(
    input: unknown,
    issues: readonly SchemaIssue[],
): FamilyError<"INPUT_INVALID"> {
    const message = `invalid input: ${schema.describeIssues(issues)}`;

    return ObjectError.of("INPUT_INVALID", message, {
        data: Issues.of(issues),
        cause: new ValidationError({ message, issues, data: input }),
    });
}
