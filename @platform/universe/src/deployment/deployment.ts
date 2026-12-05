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
import { Claim, type MethodInput } from "@destack/object";
import { Subscription, type ObjectClient, type ObjectsOf } from "@destack/object/client";
import type { Device, LoopbackCredential } from "@destack/machine/device";
import type { DeviceReplica } from "@destack/object/device";
import connectionPackage from "@destack/connection/package";
import { connectionVault } from "@destack/connection/stack";
import financePackage from "@destack/finance/package";
import vaultPackage from "@destack/vault/package";
import settingPackage from "@destack/setting/package";
import installationPackage from "@destack/installation/package";
import { installation, type route } from "@destack/installation/object";
import forgePackage, { FORGE_INSTALLATION } from "@destack/forge/package";
import { vault } from "@destack/vault/object";
import sitePackage from "@platform/site/package";
import type { Identifier } from "@destack/schema";
import type { PackageId } from "@destack/package";
import { UniverseOrigin } from "@destack/account/address";
import { ProviderId } from "@destack/account/authentication";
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

/** How long the seed waits for an install to apply: 2 min, a space pulling a closure in ~30 s. */
const INSTALL_MILLISECONDS = 120_000;

/** The platform home's vaults, as the seed follows them. */
type Followed = DeviceReplica<{ readonly vault: typeof vault }>;

/** A route the seed creates in the platform's home. */
type RouteInput = Pick<
    Required<MethodInput<typeof route, "create">>,
    "hostname" | "path" | "match" | "installation" | "rules"
>;

/** The universe the platform deploys to Cloudflare. */
const PRODUCTION = "production";

/** The local universe, which runs on this computer and deploys nothing. */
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

/** The local universe's domain, which resolves to loopback by RFC 6761. */
const LOCAL_DOMAIN = "destack.localhost";

/** The local universe's domains beside its origin's, which resolve to loopback by RFC 6761. */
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

/** The AWS region SES sends Destack's mail from, where the global root verifies destack.app. */
const MAIL_REGION = "eu-central-2";

/** The mailbox Destack's mail comes from, on the domain SES verifies. */
const MAIL_FROM = "Destack <notices@destack.app>";

/** The loopback port each service of a local universe listens on. */
export interface LocalPorts {
    /** The universe's port, which the platform region's managed machine serves. */
    readonly universe: number;
    /** This computer's own machine's port, which the local universe's people use. */
    readonly machine: number;
    /** Each region's managed machine's port, by region code. */
    readonly machines: Readonly<Record<RegionCode, number>>;
    /** The port wrangler serves the universe's Worker on under workerd. */
    readonly worker: number;
    /** The port the local release client's OIDC issuer answers on. */
    readonly publisher: number;
}

/** The loopback ports of local universes. */
export const LocalPorts = {
    /** Lay a local universe's ports out from its universe port, the other services after it. */
    at(universe: number): LocalPorts {
        // serve the platform region at the universe's port, and each other region after it
        const others = REGIONS.filter((region) => region.code !== PLATFORM.regionId);
        const machines: Record<RegionCode, number> = Object.fromEntries([
            [PLATFORM.regionId, universe] as const,
            ...others.map((region, index) => [region.code, universe + 2 + index] as const),
        ]);

        // put the Worker after the regions, and the release client's issuer after it
        const worker = universe + 2 + others.length;

        return { universe, machine: universe + 1, machines, worker, publisher: worker + 1 };
    },
};

/** The platform deployed at a universe: its origins, its mail and the settings its home places. */
export class Deployment {
    /** The universe's name, which names its roots, scripts, custody record and state. */
    readonly name: string;
    /** The universe's address: its origin, such as https://destack.app, and its domains. */
    readonly universe: UniverseOrigin;
    /** Each region's managed machine's origin, by region code. */
    readonly machines: Readonly<Record<RegionCode, string>>;
    /** Each region's relay origin, where machines open their tunnels, by region code. */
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
    /** The deployment's telemetry, whose records print as status lines. */
    readonly scope: TelemetryScope;

