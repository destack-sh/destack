import { DeclarationReference } from "@destack/package/declare";
import { LATEST_CHANNEL } from "@destack/object";
import type { StackPlan } from "@destack/object/server";
import type { Call } from "@destack/sync";
import { claim } from "@destack/account/object";
import { AccessContext } from "@destack/access";
import type { MethodContext } from "@destack/object";
import type { PackageId } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { type Identifier, present } from "@destack/schema";
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { channel, packageObject, release } from "@destack/registry/object";
import { ReleaseReader } from "../release/reader.ts";
import { type Publisher, Usage } from "../object/index.ts";
import { Rating } from "./rating.ts";

/** The rating of each paying account's usage against the packages' current releases. */
export class Metering {
    /** Open a package's published build by its manifest's digest. */
    readonly #open: (packageId: PackageId, release: string) => Promise<BuildReader>;
    /** The instruments capturing the uses their declarations or terms refuse. */
    readonly #instruments: TelemetryScope;

    /** The declarations of each release read so far, by package and version. */
    readonly #released = new Map<string, Awaited<ReturnType<typeof ReleaseReader.read>>>();

    /** Meter usage against the packages' current builds. */
    constructor(
        open: (packageId: PackageId, release: string) => Promise<BuildReader>,
        telemetry: Environment["telemetry"],
    ) {
        // store the builds, capturing on the telemetry
        this.#open = open;
        this.#instruments = TelemetryScope.of(import.meta.destack.package, telemetry);
    }

    /** Find the account selling each handle's packages, its holder's payer at the universe. */
    publisher(context: Pick<MethodContext, "query" | "self">): Publisher {
        return async (handle) =>
            (await context.query(context.self, claim.call("holder", { handle })))?.payer ?? null;
    }

    /** Defer a declaration until the registry here resolves a package's latest release. */
    async requirePublished(plan: StackPlan, packageId: string): Promise<void> {
        // defer while the registry serves no release of the package, rethrowing other failures
        const waiting = `${packageId} waits for its first release`;
        const latest = {
            parent: { id: packageObject.identifier(packageId) },
            name: LATEST_CHANNEL,
        };
        const { items } = await plan.query(
            channel.call("list", { ...channel.in(plan.stack.scope), where: latest }),
        );
        if (items.length === 0) {
            plan.wait(waiting, channel, latest);
        }
    }

    /** Read the packages' latest releases for one call, parsing each release once. */
    reader(
        source: Pick<MethodContext, "query">,
        caller: AccessContext,
        scope: string,
    ): ReleaseReader {
        return new ReleaseReader(async (packageId) => {
            // read the version of the release the package's latest channel points at
            const where = { parent: { id: packageId }, name: LATEST_CHANNEL };
            const { items } = await source.query(
                caller,
                channel.call("list", { ...channel.in(scope), where }),
            );
            const latest = present(items[0], `the latest release of '${packageId}'`);
            const { version } = await source.query(
                caller,
                release.call("get", { ...release.in(scope), id: latest.release.id }),
            );

            // read the declarations of the release's build the first time
            const key = `${packageId}@${version}`;
            const declared =
                this.#released.get(key) ??
                (await ReleaseReader.read(await this.#open(packageId, version)));
            this.#released.set(key, declared);

            return declared;
        });
    }

    /** Rate a page of a paying account's usage in commit order, reporting uses that never rate. */
    async rate(
        payer: Identifier<"account">,
        page: readonly Usage[],
        context: MethodContext,
    ): Promise<void> {
        // keep the page's uses their declarations accept, reporting the ones they refuse
        const releases = this.reader(context, context.self, context.scope);
        const events = Usage.series(context);
        const accepted: Usage[] = [];
        for (const used of page) {
            if (await this.#accepts(used, releases)) {
                accepted.push(used);
            }
        }

        // rate the uses of SKUs into their lines, reporting the ones their terms refuse
        const rating = await Rating.open(payer, releases, this.publisher(context), context);
        const sold = accepted.filter((used) => used.keys.sku !== null);
        for (const refused of await rating.rateSkus(sold)) {
            this.#instruments.captureException(refused);
        }

        // rate the period's usage of each seller meter used into its metered prices, in one write
        const metered = new Set(
            accepted.filter((used) => used.keys.sku === null).map((used) => used.keys.meter),
        );
        const rated: Call[] = [];
        for (const key of metered) {
            const reference = DeclarationReference.ofKey(key);
            const meter = await releases.meter(reference);
            rated.push(
                ...(await rating.rateMeter(meter, (period) =>
                    Usage.read(payer, meter, period, context.now, events),
                )),
            );
        }
        if (rated.length > 0) {
            await context.mutate(context.self, rated);
        }
    }

    /** Report whether a use's declarations accept it, reporting one they refuse. */
    async #accepts(used: Usage, releases: ReleaseReader): Promise<boolean> {
        try {
            await Usage.require(used, releases);

            return true;
        } catch (error) {
            // report a use that never passes, and retry the page for one that may
            this.#instruments.captureException(Usage.refusal(error));

            return false;
        }
    }
}
