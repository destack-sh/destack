import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { t } from "@destack/locale";
import { AssuranceDenial } from "../context/elevation.ts";
import { Denial } from "../declare/permission.ts";

/** The access package's failures, each reason with the call error code it answers. */
export const AccessError = defineErrorFamily({
    reasons: {
        // not found
        GRANT_NOT_FOUND: {},
        INVITATION_NOT_FOUND: {},
        OBJECT_NOT_FOUND: {},
        RELATIONSHIP_NOT_FOUND: {},
        ROLE_NOT_FOUND: {},
        ROWS_NOT_FOUND: {},
        SCOPE_NOT_FOUND: {},
        TYPE_NOT_FOUND: {},

        // exists
        RELATIONSHIP_EXISTS: { description: t`This access was already given.` },
        ROLE_NAME_EXISTS: {},

        // conflict
        REVISION_CONFLICT: {},
        UNMANAGED_CONFLICT: {},

        // invalid
        ATTRIBUTE_INVALID: {},
        CALLER_INVALID: {},
        EXCHANGE_INVALID: {},
        GRANT_EXPIRY_INVALID: {},
        INVITATION_EXPIRY_INVALID: {},
        PAGE_INVALID: {},
        PERMISSION_INVALID: {},
        PERMISSION_TYPE_INVALID: {},
        RELATIONSHIP_EXPIRY_INVALID: {},
        RELATIONSHIP_INVALID: {},
        REQUEST_TIME_INVALID: {},
        SUBJECT_INVALID: {},
        TOKEN_SIZE_INVALID: {},
        WILDCARD_ROLE_INVALID: {},

        // required
        SCOPE_REQUIRED: {},

        // unauthenticated
        ASSERTION_KEY_UNAUTHENTICATED: {},
        ASSERTION_OUTSIDE_AUTHORITY_UNAUTHENTICATED: {},
        ASSERTION_UNAUTHENTICATED: {},
        ASSURANCE_UNAUTHENTICATED: {
            data: AssuranceDenial,
            description: t`Sign in again to do this.`,
        },
        AUDIENCE_UNAUTHENTICATED: {},
        BEARER_UNAUTHENTICATED: {},
        CALLER_UNAUTHENTICATED: {},
        CLIENT_UNAUTHENTICATED: {},
        CREDENTIAL_UNAUTHENTICATED: {},
        DELEGATION_UNAUTHENTICATED: {},
        GRANT_DELEGATE_UNAUTHENTICATED: {},
        GRANT_UNAUTHENTICATED: {},
        TOKEN_OUTSIDE_AUTHORITY_UNAUTHENTICATED: {},
        TOKEN_UNAUTHENTICATED: {},
        VERIFICATION_UNAUTHENTICATED: {},
        WORKLOAD_IDENTITY_UNAUTHENTICATED: {},

        // denied
        ACCESS_DENIED: {},
        AUTHORITY_DENIED: { description: t`You can give only the access you have.` },
        DELEGATE_DENIED: {},
        DELEGATOR_DENIED: { description: t`Only the person who gave the access can do this.` },
        GRANT_DENIED: { description: t`You have not allowed the app to do this.` },
        IDENTITY_DENIED: { description: t`Sign in to accept it.` },
        INVITATION_ADDRESSEE_DENIED: { description: t`The invitation is for someone else.` },
        INVITATION_DENIED: { description: t`The invitation expired.` },
        INVITATION_SUBJECT_DENIED: {},
        LINK_SECRET_DENIED: { description: t`The link is wrong or out of date.` },
        OWNER_DENIED: { description: t`Only an owner can do this.` },
        PERMISSION_DENIED: { data: Denial, description: t`You do not have access to do this.` },
        ROLE_SUBJECT_DENIED: {},
        SCOPE_DENIED: { description: t`The space is suspended.` },
        SUBJECT_OUTSIDE_CHAIN_DENIED: {},
        UNGRANTABLE_DENIED: {},

        // blocked
        DECLARATION_BLOCKED: {},
        INVITATION_BLOCKED: {},
        KEYS_BLOCKED: {},
        RELATIONSHIP_BLOCKED: {
            description: t`Someone has to have this role. Give it to someone else first.`,
        },
        ROLE_BLOCKED: {},

        // unavailable
        KEYS_UNAVAILABLE: {},
        REPLICA_UNAVAILABLE: {},

        // broken
        ACCESS_BROKEN: {},
        DECLARATION_BROKEN: {},
        TARGET_OUTSIDE_SCOPE_BROKEN: {},
    },
});

/** A stable cause of access failures. */
export type AccessReason = ReasonOf<typeof AccessError>;
