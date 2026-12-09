import { DeclarationReference } from "@destack/package/declare";
import { EventTime } from "@destack/event";
import { reading } from "@destack/installation/object";
import { computeUsage, databaseUsage } from "@destack/telemetry/meter";
import { Identifier, Ordinal } from "@destack/schema";
import { TestSpace } from "../test/space.ts";
import { expect, test } from "@destack/test";
import { Traffic } from "../gateway/traffic.ts";
import { MeterReader } from "./reader.ts";
import type { Measurement } from "./measurement.ts";

/** Order readings by time, then by meter, as the log orders one time's readings by id. */
function byTime(left: Logged, right: Logged): number {
    return (
        left.time - right.time || Ordinal.compare(String(left.keys.meter), String(right.keys.meter))
    );
}

/** A logged reading as the test compares it. */
interface Logged {
    /** When the reading's interval ended. */
    readonly time: number;
    /** The reading's keys, with its meter. */
    readonly keys: { readonly meter: unknown };
}

/** The milliseconds in a minute, the space's reading interval. */
const MINUTE = 60_000;

/** The start of January 2026, the month the meter's scenario measures in. */
const METER_START = Date.UTC(2026, 0, 1);

/** The space of the meter's scenario, from its month's start. */
const METER_OPTIONS = { start: METER_START };

/** Wait for traffic that never comes, until the signal aborts. */
function quiet(signal: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => resolve(), { once: true });

    return promise;
}

/** The start of the month after the scenario's, which an idle space crosses. */
const FEBRUARY_START = Date.UTC(2026, 1, 1);

/** The SKU rating database storage per GB-month, by declaration key. */
const DATABASE_SKU = "package-019f5530-8000-7000-8000-000000000402/test.database.storage";

/** The SKU rating memory per GB-second, by declaration key. */
const MEMORY_SKU = "package-019f5530-8000-7000-8000-000000000402/test.memory";

/** The SKU rating each meter on the test's machine, by the meter's key. */
const SKUS = new Map([
    [databaseUsage.key({}), DATABASE_SKU],
    [computeUsage.key({}), MEMORY_SKU],
]);

