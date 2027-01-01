import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { t } from "@destack/locale";

/** The account package's failures, each reason with the call error code it answers. */
export const AccountError = defineErrorFamily({
    reasons: {
        // not found
        ACCOUNT_NOT_FOUND: {},
        ADDRESS_NOT_FOUND: {},
        APPROVAL_NOT_FOUND: {
            description: t`This request no longer exists, or you do not have access.`,
        },
        CLIENT_KEY_NOT_FOUND: {},
        CONSENT_NOT_FOUND: {},
        DEVICE_CODE_NOT_FOUND: {},
        FACTOR_NOT_FOUND: {},
        HOST_NOT_FOUND: {},
        IDENTITY_NOT_FOUND: {},
        ISSUER_NOT_FOUND: {},
        LOCAL_KEYS_NOT_FOUND: {},
        MACHINE_KEY_NOT_FOUND: {},
        MACHINE_NOT_FOUND: {},
        PARENT_NOT_FOUND: {},
        PERSONAL_ACCOUNT_NOT_FOUND: {},
        PERSON_NOT_FOUND: {},
        PLACEMENT_NOT_FOUND: {},
        PROVIDER_NOT_FOUND: {},
        REGION_NOT_FOUND: {},
        REGION_SPACE_NOT_FOUND: {},
        SPACE_NOT_FOUND: {},
        USER_NOT_FOUND: {},

        // exists
        DOMAIN_EXISTS: {},
        FACTOR_EXISTS: {},
        HANDLE_EXISTS: { description: t`This handle is taken. Choose another.` },
        SPACE_EXISTS: {},

        // conflict
        ATTEMPT_CONFLICT: {
            description: t`Could not check the code. Try again.`,
        },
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
        STOP_TOKEN_INVALID: {
            description: t`This link no longer works. Use the link in a newer email.`,
        },
        SIGN_UP_INVALID: { description: t`Check your name, handle and region.` },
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
        CHALLENGE_UNAUTHENTICATED: { description: t`The sign-in timed out. Start again.` },
        CLIENT_KEY_UNAUTHENTICATED: {},
        CODE_UNAUTHENTICATED: { description: t`Wrong code. Try again.` },
        EXPIRED_CODE_UNAUTHENTICATED: { description: t`The code expired. Send a new one.` },
        KEY_UNAUTHENTICATED: {},
        OPERATION_UNAUTHENTICATED: {},
        PASSKEY_UNAUTHENTICATED: { description: t`Wrong passkey. Try another.` },
        PERSONAL_TOKEN_UNAUTHENTICATED: {},
        SESSION_UNAUTHENTICATED: {},
        SIGN_IN_UNAUTHENTICATED: { description: t`Sign in to continue.` },
        TOKEN_UNAUTHENTICATED: {},

        // denied
        ACTIVE_ACCOUNT_DENIED: {},
        ACTOR_DENIED: {},
        CLIENT_DENIED: {},
        DELEGATE_DENIED: {},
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
        PERSONAL_PERMISSION_DENIED: {},
        SESSION_DENIED: {},
        SIGN_IN_DENIED: { description: t`Denied in your browser.` },
        UNIVERSE_PERMISSIONS_DENIED: {},
        USER_DENIED: {},

        // blocked
        ADDRESS_BLOCKED: {},
        CHALLENGE_BLOCKED: {},
        CREDENTIAL_BLOCKED: {},
        DEVICE_AUTHORIZATION_BLOCKED: {},
        DOMAIN_BLOCKED: {},
        ENGINE_BLOCKED: {
            description: t`Update Destack on this space’s computer first.`,
        },
        HANDLE_BLOCKED: {},
        HOSTNAMES_BLOCKED: {},
        OPERATION_BLOCKED: {},
        ORIGIN_BLOCKED: {},
        SPACE_MOVE_BLOCKED: {},

        // exhausted
        CODE_ATTEMPTS_EXHAUSTED: { description: t`Too many tries. Send a new code.` },
        CODE_RATE_EXHAUSTED: {
            description: t`Too many tries with this email. Wait a minute, then try again.`,
        },
        CUSTOM_DOMAIN_EXHAUSTED: {},
        EMAIL_EXHAUSTED: {},
        ENTITLEMENT_EXHAUSTED: {},
        FACTOR_EXHAUSTED: { description: t`Too many wrong codes. Try again in a moment.` },
        RATE_EXHAUSTED: {
            description: t`Too many requests from your network. Wait a minute, then try again.`,
        },
        TENANCY_EXHAUSTED: {},

        // unavailable
        DNS_LOOKUP_UNAVAILABLE: {},
        DNS_RESOLVER_UNAVAILABLE: {},
        ENTITLEMENTS_UNAVAILABLE: {},
        HOST_UNAVAILABLE: {},
        ISSUER_UNAVAILABLE: {},
        MACHINE_UNAVAILABLE: {
            description: t`This space’s computer is off or offline.`,
        },
        MAIL_UNAVAILABLE: {
            description: t`Could not send the code. Try again in a few minutes.`,
        },
        PROVIDER_UNAVAILABLE: {},
        SPACE_UNAVAILABLE: {},

        // unreachable
        HOST_UNREACHABLE: {},
        ISSUER_UNREACHABLE: {},
        PROVIDER_UNREACHABLE: {},

        // broken
        AUTHENTICATION_BROKEN: {},
        AUTHENTICATION_COLUMN_BROKEN: {},
        AUTHENTICATION_MODEL_BROKEN: {},
        AUTHENTICATION_OPERATOR_BROKEN: {},
        AUTHENTICATION_TABLE_BROKEN: {},
        COUNT_BROKEN: {},
        FIELDS_BROKEN: {},
        HOST_BROKEN: {},
        ISSUER_BROKEN: {},
        LOGIN_BROKEN: {},
        OPERATOR_LIST_BROKEN: {},
        PROVIDER_BROKEN: {},
        SESSION_READ_BROKEN: {},
        SIGNING_KEY_BROKEN: {},
    },
});

/** A stable cause of account failures. */
export type AccountReason = ReasonOf<typeof AccountError>;
