import { t } from "@destack/locale";
import { role, universe } from "@destack/access";
import { defineMount, definePackage, proof } from "@destack/object";
import { AccountError } from "./error/error.ts";
import {
    account,
    assignment,
    claim,
    client,
    domain,
    endpoint,
    stage,
    group,
    hostname,
    identity,
    key,
    machine,
    application,
    oauthConsent,
    authorizationRequest,
    authorizationCode,
    refreshToken,
    deviceAuthorization,
    operation,
    organization,
    notarization,
    passkey,
    placement,
    region,
    session,
    space,
    challenge,
    factor,
    user,
    userLogin,
} from "./object/index.ts";
import { rateLimit, verification } from "./authentication/table.ts";
import { identityKey } from "./identity/key.ts";
import { OAUTH_PATH } from "./address/address.ts";

/** The account package: its objects, authentication records, OAuth mount and errors. */
export default definePackage({
    title: t.context("title")`Accounts`,
    description: t`Sign people and machines in, and manage their accounts, organizations and spaces.`,
    icon: "circle-user",
    objects: [
        user,
        session,
        userLogin,
        passkey,
        challenge,
        factor,
        client,
        key,
        application,
        oauthConsent,
        authorizationRequest,
        authorizationCode,
        refreshToken,
        deviceAuthorization,
        organization,
        account,
        stage,
        group,
        domain,
        hostname,
        machine,
        endpoint,
        identity,
        operation,
        region,
        space,
        placement,
        notarization,
        assignment,
        claim,
    ],
    tables: [
        // the authentication protocols' records
        verification,
        rateLimit,

        // the universe's identity keys
        identityKey,
    ],
    mounts: [defineMount({ name: "oauth", path: OAUTH_PATH })],
    errors: AccountError.described({
        CODE_UNAUTHENTICATED: t`That code is not right. Try again.`,
        EXPIRED_CODE_UNAUTHENTICATED: t`That code expired. Send a new one.`,
        CODE_ATTEMPTS_EXHAUSTED: t`That code was tried too often. Send a new one.`,
        FACTOR_EXHAUSTED: t`Too many wrong codes. Wait a moment, then try again.`,
        ATTEMPT_CONFLICT: t`Another code was checked at the same time. Try again.`,
        CHALLENGE_UNAUTHENTICATED: t`This sign-in took too long. Start it again.`,
        MAIL_UNAVAILABLE: t`The mail could not be sent. Try again in a moment.`,

        SIGN_UP_REQUIRED: t`Nobody signed up with this email yet. Create your Destack first.`,
        SIGN_UP_INVALID: t`Check your name, handle and region, then try again.`,
        HANDLE_EXISTS: t`That handle is taken. Choose another one.`,

        SIGN_IN_UNAUTHENTICATED: t`Sign in to continue.`,
    }),
    // request what the platform's code does in the universe
    access: {
        permissions: {
            space: {
                universe: [
                    role.permission("create"),
                    role.permission("update"),
                    role.permission("share"),
                    universe.permission("grant"),
                    proof.permission("spend"),
                    user.permission("suspend"),
                    account.permission("place"),
                    organization.permission("place"),
                    organization.permission("administer"),
                    machine.permission("rotate"),
                    machine.permission("record"),
                    space.permission("receive"),
                ],
            },
        },
    },
});
