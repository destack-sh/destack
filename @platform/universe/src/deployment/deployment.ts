import { TelemetryScope } from "@destack/telemetry";
import { DeclarationReference } from "@destack/package/declare";
import { CREDIT_PRICES, PLANS, UNIT_SKUS } from "@platform/pricing";
import {
    Account,
    account,
    type AccountReference,
    HOME_INSTALLATION,
    PlacementEndpoint,
    REGION_MERCHANT,
    type RegionCode,
} from "@destack/account/object";
import type { Session, SessionHost, UserIdentity } from "@destack/account/client";
import accountPackage from "@destack/account/package";
import { Claim, type InstallationBindings, type MethodInput } from "@destack/object";
import { Subscription, type ObjectClient, type ObjectsOf } from "@destack/object/client";
import type { ComputerDevice, LoopbackCredential } from "@destack/machine/device";
import connectionPackage from "@destack/connection/package";
import { connectionVault } from "@destack/connection/stack";
import financePackage from "@destack/finance/package";
import vaultPackage from "@destack/vault/package";
import { vault } from "@destack/vault/object";
import settingPackage from "@destack/setting/package";
import installationPackage from "@destack/installation/package";
import { type route } from "@destack/installation/object";
import type { Identifier } from "@destack/schema";
import type { PackageId } from "@destack/package";
import {
    CALLBACK_PATH,
    OAUTH_PATH,
    UNIVERSE_PAGES,
    UniverseOrigin,
} from "@destack/account/address";
import { HOME_LOCATION_PATH, ProviderId } from "@destack/account/authentication";
import type { ProviderClients } from "@destack/account/better-auth";
import type { PlatformDefinition } from "@destack/account/server";
import type { Jurisdiction } from "@destack/db/cloudflare";
import type { Environment, HostCapability } from "@destack/environment";
import type { LogFormat } from "@destack/environment/line";
import {
    type FinanceProvider,
    provider,
    stripe,
    stripeWebhookSecret,
} from "@destack/finance/declare";
import type { Product } from "@destack/finance/object";
import type { MailSender } from "@destack/mail/sender";
import { present } from "@destack/schema";
import type { UniverseDefinition } from "@destack/universe";
import { PLATFORM, type PlatformRegion, REGIONS } from "../platform/index.ts";
import type { Custody } from "./custody.ts";
import { LOCAL_DOMAIN, type LocalPorts, PROVIDER_HOST } from "../local/ports.ts";

/** How long the seed waits for an install to apply: 2 min, a space pulling a closure in ~30 s. */
const INSTALL_MILLISECONDS = 120_000;

/** A route the seed creates in the platform's home. */
type RouteInput = Pick<
    Required<MethodInput<typeof route, "create">>,
    "hostname" | "path" | "match" | "installation" | "rules"
>;

/** The universe the platform deploys to Cloudflare. */
const PRODUCTION = "production";

/** The local universe, running on this computer and deploying nothing. */
const LOCAL = "local";

/** The loopback interface the local universe's processes listen on. */
export const LOOPBACK = "127.0.0.1";

/** The domains of the universe on Cloudflare beside its origin's. */
const PRODUCTION_DOMAINS = {
    space: "destack.space",
    machine: "destack.computer",
    site: "destack.sh",
};

/** The origin of the universe on Cloudflare. */
const PRODUCTION_ORIGIN = "https://destack.app";

/** The local universe's domains beside its origin's, resolving to loopback (RFC 6761). */
const LOCAL_DOMAINS = {
    space: "space.localhost",
    machine: "computer.localhost",
    site: "site.localhost",
};

/** The provider running the managed machines. */
const PROVIDER = "cloudflare";

/** The variable holding each sign-in provider's client secret, GitHub's as Actions allows. */
const PROVIDER_SECRETS: Readonly<Record<ProviderId, string>> = {
    github: "GH_CLIENT_SECRET",
    google: "GOOGLE_CLIENT_SECRET",
    microsoft: "MICROSOFT_CLIENT_SECRET",
};

