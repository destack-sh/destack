import { account } from "@destack/account/object";
import { EventView, type ObjectStore } from "@destack/object/server";
import { present } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { customer, Customer, type Resolution } from "../object/index.ts";
import { usage } from "@destack/installation/object";
import type { Metering } from "./metering.ts";

/** Each customer's quotas, derived again as its usage, subscriptions or defaults change. */
export class CustomerQuota {
    /** The object store deriving as finance's installation. */
    readonly #store: ObjectStore;
    /** The platform's home, storing the customers and their quotas. */
    readonly #home: string;
    /** The metering whose catalogs the quotas derive from. */
    readonly #metering: Metering;

    /** Derive through finance's store in the platform's home, with the metering's catalogs. */
    constructor(store: ObjectStore, home: string, metering: Metering) {
        this.#store = store;
        this.#home = home;
        this.#metering = metering;
    }

    /** Resolve each feature an account's grants allow now, with its metered usage. */
    resolve(scope: string): Promise<Resolution[]> {
        // read the catalogs, replicas and usage series the account's grants read from
        const caller = this.#store.as(customer);
        const releases = this.#metering.reader(this.#store, caller);
        const reader = this.#store.database.snapshot();
        const events = new EventView(usage.eventKind(), { store: this.#store.events });

        return Customer.resolve(
            account.identifier(scope),
            releases,
            reader,
            events,
            this.#store.clock.now(),
        );
    }

    /** Write an account's changed quotas in the home. */
    async derive(scope: string): Promise<void> {
        // derive the account's quota changes
        const accountId = account.identifier(scope);
        const caller = this.#store.as(customer);
        const reader = this.#store.database.snapshot();
        const resolutions = await this.resolve(scope);
        const row = await reader.read(account.table).findFirst({ where: { id: accountId } });
        const { scope: container } = present(row, `the replicated account '${accountId}'`);
        const owner = account.reference(container, accountId);
        const calls = await Customer.derive(owner, resolutions, reader, this.#home);

        // write the changed quotas in the home as finance's installation
        if (calls.length > 0) {
            await this.#store.mutate(
                caller,
                { id: RequestId.create(this.#store.environment), calls },
                { scope: this.#home },
            );
        }
    }
}
