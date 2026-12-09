import { EventTime } from "@destack/event";
import { principal } from "@destack/access";
import { reading, usage } from "@destack/installation/object";
import type { CursorPage, MethodInput } from "@destack/object";
import type { Crypto } from "@destack/environment";
import { RequestId, Scope } from "@destack/sync";
import { type Identifier, present, schema } from "@destack/schema";

/** Fold a page of a space's readings into its accounts' uses, one per meter, SKU and month. */
export async function foldUsage(
    page: CursorPage,
    crypto: Crypto,
): Promise<
    (MethodInput<typeof usage, "append"> & { readonly accountId: Identifier<"account"> })[]
> {
    // read each reading with the keys and data its kind declares
    const kind = reading.eventKind();
    const spaceId = schema.identifier("space").parse(page.scope);
    const readings = page.events.map((event) => ({
        id: event.id,
        time: EventTime.milliseconds(event.time),
        keys: kind.parseKeys(event.keys),
        data: kind.parseData(event.data),
    }));

    // sum the account's readings of each meter, SKU, installation and month
    const totals = Map.groupBy(readings, ({ time, keys }) =>
        JSON.stringify([
            keys.accountId,
            keys.meter,
            keys.sku,
            keys.installationId,
            monthStart(time),
        ]),
    );
    const uses = await Promise.all(
        [...totals.values()].map(async (summed) => {
            // span the readings' times, a level as its share of the month and an amount as read
            const first = present(summed[0], "a use's first reading");
            const last = present(summed.at(-1), "a use's last reading");
            const { accountId, meter, sku, installationId } = first.keys;
            const times = summed.map((each) => each.time);
            const from = Math.min(...times);
            const value = summed.reduce((total, each) => total + each.keys.value, 0);
            const { level } = last.data;
            const read = summed.map((each) => each.id).toSorted();
            const contents = [accountId, meter, sku, installationId, monthStart(from), ...read];

            return {
                accountId,
                read,
                item: {
                    id: await usage.derive(spaceId, JSON.stringify(contents), crypto),
                    time: EventTime.of(from),
                    meter,
                    sku,
                    space: principal.space.reference(Scope.universe.id, spaceId),
                    machine: null,
                    installation:
                        installationId === null
                            ? null
                            : principal.installation.reference(spaceId, installationId),
                    quantity: level === undefined ? value : value / monthLength(from),
                    level: level ?? null,
                    data: { from, to: Math.max(...times) },
                },
            };
        }),
    );

    // gather each account's uses in one request, keyed by its readings and timed by the claim, which a retry repeats
    return Promise.all(
        [...Map.groupBy(uses, (use) => use.accountId)].map(async ([accountId, accountUses]) => ({
            accountId,
            requestId: await RequestId.derive(
                page.claimedAt,
                JSON.stringify([accountId, ...accountUses.flatMap((use) => use.read).toSorted()]),
                crypto,
            ),
            items: accountUses.map((use) => use.item),
        })),
    );
}

/** Read the start of the UTC month a time falls in, in Unix milliseconds. */
function monthStart(time: number): number {
    const date = new Date(time);

    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth());
}

/** Read the length of the UTC month a time falls in, in milliseconds. */
function monthLength(time: number): number {
    const date = new Date(time);

    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1) - monthStart(time);
}