    /** Create a deployment from its values and its host. */
    private constructor(
        values: Pick<
            Deployment,
            | "name"
            | "universe"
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
                machines: Deployment.#regions((region) =>
                    universe.url(`${region.machine.name}--platform.${machine}`),
                ),
                relays: Deployment.#regions((region) =>
                    universe.url(`relay-${region.code}.${machine}`),
                ),
                jurisdictions: Deployment.#regions((region) => region.jurisdiction),
                mail: { kind: "ses", region: MAIL_REGION, from: MAIL_FROM },
                payments: "stripe",
                logFormat: "json",
            },
            environment,
        );
    }

    /** Read the deployment of the local universe listening on loopback ports. */
    static local(ports: LocalPorts, environment: Environment<HostCapability>): Deployment {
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
                machines: Deployment.#regions((region) => `http://${LOOPBACK}:${port(region)}`),
                relays: Deployment.#regions(
                    (region) =>
                        `http://relay-${region.code}.${LOCAL_DOMAINS.machine}:${port(region)}`,
                ),
                jurisdictions: Deployment.#regions(() => "none"),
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

    /** Install the forge in each publishing account's home, for the first publish. */
    async forge(device: Device<LoopbackCredential>): Promise<void> {
        // act as the operator signed in on the device
        const login = present(await device.login(), "a login on the device");
        const session = await device.session(login.id);
        await using opened = new AsyncDisposableStack();

        // install each one, which Home brings later
        for (const handle of [PLATFORM.handle, ...PLATFORM.publishers]) {
            await Deployment.#forge(device, session, handle, opened);
        }
    }

    /** Set up the platform's published home as its operator: apps, plans, routes, payments. */
    async seed(device: Device<LoopbackCredential>): Promise<void> {
        // act as the operator signed in on the device
        const login = present(await device.login(), "a login on the device");
        const session = await device.session(login.id);
        await using opened = new AsyncDisposableStack();

        // set up the organization's home at the machine serving it
        const owner = await Deployment.#owner(session, PLATFORM.handle);
        const home = Account.home(owner.id);
        const host = PlacementEndpoint.host(await device.locate(home));

        // follow the home's vaults, to wait for the one installing finance provisions
        const followed = await device.open(session, { space: home }, { vault }, opened);

        // find Home, which the space installed at its creation
        const stack = session.client(installationPackage, host);
        const [found] = await stack.installation.findMany({
            scope: home,
            where: { name: HOME_INSTALLATION },
            limit: 1,
        });
        const installed = present(found, `the Home of ${home}`);

        // install finance
        const merchant = await Deployment.#install(stack, home, {
            packageId: financePackage.id,
            name: REGION_MERCHANT,
        });

        // bind finance to the Stripe connection and webhook secret, once its dependencies installed
        const stripeKeys = await Deployment.#stripe(session, host, home, followed);
        await stack.installation.update({
            scope: home,
            id: merchant.id,
            bindings: {
                [financePackage.id]: {
                    [stripe.name]: { target: { type: "connection", id: stripeKeys.connection } },
                    [stripeWebhookSecret.name]: {
                        target: { type: "secret", id: stripeKeys.webhook },
                    },
                },
            },
        });
        const site = await Deployment.#install(stack, home, {
            packageId: sitePackage.id,
            name: "site",
        });

        // sell the plans through Stripe, at the platform's credit prices
        const finance = session.client(financePackage, host);
        await Deployment.#seller(finance, home, owner);
        const products = await finance.product.findMany({ scope: home, where: { account: owner } });
        for (const plan of Object.values(PLANS)) {
            await Deployment.#plan(finance, home, owner, plan, products);
        }

        // serve the universe's pages from Home, and the site at its own domain
        const { domain, domains } = this.universe;
        const routes = [
            Deployment.#startRoute(domain, installed.id),
            Deployment.#originRoute(domain, installed.id),
            Deployment.#viewRoute(domains.site, site.id, "site"),
        ];
        for (const route of routes) {
            await Deployment.#route(stack, home, route);
        }

        // charge through the deployment's payment provider
        await session.client(settingPackage, host).setting.set({
            scope: home,
            ...provider.write(this.payments, {}),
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
        installing: { readonly packageId: PackageId; readonly name: string },
    ) {
        // keep the package's one installation, else install the machine's release under the name
        const { packageId, name } = installing;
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
            }))
        );
    }

    /** Install the forge in an account's home unless it has one, and wait until it serves. */
    static async #forge(
        device: Device<LoopbackCredential>,
        session: Session<UserIdentity>,
        handle: string,
        opened: AsyncDisposableStack,
    ): Promise<void> {
        // find the forge at the machine serving the account's home
        const owner = await Deployment.#owner(session, handle);
        const home = Account.home(owner.id);
        const host = PlacementEndpoint.host(await device.locate(home));
        const installations = session.client(installationPackage, host);
        const [found] = await installations.installation.findMany({
            scope: home,
            where: { packageId: forgePackage.id },
            limit: 1,
        });

        // install the machine's release when the home has none
        const { id } =
            found ??
            (await installations.installation.create({
                scope: home,
                packageId: forgePackage.id,
                name: FORGE_INSTALLATION,
                source: { kind: "distribution" },
            }));

        // follow the forge until it serves its current revision, or the wait runs out
        const followed = await device.open(session, { space: home }, { installation }, opened);
        const watched = Subscription.latest(
            { installed: followed.installation.findFirst({ where: { id } }) },
            AbortSignal.timeout(INSTALL_MILLISECONDS),
        );
        for await (const { installed } of watched) {
            if (installed !== undefined && installation.progress(installed) === "current") {
                return;
            }
        }
        throw new Error(
            `the forge of '@${handle}' did not serve within ${INSTALL_MILLISECONDS} ms`,
        );
    }

    /** Find or create the Stripe connection and its webhook secret, for the operator to rotate. */
    static async #stripe(
        session: Session,
        host: SessionHost,
        space: Identifier<"space">,
        followed: Followed,
    ) {
        // wait for the vault the connections keep their keys in, which installing finance provisions
        const vaults = session.client(vaultPackage, host);
        const parent = await Deployment.#connectionVault(followed);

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

    /** Wait for the vault the connections keep their keys in, once its installation applies. */
    static async #connectionVault(followed: Followed): Promise<Identifier<"vault">> {
        // watch the space's vaults until the connections' one appears, or the wait runs out
        const where = {
            definitionPackageId: connectionPackage.id,
            definitionName: connectionVault.name,
        };
        const watched = Subscription.latest(
            { kept: followed.vault.findFirst({ where }) },
            AbortSignal.timeout(INSTALL_MILLISECONDS),
        );
        for await (const { kept } of watched) {
            if (kept !== undefined) {
                return kept.id;
            }
        }
        throw new Error(
            "the connections' vault did not appear: finance's dependencies did not apply",
        );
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
        // find the plan's product by its name's message
        const { prices, productFeatures, ...fields } = plan;
        const found = products.find((each) => each.name.id === plan.name.id);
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

        // create the missing prices, refusing a changed one, since prices never change
        const priced = await finance.price.findMany({ scope: space, where: { parent } });
        for (const price of Object.values(prices)) {
            const same = priced.find((each) => each.currency === price.currency);
            if (same === undefined) {
                await finance.price.create({ spaceId: space, parent, ...price });
            } else if (same.unitAmount !== price.unitAmount) {
                throw new Error(
                    `price '${price.currency}' of '${plan.name.source}' changed: archive it, then seed again`,
                );
            }
        }

        // create or update the grants
        const granted = await finance.productFeature.findMany({ scope: space, where: { parent } });
        for (const grant of Object.values(productFeatures)) {
            const same = granted.find(
                (each) => each.packageId === grant.packageId && each.feature === grant.feature,
            );
            await (same === undefined
                ? finance.productFeature.create({ spaceId: space, parent, ...grant })
                : finance.productFeature.update({
                      spaceId: space,
                      id: same.id,
                      revision: same.revision,
                      value: grant.value,
                  }));
        }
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

    /** Route a hostname's root alone to an installation's start view, before its other paths. */
    static #startRoute(hostname: string, installed: Identifier<"installation">): RouteInput {
        return {
            hostname,
            path: "/",
            match: "exact",
            installation: { id: installed },
            rules: [{ entry: { kind: "view", view: "start" } }],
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

    /** Route a hostname's every path to one view of an installation. */
    static #viewRoute(
        hostname: string,
        installed: Identifier<"installation">,
        view: string,
    ): RouteInput {
        return {
            hostname,
            path: "/",
            match: "prefix",
            installation: { id: installed },
            rules: [{ entry: { kind: "view", view } }],
        };
    }

    /** Declare the universe, its managed machines under custody. */
    definition(operator: string, custody: Custody): UniverseDefinition {
        // declare each region's managed machine under the key its custody keeps, rating its spaces by the platform's SKUs
        const rates = Object.fromEntries(
            UNIT_SKUS.map((sku) => [sku.meterKey, DeclarationReference.key(sku.reference)]),
        );
        const machines = REGIONS.map((region) => ({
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
            regions: REGIONS.map((region) => ({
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
        value: (region: PlatformRegion) => Value,
    ): Readonly<Record<RegionCode, Value>> {
        return Object.fromEntries(REGIONS.map((region) => [region.code, value(region)]));
    }

    /** Declare the platform's domains, and the hostnames its home's routes serve on. */
    #domains(): Pick<PlatformDefinition, "domains" | "hostnames"> {
        const { domain, domains } = this.universe;

        return {
            domains: [domains.space, domains.machine, domain, domains.site],
            hostnames: [domain, domains.site],
        };
    }
}
