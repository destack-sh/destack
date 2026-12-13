import type { UniverseOrigin } from "../address/address.ts";
import { implementPackage, type PackageImplementation } from "@destack/object/server";
import type { ObjectType } from "@destack/object";
import type { BetterAuthAuthenticator } from "../better-auth/authenticator.ts";
import type { Watch } from "@destack/db/database";
import type { Identifier } from "@destack/schema";
import type { Entitlement } from "./entitlement.ts";
import type { DnsResolver } from "./dns-resolver.ts";
import type { Home } from "../object/home.ts";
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
    /** The app every space installs at its creation. */
    readonly home: Home;
    /** Read an account's plan, as the universe's finance decides it. */
    readonly entitlement: (accountId: Identifier<"account">) => Entitlement;
    /** The rows the plans derive from, each keyed to its account by the watched row's `scope`. */
    readonly entitlementWatches: readonly Watch[];
}

/** The account package as the universe serves it. */
export class AccountServer {
    /** What the universe serves the package with. */
    readonly options: AccountOptions;

    /** Serve the account package with the universe's options. */
    constructor(options: AccountOptions) {
        this.options = options;
    }

    /** Implement the package's object types. */
    objects(): ObjectType[] {
        const { options } = this;

        return [
            implementUser(),
            implementAccount(),
            implementOrganization(),
            implementGroup(),
            implementClient(),
            implementOAuthConsent(),
            implementKey(),
            implementApplication(),
            implementSpace(options.home, options.entitlement),
            implementDomain({ resolver: options.resolver, entitlement: options.entitlement }),
            implementHostname(),
            implementMachine(options.universe),
            implementIdentity(),
            implementOperation(),
            implementRegion(),
            implementPlacement(options.entitlement, options.entitlementWatches),
            implementNotarization(),
            // apply the stages an account's stack declares
            stage.implement({ declaration: {} }),
            implementClaim(),
        ];
    }

    /** Serve the package, its oauth mount answering the universe's sign-in. */
    implementation(signIn: Promise<BetterAuthAuthenticator>): PackageImplementation {
        return implementPackage(accountPackage, {
            objects: this.objects(),
            mounts: { oauth: async (request) => (await signIn).handler(request) },
            responseHeaders: { "Cache-Control": "no-store" },
        });
    }
}
