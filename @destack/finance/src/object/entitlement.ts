import type { Decision, FeatureReference } from "@destack/object";
import {
    DURABLE_PUBLICATION,
    EVERY_SCOPE,
    type ObjectQueryInput,
    type RowShape,
    Shape,
} from "@destack/object";
import { space, Space, type SpaceResource, type Tenancy } from "@destack/account/object";
import type { DatabaseConnection, Snapshot, Watch } from "@destack/db/database";
import { type Identifier, present, schema } from "@destack/schema";
import { Scope, replica } from "@destack/sync";
import type { Allowance, EntitlementResource } from "../feature/allowance.ts";
import { FeatureLimit } from "../feature/feature.ts";
import { Allotment, type Resolution } from "./allotment.ts";
import { product } from "./product.ts";
import { productFeature } from "./product-feature.ts";
import { quota } from "./quota.ts";
import { seller } from "./seller.ts";
import { Grant } from "./grant.ts";
import { subscription, subscriptionItem } from "./subscription.ts";

/** A use of an account's plan: a platform resource, a space's tenancy, or a package's feature. */
export type EntitlementUse =
    | { readonly kind: "resource"; readonly resource: Exclude<EntitlementResource, "tenancy"> }
    | { readonly kind: "tenancy"; readonly tenancy: Tenancy }
    | { readonly kind: "feature"; readonly feature: FeatureReference };

/** The condition of a use before the account's plan finishes replicating: not yet known. */
const PENDING: Decision = {
    status: "unknown",
    reason: "Pending",
    message: "waiting for the account's plan",
};

/** An account's plan: what its subscriptions, else each seller's default product, allow it now. */
export class Entitlement {
    /** The account. */
    readonly accountId: Identifier<"account">;
    /** The database replicating the account's plan. */
    readonly #database: DatabaseConnection;
    /** The shape the database follows the plan through: the account's, or every account's. */
    readonly #followed: Shape;

    /** Read an account's plan from a database following it through a shape. */
    constructor(database: DatabaseConnection, accountId: Identifier<"account">, followed: Shape) {
        this.accountId = accountId;
        this.#database = database;
        this.#followed = followed;
    }

    /** Read an account's plan from a database following that account's plan from a scope. */
    static of(
        database: DatabaseConnection,
        accountId: Identifier<"account">,
        source: string,
    ): Entitlement {
        return new Entitlement(database, accountId, Entitlement.shape(accountId, source));
    }

    /** The object types a plan derives from. */
    static readonly objects = [
        seller,
        product,
        productFeature,
        subscription,
        subscriptionItem,
        quota,
    ];

    /** Read the queries of one account's plan rows, or every account's, at a scope. */
    static shape(account: Identifier<"account"> | "every", source: string): Shape {
        return { scope: source, queries: Entitlement.#queries(account) };
    }

    /** Write the queries of the plan rows of one account, or of every account. */
    static #queries(account: Identifier<"account"> | "every"): ObjectQueryInput[] {
        // replicate the sellers' default products and their features
        const catalog = [
            seller.query({ scope: EVERY_SCOPE }),
            product.query({ scope: EVERY_SCOPE, where: { isDefault: true } }),
            productFeature.query({ scope: EVERY_SCOPE }),
        ];

        // replicate the subscriptions, their items and the quotas
        const owned = account === "every" ? {} : { account: { id: account } };
        const isOwned = account === "every" ? {} : { permission: "read" as const };
        const plans = [
            subscription.query({ scope: EVERY_SCOPE, where: owned }),
            // TODO #Performance: select the items by their subscription's account, not by a read check over every item
            subscriptionItem.query({ scope: EVERY_SCOPE, ...isOwned }),
            quota.query({ scope: EVERY_SCOPE, where: owned }),
        ];

        return [...catalog, ...plans];
    }

    /** Follow the plan of the account of each space a database serves, from the universe. */
    static perSpace(): RowShape {
        return Shape.per(space, {
            reads: [Scope.table, replica],
            parameters: async (view) => await Space.primary.read(view),
            where: (served) => ({ id: { in: served } }),
            shape: async (row) => {
                // follow the plan of the space's account
                const account = schema.identifier("account").parse(row.scope);

                return Entitlement.shape(account, Scope.universe.id);
            },
        });
    }