/** The client identifier of Destack's application at each sign-in provider, for every universe. */
const PROVIDER_CLIENT_IDS: Readonly<Record<ProviderId, string>> = {
    github: "Iv23li2jZs0kDg8Bc3sg",
    google: "969772309074-tqcvgqsuj4mt3u6au8t2vbonmch2f40t.apps.googleusercontent.com",
    microsoft: "13d4b01a-bf0e-4ede-8fa6-1fcced42ad05",
};

/** The handle that publishes the platform's bridges. */
const BRIDGE_HANDLE = "bridge";

/** The variables with the Google client of the platform's bridges, which differs from sign-in's. */
const BRIDGE_CLIENT = {
    id: "GOOGLE_BRIDGE_CLIENT_ID",
    secret: "GOOGLE_BRIDGE_CLIENT_SECRET",
} as const;

/** Google's endpoints, asking for a refresh token at each consent, as it gives one once alone. */
const GOOGLE_ENDPOINTS = {
    authorization:
        "https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent",
    token: "https://oauth2.googleapis.com/token",
    revocation: "https://oauth2.googleapis.com/revoke",
    isIssuerReturned: false,
} as const;

/** The AWS region SES sends Destack's mail from, verified for destack.app by the global root. */
const MAIL_REGION = "eu-central-2";

/** The mailbox Destack's mail comes from, on the domain SES verifies. */
const MAIL_FROM = "Destack <notices@destack.app>";

/** The platform deployed at a universe: its origins, its mail and the settings its home places. */
export class Deployment {
    /** The universe's name for its roots, scripts, custody record and state. */
    readonly name: string;
    /** The universe's address: its origin, such as https://destack.app, and its domains. */
    readonly universe: UniverseOrigin;
    /** The regions this deployment runs managed machines in. */
    readonly regions: readonly PlatformRegion[];
    /** Each region's managed machine's origin, by region code. */
    readonly machines: Readonly<Record<RegionCode, string>>;
    /** Each region's relay origin for machines' tunnels, by region code. */
    readonly relays: Readonly<Record<RegionCode, string>>;
    /** The jurisdiction keeping each region's objects and files, by region code. */
    readonly jurisdictions: Readonly<Record<RegionCode, Jurisdiction>>;
    /** Where the universe's Workers send mail. */
    readonly mail: MailSender;
    /** The payment provider the platform's home charges through. */
    readonly payments: FinanceProvider;
    /** The format the universe's Workers print in. */
    readonly logFormat: LogFormat;
    /** The host the deployment's tools run on. */
    readonly environment: Environment<HostCapability>;
    /** The deployment's telemetry, its records printed as status lines. */
    readonly scope: TelemetryScope;

    /** Create a deployment from its values and its host. */
    private constructor(
        values: Pick<
            Deployment,
            | "name"
            | "universe"
            | "regions"
            | "machines"
            | "relays"
            | "jurisdictions"
            | "mail"
            | "payments"
            | "logFormat"
        >,
        environment: Environment<HostCapability>,
    ) {
        // keep the values, the host and its telemetry
        this.name = values.name;
        this.universe = values.universe;
        this.regions = values.regions;
        this.machines = values.machines;
        this.relays = values.relays;
        this.jurisdictions = values.jurisdictions;
        this.mail = values.mail;
        this.payments = values.payments;
        this.logFormat = values.logFormat;
        this.environment = environment;
        this.scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    }

