import type { Keyring } from "@destack/identity";
import type { UniverseOrigin } from "../address/address.ts";
import { defineServer, type PackageServer } from "@destack/object/server";
import type { BetterAuthAuthenticator } from "../better-auth/authenticator.ts";
import type { Watch } from "@destack/db/database";
import type { Identifier } from "@destack/schema";
import type { Entitlement } from "./entitlement.ts";
import type { DnsResolver } from "./dns-resolver.ts";
import type { AccountMail } from "../authentication/mail.ts";
import type { Installations } from "../object/installations.ts";
import authorizationCodeHandler from "../object/authorization-code.handler.ts";
import clientHandler from "../object/client.handler.ts";
import factorHandler from "../object/factor.handler.ts";
import keyHandler from "../object/key.handler.ts";
import machineHandler from "../object/machine.handler.ts";
import refreshTokenHandler from "../object/refresh-token.handler.ts";
import sessionHandler from "../object/session.handler.ts";
import spaceHandler from "../object/space.handler.ts";
import accountPackage from "../package.ts";
import { accountServer } from "./account.ts";
import { clientServer } from "./client.ts";
import { domainServer } from "./domain.ts";
import { hostnameServer } from "./hostname.ts";
import { agentServer } from "./agent.ts";
import { groupServer } from "./group.ts";
import { identityServer } from "./identity.ts";
import { operationServer } from "./operation.ts";
import { keyServer } from "./key.ts";
import { machineServer } from "./machine.ts";
import { applicationServer } from "./application.ts";
import { organizationServer } from "./organization.ts";
import { notarizationServer } from "./notarization.ts";
import { accreditationServer } from "./accreditation.ts";
import { placementServer } from "./placement.ts";
import { claimServer } from "./claim.ts";
import { regionServer } from "./region.ts";
import { securityEventServer } from "./security-event.ts";
import { spaceServer } from "./space.ts";
import { spaceSessionServer } from "./space-session.ts";
import { userServer } from "./user.ts";

/** What the universe serves the account package with. */
export interface AccountOptions {
    /** The universe, below whose domains machines' names answer. */
    readonly universe: UniverseOrigin;
    /** The universe's root keys, which encrypt the links that stop emails and digest addresses. */
    readonly keyring: Pick<Keyring, "encrypt" | "derive">;
    /** The resolver reading domains' challenge records. */
    readonly resolver: DnsResolver;
    /** The packages every space installs at its creation, Home among them. */
    readonly installations: Installations;
    /** The universe's sign-in, which answers the oauth mount once the store exists. */
    readonly signIn: Promise<BetterAuthAuthenticator>;
    /** Read an account's plan, as the universe's finance decides it. */
    readonly entitlement: (accountId: Identifier<"account">) => Entitlement;
    /** The rows the plans derive from, each keyed to its account by the watched row's `scope`. */
    readonly entitlementWatches: readonly Watch[];
    /** The emails of the account. */
    readonly mail: Pick<AccountMail, "security">;
}

/** Serve the account package in the universe's store, its oauth mount answering sign-in. */
export function serveAccount(options: AccountOptions): PackageServer {
    return defineServer(accountPackage, {
        handlers: [
            authorizationCodeHandler,
            clientHandler,
            factorHandler,
            keyHandler,
            machineHandler,
            refreshTokenHandler,
            sessionHandler,
            spaceHandler,
        ],
        objects: {
            user: userServer(options.universe),
            account: accountServer,
            organization: organizationServer,
            agent: agentServer,
            group: groupServer,
            client: clientServer,
            key: keyServer,
            application: applicationServer,
            space: spaceServer(options),
            spaceSession: spaceSessionServer,
            domain: domainServer({ resolver: options.resolver, entitlement: options.entitlement }),
            hostname: hostnameServer,
            machine: machineServer(options.universe),
            identity: identityServer,
            operation: operationServer,
            region: regionServer,
            placement: placementServer(options.entitlement, options.entitlementWatches),
            notarization: notarizationServer,
            accreditation: accreditationServer,
            // apply the stages an account's stack declares
            stage: { declaration: {} },
            claim: claimServer,
            securityEvent: securityEventServer(options),
        },
        mounts: { oauth: async (request) => (await options.signIn).handler(request) },
        responseHeaders: { "Cache-Control": "no-store" },
    });
}
