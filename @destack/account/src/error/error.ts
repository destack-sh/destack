import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { t } from "@destack/locale";
import { RetryAfter } from "@destack/object";

/** The account package's failures, each reason with the call error code it answers. */
export const AccountError = defineErrorFamily({
    reasons: {
        // not found
        ACCOUNT_NOT_FOUND: {},
        ADDRESS_NOT_FOUND: {},
        CLIENT_KEY_NOT_FOUND: {},
        CONSENT_NOT_FOUND: {},
        DEVICE_CODE_NOT_FOUND: {},
        ENDPOINT_NOT_FOUND: {},
        FACTOR_NOT_FOUND: {},
        IDENTITY_NOT_FOUND: {},
        LOCAL_KEYS_NOT_FOUND: {},
        MACHINE_KEY_NOT_FOUND: {},
        MACHINE_NOT_FOUND: {},
        PARENT_NOT_FOUND: {},
        PERSONAL_ACCOUNT_NOT_FOUND: {},
        PERSON_NOT_FOUND: {},
        PLACEMENT_NOT_FOUND: {},
        REGION_NOT_FOUND: {},
        REGION_SPACE_NOT_FOUND: {},
        USER_NOT_FOUND: {},

        // exists
        DOMAIN_EXISTS: {},
        FACTOR_EXISTS: {},
        HANDLE_EXISTS: { description: t`That handle is taken. Choose another one.` },

        // conflict
        ATTEMPT_CONFLICT: { description: t`Another code was checked at the same time. Try again.` },
        EPOCH_CONFLICT: {},
        PLACEMENT_CONFLICT: {},

        // invalid
        ACTION_INVALID: {},
        ACTOR_OUTSIDE_SPACE_INVALID: {},
        BODY_INVALID: {},
        FEATURE_INVALID: {},
        HOST_REPORT_INVALID: {},
        IDENTITY_INVALID: {},
        MACHINE_INVALID: {},
        PARENT_INVALID: {},
        PAYER_INVALID: {},
        PERMISSION_INVALID: {},
        PROOF_INVALID: {},
        REGION_INVALID: {},
        SCOPE_UNUSABLE_INVALID: {},
        SELF_SUSPENSION_INVALID: {},
        SIGN_UP_INVALID: { description: t`Check your name, handle and region, then try again.` },
        SUBJECT_INVALID: {},
        TIME_ZONE_INVALID: {},
        TOKEN_EXPIRY_INVALID: {},

        // required
        CREATOR_REQUIRED: {},
        HOST_REQUIRED: {},
        PACKAGE_REQUIRED: {},
        PERMISSION_SCOPE_REQUIRED: {},
        PUSH_BROWSER_REQUIRED: {},
        QUERY_PARAMETER_REQUIRED: {},
        SIGN_UP_REQUIRED: {
            description: t`Nobody signed up with this email yet. Create your Destack first.`,
        },
        SIGNER_REQUIRED: {},
        SPACE_REQUIRED: {},

        // unauthenticated
        CHALLENGE_UNAUTHENTICATED: { description: t`This sign-in took too long. Start it again.` },
        CLIENT_KEY_UNAUTHENTICATED: {},
        CODE_UNAUTHENTICATED: { description: t`That code is not right. Try again.` },
        EXPIRED_CODE_UNAUTHENTICATED: { description: t`That code expired. Send a new one.` },
        KEY_UNAUTHENTICATED: {},
        OPERATION_UNAUTHENTICATED: {},
        PERSONAL_TOKEN_UNAUTHENTICATED: {},
        SESSION_UNAUTHENTICATED: {},
        SIGN_IN_UNAUTHENTICATED: { description: t`Sign in to continue.` },
        TOKEN_UNAUTHENTICATED: {},

        // denied
        ACTIVE_ACCOUNT_DENIED: {},
        ACTOR_DENIED: {},
        CLIENT_DENIED: {},
        DELEGATE_OUTSIDE_GRANTS_DENIED: {},
        EMAIL_DENIED: {},
        IDENTITY_START_DENIED: {},
        IMPERSONATION_DENIED: {},
        INSTALLATION_DENIED: {},
        INSTALLATION_NAME_DENIED: {},
        KEY_PROOF_DENIED: {},
        LIVE_GRANT_DENIED: {},
        MACHINE_ASSERTION_DENIED: {},
        MACHINE_MANAGED_DENIED: {},
        ORIGIN_DENIED: {},
        PARTITION_DENIED: {},
        REAUTHENTICATION_DENIED: {},
        SESSION_DENIED: {},
        UNIVERSE_PERMISSIONS_DENIED: {},
        USER_DENIED: {},

        // blocked
        CHALLENGE_BLOCKED: {},
        CREDENTIAL_BLOCKED: {},
        DEVICE_AUTHORIZATION_BLOCKED: {},
        DOMAIN_BLOCKED: {},
        HANDLE_BLOCKED: {},
        HOSTNAMES_BLOCKED: {},
        OPERATION_BLOCKED: {},
        ORIGIN_BLOCKED: {},
        SPACE_MOVE_BLOCKED: {},

        // exhausted
        CODE_ATTEMPTS_EXHAUSTED: { description: t`That code was tried too often. Send a new one.` },
        CUSTOM_DOMAIN_EXHAUSTED: {},
        ENTITLEMENT_EXHAUSTED: {},
        FACTOR_EXHAUSTED: { description: t`Too many wrong codes. Wait a moment, then try again.` },
        TENANCY_EXHAUSTED: {},

        // unavailable
        DNS_LOOKUP_UNAVAILABLE: {},
        DNS_RESOLVER_UNAVAILABLE: {},
        ENTITLEMENTS_UNAVAILABLE: {},
        MAIL_UNAVAILABLE: { description: t`The mail could not be sent. Try again in a moment.` },
        SPACE_UNAVAILABLE: {},
        TOKEN_ENDPOINT_UNAVAILABLE: { data: RetryAfter.partial() },

        // unreachable
        ANSWER_UNREACHABLE: {},
        DEVICE_CODE_UNREACHABLE: {},
        HOST_UNREACHABLE: {},
        ID_TOKEN_UNREACHABLE: {},
        METADATA_UNREACHABLE: {},
        REFRESH_TOKEN_UNREACHABLE: {},
        REVOCATION_UNREACHABLE: {},
        TOKEN_ENDPOINT_UNREACHABLE: {},

        // broken
        AUTHENTICATION_BROKEN: {},
        AUTHENTICATION_COLUMN_BROKEN: {},
        AUTHENTICATION_MODEL_BROKEN: {},
        AUTHENTICATION_OPERATOR_BROKEN: {},
        AUTHENTICATION_TABLE_BROKEN: {},
        COUNT_BROKEN: {},
        FIELDS_BROKEN: {},
        LOGIN_BROKEN: {},
        OPERATOR_LIST_BROKEN: {},
        SESSION_READ_BROKEN: {},
        SIGNING_KEY_BROKEN: {},
    },
});

/** A stable cause of account failures. */
export type AccountReason = ReasonOf<typeof AccountError>;