    /** Read the deployment of a universe on Cloudflare by its name, refusing any other. */
    static cloudflare(
        name: string | undefined,
        environment: Environment<HostCapability>,
    ): Deployment {
        // refuse a universe the platform does not deploy
        if (name !== PRODUCTION) {
            throw new Error(`universe '${name}' is not deployed: use '${PRODUCTION}'`);
        }

        // serve at the platform's domains, each region in its own jurisdiction
        const universe = new UniverseOrigin(PRODUCTION_ORIGIN, PRODUCTION_DOMAINS);
        const { machine } = universe.domains;

        return new Deployment(
            {
                name,
                universe,
                regions: REGIONS,
                machines: Deployment.#regions(REGIONS, (region) =>
                    universe.url(`${region.machine.name}--platform.${machine}`),
                ),
                relays: Deployment.#regions(REGIONS, (region) =>
                    universe.url(`relay-${region.code}.${machine}`),
                ),
                jurisdictions: Deployment.#regions(REGIONS, (region) => region.jurisdiction),
                mail: { kind: "ses", region: MAIL_REGION, from: MAIL_FROM },
                payments: "stripe",
                logFormat: "json",
            },
            environment,
        );
    }

    /** Read the deployment of the local universe listening on loopback ports. */
    static local(
        ports: LocalPorts,
        environment: Environment<HostCapability>,
        regions: readonly PlatformRegion[] = REGIONS,
    ): Deployment {
        // serve on loopback, each relay at its machine's port, no region in a jurisdiction
        const port = (region: PlatformRegion) =>
            present(ports.machines[region.code], `the port of ${region.code}`);

        return new Deployment(
            {
                name: LOCAL,
                universe: new UniverseOrigin(
                    `http://${LOCAL_DOMAIN}:${ports.universe}`,
                    LOCAL_DOMAINS,
                ),
                regions,
                machines: Deployment.#regions(
                    regions,
                    (region) => `http://${LOOPBACK}:${port(region)}`,
                ),
                relays: Deployment.#regions(
                    regions,
                    (region) =>
                        `http://relay-${region.code}.${LOCAL_DOMAINS.machine}:${port(region)}`,
                ),
                jurisdictions: Deployment.#regions(regions, () => "none"),
                mail: { kind: "print" },
                payments: "none",
                logFormat: "line",
            },
            environment,
        );
    }

    /** The origin the managed machine serving a region answers at. */
    machineOrigin(region: PlatformRegion): string {
        return present(this.machines[region.code], `the machine of ${region.code}`);
    }

    /** The origin machines open their tunnels at to a region's relay. */
    relayOrigin(region: PlatformRegion): string {
        return present(this.relays[region.code], `the relay of ${region.code}`);
    }

    /** The jurisdiction keeping a region's objects and files. */
    jurisdiction(region: PlatformRegion): Jurisdiction {
        return present(this.jurisdictions[region.code], `the jurisdiction of ${region.code}`);
    }

    /** Set up the platform's published home as its operator: apps, plans, routes, payments. */
    async seed(
        device: ComputerDevice<LoopbackCredential>,
        variables: Readonly<Record<string, string | undefined>>,
    ): Promise<void> {
        // act as the operator signed in on the device
        const login = present(await device.login(), "a login on the device");
        const session = await device.session(login.id);

        // set up the organization's home at the machine serving it
        const owner = await Deployment.#owner(session, PLATFORM.handle);
        const home = Account.home(owner.id);
        const host = PlacementEndpoint.host(await device.locate(home));

        // find Home, installed at the space's creation
        const stack = session.client(installationPackage, host);
        const [found] = await stack.installation.findMany({
            scope: home,
            where: { name: HOME_INSTALLATION },
            limit: 1,
        });
        const installed = present(found, `the Home of ${home}`);

        // install connections, then finance bound to the Stripe connection and webhook secret
        await Deployment.#install(stack, home, {
            packageId: connectionPackage.id,
            name: "connection",
            bindings: {},
        });
        const stripeKeys = await Deployment.#stripe(device, session, host, home);
        await Deployment.#install(stack, home, {
            packageId: financePackage.id,
            name: REGION_MERCHANT,
            bindings: {
                [financePackage.id]: {
                    [stripe.name]: { target: { type: "connection", id: stripeKeys.connection } },
                    [stripeWebhookSecret.name]: {
                        target: { type: "secret", id: stripeKeys.webhook },
                    },
                },
            },
        });

        // sell the plans through Stripe, at the platform's credit prices
        const finance = session.client(financePackage, host);
        await Deployment.#seller(finance, home, owner);
        const products = await finance.product.findMany({ scope: home, where: { account: owner } });
        await Promise.all(
            Object.values(PLANS).map((plan) =>
                Deployment.#plan(finance, home, owner, plan, products),
            ),
        );

        // serve the universe's pages from Home
        const { domain } = this.universe;
        const routes = [
            Deployment.#homeRoute(domain, installed.id),
            Deployment.#pageRoute(domain, CALLBACK_PATH, "connect", installed.id),
            Deployment.#originRoute(domain, installed.id),
        ];
        for (const route of routes) {
            await Deployment.#route(stack, home, route);
        }

        // let people sign in to Google for the platform's bridges
        await this.#google(device, session, variables);

        // charge through the deployment's payment provider
        await session.client(settingPackage, host).setting.set({
            scope: home,
            ...provider.write(this.payments, {}),
        });
    }

    /**
     * Register the Google client that people sign in through for the platform's bridges.
     *
     * It belongs to the publisher of the bridges, as any publisher's client does.
     * A client that is registered already stays as it is, its secret too.
     */
    async #google(
        device: ComputerDevice<LoopbackCredential>,
        session: Session<UserIdentity>,
        variables: Readonly<Record<string, string | undefined>>,
    ): Promise<void> {
        // leave a deployment without a client, and refuse half of one
        const clientId = variables[BRIDGE_CLIENT.id];
        const secret = variables[BRIDGE_CLIENT.secret];
        if (clientId === undefined && secret === undefined) {
            return;
        } else if (clientId === undefined || secret === undefined) {
            throw new Error(
                `client of the bridges is invalid: set both '${BRIDGE_CLIENT.id}' and '${BRIDGE_CLIENT.secret}'`,
            );
        }

        // keep the client the publisher's home has
        const owner = await Deployment.#owner(session, BRIDGE_HANDLE);
        const scope = Account.home(owner.id);
        const host = PlacementEndpoint.host(await device.locate(scope));
        const { integration } = session.client(connectionPackage, host);
        const known = await integration.findMany({ scope });
        if (known.some((each) => each.clientId === clientId)) {
            return;
        }

        // register it, a local universe's return at the one plain name that Google takes
        const callback = new URL(CALLBACK_PATH, this.universe.origin);
        if (callback.hostname === LOCAL_DOMAIN) {
            callback.hostname = PROVIDER_HOST;
        }
        await integration.create({
            scope,
            issuer: { kind: "server", url: "https://accounts.google.com" },
            endpoints: GOOGLE_ENDPOINTS,
            clientId,
            authentication: "client_secret_post",
            secret,
            redirectUris: [callback.href],
            isPublic: true,
        });
    }

    /** Find the account of the platform's organization by its handle. */
    static async #owner(session: Session<UserIdentity>, handle: string): Promise<AccountReference> {
        const claimed = await session
            .client(accountPackage)
            .claim.owner(Claim.key(account, "handle", [handle]));
        const found = present(claimed, `the account of '@${handle}'`);

        return account.reference(found.owner, account.identifier(found.objectId));
    }

    /** Install a package in a space once, under a name, at the machine's release. */
    static async #install(
        stack: ObjectClient<ObjectsOf<typeof installationPackage>>,
        space: Identifier<"space">,
        installing: {
            readonly packageId: PackageId;
            readonly name: string;
            readonly bindings: InstallationBindings;
        },
    ) {
        // keep the package's one installation, else install the machine's release under the name
        const { packageId, name, bindings } = installing;
        const [found] = await stack.installation.findMany({
            scope: space,
            where: { packageId },
            limit: 1,
        });

        return (
            found ??
            (await stack.installation.create({
                scope: space,
                packageId,
                name,
                source: { kind: "distribution" },
                bindings,
                trust: "trusted",
            }))
        );
    }

    /** Find or create the Stripe connection and its webhook secret, for the operator to rotate. */
    static async #stripe(
        device: ComputerDevice<LoopbackCredential>,
        session: Session<UserIdentity>,
        host: SessionHost,
        space: Identifier<"space">,
    ) {
        // wait for the connections' vault
        const vaults = session.client(vaultPackage, host);
        const parent = await Deployment.#connectionVault(device, session, host, space);

        // keep the connection of finance's declaration, else create it sending its key as a bearer token
        const connections = session.client(connectionPackage, host);
        const [connected] = await connections.connection.findMany({
            scope: space,
            where: { name: stripe.name },
            limit: 1,
        });
        const { id: connection } =
            connected ??
            (await connections.connection.create({
                scope: space,
                name: stripe.name,
                ...stripe.provision(),
                protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
            }));

        // keep the webhook secret, else create it in the connections' vault
        const [found] = await vaults.secret.findMany({
            scope: space,
            where: { parent: { id: parent }, name: stripeWebhookSecret.name },
            limit: 1,
        });
        const { id: webhook } =
            found ??
            (await vaults.secret.create({
                scope: space,
                parent: { id: parent },
                name: stripeWebhookSecret.name,
            }));

        return { connection, webhook };
    }

    /** Wait for the vault of the connections' keys after their installation applies. */
    static async #connectionVault(
        device: ComputerDevice<LoopbackCredential>,
        session: Session<UserIdentity>,
        host: SessionHost,
        space: Identifier<"space">,
    ): Promise<Identifier<"vault">> {
        // follow the vaults until the connections' vault appears
        await using stack = new AsyncDisposableStack();
        const remote = session.connection(vaultPackage, space, async () => host);
        const vaults = await device.replica({ vault }, remote, session.credential.subject, stack);
        const where = {
            definitionPackageId: connectionPackage.id,
            definitionName: connectionVault.name,
        };
        const watched = Subscription.latest(
            { kept: vaults.vault.findFirst({ scope: space, where }) },
            AbortSignal.timeout(INSTALL_MILLISECONDS),
        );
        for await (const { kept } of watched) {
            if (kept !== undefined) {
                return kept.id;
            }
        }
        throw new Error("the connections' vault did not appear: its installation did not apply");
    }

    /** Open the account's seller through Stripe, or keep its credit prices current. */
    static async #seller(
        finance: ObjectClient<ObjectsOf<typeof financePackage>>,
        space: Identifier<"space">,
        owner: AccountReference,
    ): Promise<void> {
        const [found] = await finance.seller.findMany({
            scope: space,
            where: { account: owner },
            limit: 1,
        });
        // open it
        if (found === undefined) {
            await finance.seller.create({
                spaceId: space,
                account: owner,
                provider: "stripe",
                creditPrices: CREDIT_PRICES,
            });
        }
        // update its credit prices
        else {
            await finance.seller.update({
                spaceId: space,
                id: found.id,
                revision: found.revision,
                creditPrices: CREDIT_PRICES,
            });
        }
    }

    /** Create or update a plan's product and grants, and create its missing prices. */
    static async #plan(
        finance: ObjectClient<ObjectsOf<typeof financePackage>>,
        space: Identifier<"space">,
        owner: AccountReference,
        plan: (typeof PLANS)[keyof typeof PLANS],
        products: readonly Product[],
    ): Promise<void> {
        // find the plan's product by its name's message, which a product named in text lacks
        const { prices, productFeatures, ...fields } = plan;
        const found = products.find(
            (each) => typeof each.name !== "string" && each.name.id === plan.name.id,
        );
        const product =
            found === undefined
                ? await finance.product.create({ spaceId: space, ...fields, account: owner })
                : await finance.product.update({
                      spaceId: space,
                      id: found.id,
                      revision: found.revision,
                      ...fields,
                  });
        const parent = { id: product.id };

        // read the plan's prices and grants in parallel
        const [priced, granted] = await Promise.all([
            finance.price.findMany({ scope: space, where: { parent } }),
            finance.productFeature.findMany({ scope: space, where: { parent } }),
        ]);

        // create the missing prices, refusing a changed one, since prices never change
        const missingPrices = Object.values(prices).filter((price) => {
            const same = priced.find((each) => each.currency === price.currency);
            if (same !== undefined && same.unitAmount !== price.unitAmount) {
                throw new Error(
                    `price '${price.currency}' of '${plan.name.source}' changed: archive it, then seed again`,
                );
            }

            return same === undefined;
        });

        // create the missing prices and create or update the grants concurrently
        await Promise.all([
            ...missingPrices.map((price) =>
                finance.price.create({ spaceId: space, parent, ...price }),
            ),
            ...Object.values(productFeatures).map((grant) => {
                const same = granted.find(
                    (each) => each.packageId === grant.packageId && each.feature === grant.feature,
                );

                return same === undefined
                    ? finance.productFeature.create({ spaceId: space, parent, ...grant })
                    : finance.productFeature.update({
                          spaceId: space,
                          id: same.id,
                          revision: same.revision,
                          value: grant.value,
                      });
            }),
        ]);
    }

    /** Create a route, or update the installation and rules of the one at its hostname and path. */
    static async #route(
        stack: ObjectClient<ObjectsOf<typeof installationPackage>>,
        space: Identifier<"space">,
        input: RouteInput,
    ): Promise<void> {
        // find the route at the hostname and path
        const { hostname, path, match, installation: installed, rules } = input;
        const [found] = await stack.route.findMany({
            scope: space,
            where: { hostname, path, match },
            limit: 1,
        });

        // create it, or point it at the installation and rules
        await (found === undefined
            ? stack.route.create({ spaceId: space, ...input })
            : stack.route.update({
                  spaceId: space,
                  id: found.id,
                  revision: found.revision,
                  installation: installed,
                  rules,
              }));
    }

    /** Route a hostname's root alone: a page load to the person's Home, else to the start view. */
    static #homeRoute(hostname: string, installed: Identifier<"installation">): RouteInput {
        // match the page loads the issuer sends on, as a link preview sends no fetch metadata
        const document = { name: "sec-fetch-dest", value: "document", kind: "exact" } as const;
        const path = { kind: "full", value: `${OAUTH_PATH}${HOME_LOCATION_PATH}` } as const;

        return {
            hostname,
            path: "/",
            match: "exact",
            installation: { id: installed },
            rules: [
                {
                    matches: { headers: [document] },
                    filters: [{ kind: "redirect", path, status: 302 }],
                },
                { entry: { kind: "view", view: UNIVERSE_PAGES.start } },
            ],
        };
    }

    /** Route one path of a hostname to a page of the universe. */
    static #pageRoute(
        hostname: string,
        path: string,
        page: keyof typeof UNIVERSE_PAGES,
        installed: Identifier<"installation">,
    ): RouteInput {
        return {
            hostname,
            path,
            match: "exact",
            installation: { id: installed },
            rules: [{ entry: { kind: "view", view: UNIVERSE_PAGES[page] } }],
        };
    }

    /** Route a hostname's every path to an installation's whole origin. */
    static #originRoute(hostname: string, installed: Identifier<"installation">): RouteInput {
        return {
            hostname,
            path: "/",
            match: "prefix",
            installation: { id: installed },
            rules: [{ entry: { kind: "origin" } }],
        };
    }

    /** Declare the universe, its managed machines under custody. */
    definition(operator: string, custody: Custody): UniverseDefinition {
        // declare each region's managed machine under the key its custody keeps, rating its spaces by the platform's SKUs
        const rates = Object.fromEntries(
            UNIT_SKUS.map((sku) => [sku.meterKey, DeclarationReference.key(sku.reference)]),
        );
        const machines = this.regions.map((region) => ({
            id: region.machine.id,
            name: region.machine.name,
            regionId: region.code,
            providerCode: PROVIDER,
            location: region.location,
            key: custody.machine(region.machine.id).publicKey,
            origin: this.machineOrigin(region),
            rates,
        }));

        return {
            regions: this.regions.map((region) => ({
                code: region.code,
                name: region.name,
                relay: this.relayOrigin(region),
                countries: [...region.countries],
            })),
            platform: {
                ...PLATFORM,
                operator,
                ...this.#domains(),
                machines,
            },
        };
    }

    /** Read the applications at the sign-in providers, leaving out one without a secret. */
    providers(secret: (id: ProviderId) => string | undefined): ProviderClients {
        return Object.fromEntries(
            ProviderId.options.flatMap((id) => {
                const clientSecret = secret(id);

                return clientSecret === undefined
                    ? []
                    : [[id, { clientId: PROVIDER_CLIENT_IDS[id], clientSecret }]];
            }),
        );
    }

    /** Name the variable a deploy reads a sign-in provider's client secret from. */
    static providerSecret(id: ProviderId): string {
        return PROVIDER_SECRETS[id];
    }

    /** Map each region to a value. */
    static #regions<Value>(
        regions: readonly PlatformRegion[],
        value: (region: PlatformRegion) => Value,
    ): Readonly<Record<RegionCode, Value>> {
        return Object.fromEntries(regions.map((region) => [region.code, value(region)]));
    }

    /** Declare the platform's domains, and the hostnames its home's routes serve on. */
    #domains(): Pick<PlatformDefinition, "domains" | "hostnames"> {
        const { domain, domains } = this.universe;

        return {
            domains: [domains.space, domains.machine, domain, domains.site],
            hostnames: [domain],
        };
    }
}
