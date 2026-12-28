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
    agent,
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
    accreditation,
    passkey,
    placement,
    region,
    session,
    space,
    spaceSession,
    suppression,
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
    icon: "app/account",
    color: "blue",
    objects: [
        user,
        session,
        spaceSession,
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
        agent,
        domain,
        hostname,
        machine,
        endpoint,
        identity,
        operation,
        region,
        space,
        suppression,
        placement,
        notarization,
        accreditation,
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
    errors: AccountError,
    // request what the platform's code does in the universe
    capabilities: [
        {
            name: "main",
            reason: t`Manage accounts, roles and machines`,
            on: "install",
            grants: {
                space: {
                    universe: [
                        role.permission("create"),
                        role.permission("write"),
                        role.permission("manage"),
                        universe.permission("grant"),
                        proof.permission("spend"),
                        user.permission("manage"),
                        account.permission("place"),
                        organization.permission("place"),
                        organization.permission("administer"),
                        machine.permission("rotate"),
                        machine.permission("announce"),
                        space.permission("receive"),
                    ],
                },
            },
        },
    ],
});