test("read use each round", async () => {
    // serve a space, in a world the scenario moves
    const fixture = await TestSpace.open(METER_OPTIONS);
    const world = fixture.environment;
    await fixture.serve();
    const store = await fixture.store();
    const { events } = store;
    const spaceId = fixture.id;
    const accountId = fixture.account;
    const notes = Identifier.create("installation", world);

    // measure, fail once, measure again, then measure after a restart
    const rounds: (readonly Measurement[] | Error)[] = [
        [
            {
                meter: databaseUsage,
                attributes: {},
                scope: spaceId,
                installation: null,
                value: 2_000_000_000,
            },
            {
                meter: computeUsage,
                attributes: {},
                scope: spaceId,
                installation: notes,
                value: 100,
            },
        ],
        [],
        new Error("the machine's records are unreachable"),
        [{ meter: computeUsage, attributes: {}, scope: spaceId, installation: notes, value: 50 }],
        [
            {
                meter: databaseUsage,
                attributes: {},
                scope: spaceId,
                installation: null,
                value: 1_000_000_000,
            },
        ],
    ];
    const measured: [number, number][] = [];
    const options = {
        space: spaceId,
        rates: SKUS,
        account: async () => accountId,
        traffic: quiet,
        measure: async (from: number, to: number) => {
            measured.push([from, to]);
            const round = rounds.shift() ?? [];
            if (round instanceof Error) {
                throw round;
            }

            return round;
        },
    };

    // read twice, fail, read from the latest reading, then after a restart
    const meters = new MeterReader(store, options);
    await meters.read();
    await fixture.simulation.run(METER_START + 2 * MINUTE);
    await meters.read();
    await fixture.simulation.run(METER_START + 3 * MINUTE);
    const failed = await meters.read().then(
        () => "measured",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await fixture.simulation.run(METER_START + 4 * MINUTE);
    await meters.read();
    await fixture.simulation.run(METER_START + 5 * MINUTE);
    await new MeterReader(store, options).read();

    // record each reading once, a level as constant over its interval
    const read = async (
        meter: typeof computeUsage,
        sku: string,
        installation: string | null,
        to: number,
        value: number,
        level: number | null,
    ) => {
        const key = DeclarationReference.key(meter.reference);

        return {
            id: await reading.derive(
                spaceId,
                JSON.stringify([key, installation, to]),
                world.crypto,
            ),
            time: EventTime.of(to),
            keys: {
                meter: key,
                installationId: installation,
                sku,
                accountScope: fixture.owner.id,
                accountId,
                value,
            },
            data: level === null ? {} : { level },
        };
    };
    const { events: logged } = await events.query(
        reading.eventKind(),
        { scopes: [spaceId] },
        { order: "ascending" },
    );
    expect({
        measured,
        failed,
        logged: logged
            .map(({ id, time, keys, data }) => ({ id, time, keys, data }))
            .toSorted(byTime),
    }).toEqual({
        measured: [
            [METER_START, METER_START],
            [METER_START, METER_START + 2 * MINUTE],
            [METER_START, METER_START + 3 * MINUTE],
            [METER_START, METER_START + 4 * MINUTE],
            [METER_START + 4 * MINUTE, METER_START + 5 * MINUTE],
        ],
        failed: "the machine's records are unreachable",
        logged: [
            await read(databaseUsage, DATABASE_SKU, null, METER_START, 0, 2e9),
            await read(computeUsage, MEMORY_SKU, notes, METER_START, 100, null),
            await read(computeUsage, MEMORY_SKU, notes, METER_START + 4 * MINUTE, 50, null),
            await read(
                databaseUsage,
                DATABASE_SKU,
                null,
                METER_START + 5 * MINUTE,
                1e9 * MINUTE,
                1e9,
            ),
        ].toSorted(byTime),
    });
});

test("read use after idling", async () => {
    // serve a space, read once, then follow its activity
    const fixture = await TestSpace.open(METER_OPTIONS);
    const world = fixture.environment;
    await fixture.serve();
    const store = await fixture.store();
    const spaceId = fixture.id;
    const traffic = new Traffic();
    const measured: [number, number][] = [];
    const meters = new MeterReader(store, {
        space: spaceId,
        rates: SKUS,
        account: async () => fixture.account,
        traffic: (signal) => traffic.next(signal),
        measure: async (from, to) => {
            measured.push([from, to]);

            return [
                {
                    meter: databaseUsage,
                    attributes: {},
                    scope: spaceId,
                    installation: null,
                    value: 1_000_000_000,
                },
            ];
        },
    });
    await meters.read();
    const stopping = new AbortController();
    const following = meters.follow({
        key: "meters",
        signal: stopping.signal,
        changed: async () => undefined,
        synced: () => undefined,
        after: [],
    });

    // idle into the next month, then serve a request and let a minute pass
    await fixture.simulation.jump(FEBRUARY_START + MINUTE);
    const idle = measured.length;
    traffic.countRequest(spaceId, Identifier.create("installation", world));
    await fixture.simulation.run(FEBRUARY_START + 3 * MINUTE);
    stopping.abort();
    await following;

    // read once more, splitting the level's interval at February's start
    const { events: logged } = await store.events.query(
        reading.eventKind(),
        { scopes: [spaceId] },
        { order: "ascending" },
    );
    expect({
        idle,
        measured,
        logged: logged.map(({ time, keys }) => [EventTime.milliseconds(time), keys.value]),
    }).toEqual({
        idle: 1,
        measured: [
            [METER_START, METER_START],
            [METER_START, FEBRUARY_START + 2 * MINUTE],
        ],
        logged: [
            [METER_START, 0],
            [FEBRUARY_START, 1e9 * (FEBRUARY_START - METER_START)],
            [FEBRUARY_START + 2 * MINUTE, 1e9 * 2 * MINUTE],
        ],
    });
});
