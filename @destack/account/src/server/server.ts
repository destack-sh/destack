import type { UniverseOrigin } from "../address/address.ts";
import { implementPackage, type PackageImplementation } from "@destack/object/server";
import type { BetterAuthAuthenticator } from "../better-auth/authenticator.ts";
import type { Watch } from "@destack/db/database";
import type { Identifier } from "@destack/schema";
import type { Entitlement } from "./entitlement.ts";
import type { DnsResolver } from "./dns-resolver.ts";
import type { Installations } from "../object/installations.ts";
import { stage } from "../object/stage.ts";
import accountPackage from "../package.ts";
import { implementAccount } from "./account.ts";
import { implementClient } from "./client.ts";
import { implementOAuthConsent } from "./consent.ts";
import { implementDomain } from "./domain.ts";
import { implementHostname } from "./hostname.ts";
import { implementGroup } from "./group.ts";
import { implementIdentity } from "./identity.ts";
import { implementOperation } from "./operation.ts";
import { implementKey } from "./key.ts";
import { implementMachine } from "./machine.ts";
import { implementApplication } from "./application.ts";
import { implementOrganization } from "./organization.ts";
import { implementNotarization } from "./notarization.ts";
import { implementAccreditation } from "./accreditation.ts";
import { implementPlacement } from "./placement.ts";
import { implementClaim } from "./claim.ts";
import { implementRegion } from "./region.ts";
import { implementSpace } from "./space.ts";
import { implementUser } from "./user.ts";

/** What the universe serves the account package with. */
export interface AccountOptions {
    /** The universe, below whose domains machines' names answer. */
    readonly universe: UniverseOrigin;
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
}

/** Serve the account package in the universe's store, its oauth mount answering sign-in. */
export function accountServer(options: AccountOptions): PackageImplementation {
    return implementPackage(accountPackage, {
        objects: [
            implementUser(),
            implementAccount(),
            implementOrganization(),
            implementGroup(),
            implementClient(),
            implementOAuthConsent(),
            implementKey(),
            implementApplication(),
            implementSpace(options.installations, options.entitlement),
            implementDomain({ resolver: options.resolver, entitlement: options.entitlement }),
            implementHostname(),
            implementMachine(options.universe),
            implementIdentity(),
            implementOperation(),
            implementRegion(),
            implementPlacement(options.entitlement, options.entitlementWatches),
            implementNotarization(),
            implementAccreditation(),
            // apply the stages an account's stack declares
            stage.implement({ declaration: {} }),
            implementClaim(),
        ],
        mounts: { oauth: async (request) => (await options.signIn).handler(request) },
        responseHeaders: { "Cache-Control": "no-store" },
    });
}