    /** Decide a use of the plan now, pending until the plan replicated. */
    async decide(use: EntitlementUse, now: number): Promise<Decision> {
        // wait while the plan replicates
        if (!(await Shape.isSynced(this.#database, this.#followed, Entitlement.objects))) {
            return PENDING;
        }

        // find what the plan allows of the use
        const resolutions = await this.resolve(this.#database.snapshot(), now);
        const resolved = resolutions.find((each) => Entitlement.#matches(each, use));
        const used = Entitlement.#describe(use);

        // refuse a use no plan grants, and a tenancy the plan leaves out
        const listed = schema
            .array(schema.string())
            .safeParse(resolved?.kind === "static" ? resolved.value : undefined);
        const isUnlisted =
            use.kind === "tenancy" && (!listed.success || !listed.data.includes(use.tenancy));
        if (resolved === undefined || isUnlisted) {
            return {
                status: "false",
                reason: "Unentitled",
                message: `no plan of the account grants ${used}`,
            };
        }
        // refuse a use blocked at its limit
        else if (resolved.kind === "metered" && resolved.state === "blocked") {
            const limit =
                resolved.limit === null ? "its spending limit" : `its limit of ${resolved.limit}`;

            return { status: "false", reason: "Blocked", message: `${used} is at ${limit}` };
        }
        // allow any other use
        else {
            return { status: "true", reason: "Within", message: `${used} within the plan` };
        }
    }

    /** Decide a space's use of each resource, capping its writes over its database limit. */
    async enforce(row: Space, now: number): Promise<Readonly<Record<SpaceResource, Decision>>> {
        // decide each resource's use
        const decide = (resource: SpaceResource) =>
            this.decide({ kind: "resource", resource }, now);
        const decisions = {
            database: await decide("database"),
            bucket: await decide("bucket"),
            compute: await decide("compute"),
            network: await decide("network"),
        };

        // cap the space's scope while its database is exceeded
        const chain = await Scope.chain(this.#database.snapshot(), row.id);
        const link = present(
            chain.find((each) => each.object.id === row.id),
            `the scope of space ${row.id}`,
        );
        const isCapped = decisions.database.status === "false";
        if (link.isCapped !== isCapped) {
            await this.#database.commit((transaction) =>
                Scope.cap(transaction, row.id, isCapped ? now : null),
            );
        }

        return decisions;
    }

    /** Resolve each feature the plan grants now, a metered one at its quota once derived. */
    async resolve(reader: Pick<Snapshot, "read">, now: number): Promise<Resolution[]> {
        // allot the features of each grant, a metered one unused and within until its quota says more
        const allotments: Allotment[] = [];
        for (const grant of await Grant.list(this.accountId, now, reader)) {
            for (const feature of grant.features) {
                const isMetered = feature.kind === "metered";
                allotments.push({
                    packageId: feature.packageId,
                    feature: feature.feature,
                    kind: feature.kind,
                    resource: feature.resource,
                    value: feature.kind === "static" ? feature.value : null,
                    limit:
                        isMetered && feature.value !== null
                            ? FeatureLimit.parse(feature.value)
                            : null,
                    usage: isMetered ? 0 : null,
                    resetAt: null,
                    state: isMetered ? "within" : null,
                    grant: grant.reference,
                    grantedAt: grant.grantedAt,
                    period: grant.period,
                });
            }
        }

        // resolve each feature across its grants, taking a metered one's quota where finance derived it
        const grouped = Map.groupBy(allotments, (allotment) => Entitlement.#key(allotment));
        const rows = await reader
            .read(quota.table)
            .findMany({ where: { account: { id: this.accountId } } });
        const quotas = new Map(rows.map((row) => [Entitlement.#key(row), row]));

        return [...grouped.values()].map((granted): Resolution => {
            const resolved = Allotment.resolve(granted);
            const row = quotas.get(Entitlement.#key(resolved));

            return resolved.kind === "metered" && row !== undefined
                ? {
                      ...resolved,
                      limit: row.limit,
                      usage: row.usage,
                      resetAt: row.resetAt,
                      state: row.state,
                      periodStart: row.periodStart,
                  }
                : resolved;
        });
    }

    /** Watch the rows a decision reads, keyed to the account of a watching row's `scope`. */
    static readonly watches: readonly Watch[] = [
        // decide again once the plan replicated, which an empty plan tells by no row of its own
        ...Shape.watches(DURABLE_PUBLICATION),
        { table: subscription.table, fields: ["status", "accountId"], on: { scope: "accountId" } },
        { table: quota.table, fields: ["state", "limit"], on: { scope: "accountId" } },
        {
            table: product.table,
            where: { isDefault: true },
            fields: ["isDefault", "archivedAt"],
            isListing: true,
        },
        { table: productFeature.table, fields: ["value", "kind", "resource"], isListing: true },
    ];

    /** Key a grant or resolution by its feature. */
    static #key(allowance: Pick<Allowance, "packageId" | "feature">): string {
        return `${allowance.packageId}/${allowance.feature}`;
    }

    /** Report whether a resolved feature serves a use: its resource, its tenancy or itself. */
    static #matches(resolved: Resolution, use: EntitlementUse): boolean {
        // match a resource or a tenancy by the resource the feature allows
        if (use.kind === "resource" || use.kind === "tenancy") {
            return resolved.resource === (use.kind === "resource" ? use.resource : "tenancy");
        }
        // match a feature by package and name
        else {
            return (
                resolved.packageId === use.feature.packageId &&
                resolved.feature === use.feature.name
            );
        }
    }

    /** Describe a use as people read it. */
    static #describe(use: EntitlementUse): string {
        // describe a resource by its name
        if (use.kind === "resource") {
            return use.resource;
        }
        // describe a tenancy
        else if (use.kind === "tenancy") {
            return `${use.tenancy} tenancy`;
        }
        // describe a feature
        else {
            return `feature ${use.feature.name}`;
        }
    }
}
