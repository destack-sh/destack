import { DeclarationReference } from "@destack/package/declare";
import { Claim, LATEST_CHANNEL, PackageMount } from "@destack/object";
import { Account, claim } from "@destack/account/object";
import type { Call } from "@destack/sync";
import type { MethodContext } from "@destack/object";
import type { AccessContext } from "@destack/access";
import { ObjectCollection } from "@destack/object/client";
import type { ServerContext } from "@destack/object/workload";
import { RemoteBuildStore } from "@destack/build/store";
import { type Identifier, present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { packageObject, Release } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { ReleaseReader } from "../release/reader.ts";
import { type Publisher, Usage } from "../object/index.ts";
import { Rating } from "./rating.ts";

/** The rating of each paying account's usage against the packages' current releases. */
export class Metering {
    /** The server finance runs in: its egress and environment. */
    readonly #server: Pick<ServerContext, "at" | "environment">;
    /** The instruments capturing the uses their declarations or terms refuse. */
    readonly #instruments: TelemetryScope;

    /** The declarations of each release read so far, by package and version. */
    readonly #released = new Map<string, Awaited<ReturnType<typeof ReleaseReader.read>>>();

    /** Meter usage against the packages' current builds, read at each publisher's forge. */
    constructor(server: Pick<ServerContext, "at" | "environment">) {
        // keep the server, capturing on its telemetry
        this.#server = server;
        this.#instruments = TelemetryScope.of(
            import.meta.destack.package,
            server.environment.telemetry,
        );
    }

    /** Find the account selling each handle's packages, its holder's payer at the universe. */
    publisher(context: Pick<MethodContext, "query" | "self">): Publisher {
        return async (handle) =>
            (await context.query(context.self, claim.call("holder", { handle })))?.payer ?? null;
    }

    /** Read the packages' latest releases at their publishers' forges, each parsed once. */
    reader(source: Pick<MethodContext, "query">, caller: AccessContext): ReleaseReader {
        return new ReleaseReader(async (packageId) => {
            // find the home of the package's publisher, whose forge serves its releases
            // NOTE #Performance: each reader asks the universe and the forge again per package
            const name = Claim.key(packageObject, "id", [packageId]);
            const held = await source.query(caller, claim.call("owner", name));
            const home = Account.home(present(held, `the publisher of '${packageId}'`).owner);

            // read the release its latest channel points at
            const { at, environment } = this.#server;
            const remote = at(home);
            const forge = {
                ...remote,
                url: `${remote.url}${PackageMount.path(registryPackage.id)}`,
            };
            const registry = ObjectCollection.http(registryPackage, forge, environment);
            const latest = await Release.find(registry, home, packageId, {
                kind: "channel",
                channel: LATEST_CHANNEL,
            });

            // read the declarations of the release's build the first time
            const key = `${packageId}@${latest.version}`;
            const builds = `${forge.url}${registryPackage.mounts.builds.path}`;
            const declared =
                this.#released.get(key) ??
                (await ReleaseReader.read(
                    await RemoteBuildStore.open(
                        builds,
                        forge.fetch,
                        latest.image,
                        environment.crypto,
                    ),
                ));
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
        const releases = this.reader(context, context.self);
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
