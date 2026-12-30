import { Health } from "@destack/object/server";
import { Identifier, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { MachineError } from "../error/index.ts";
import { type SpaceEntry, type SpacePlacement, SpacePool } from "./pool.ts";

/** Build a placement entry for host activation tests. */
function placementRow(
    space: Identifier<"space">,
    target: Identifier<"machine"> | null = null,
    options?: { readonly status?: SpacePlacement["status"]; readonly servedAt?: number | null },
): SpacePlacement {
    return {
        space: { id: space },
        target: target === null ? null : { id: target },
        status: options?.status ?? "serving",
        servedAt: options?.servedAt === undefined ? 100 : options.servedAt,
    };
}

/** Build a fake space storage that lists some spaces. */
function fakeStorage(stored: readonly Identifier<"space">[]) {
    return { storage: { list: async () => [...stored] } };
}

test("on-demand policy activates only incoming transfers and explicit requests, and evicts idle partitions", async () => {
    // set up a host with on-demand policy and controllable clock
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const placedSpace = Identifier.create("space", environment);
    const incomingSpace = Identifier.create("space", environment);
    const staleSpace = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");

    const started: Identifier<"space">[] = [];
    const closed: Identifier<"space">[] = [];
    const wanted: Identifier<"space">[] = [];
    let now = 1_000;
    let isBusy = false;
    const lostSpace = Identifier.create("space", environment);
    const { storage } = fakeStorage([placedSpace, staleSpace, lostSpace]);
    const destroyed: Identifier<"space">[] = [];
    const unplaced: Identifier<"space">[] = [];

    const host = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: storage.list,
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => {
            // refuse the space that no placement gives
            if (id === lostSpace) {
                throw MachineError.of(
                    "SPACE_UNAVAILABLE",
                    `'${id}' is unavailable: not placed yet`,
                );
            }

            return {
                id,
                start: async () => {
                    started.push(id);
                },
                restartIfRoleChanged: async () => (id === staleSpace ? "leaving" : "primary"),
                isIdle: () => !isBusy,
                close: async () => {
                    closed.push(id);
                },
                destroy: async () => {
                    destroyed.push(id);
                },
            };
        },
        wake: (spaces) => {
            wanted.splice(0, wanted.length, ...spaces);
        },
        prune: async () => {},
        unplaced: (spaces) => {
            unplaced.push(...spaces);
        },
        capture: (error) => {
            throw error;
        },
        now: () => now,
    });

    // schedule the incoming space, destroy the one that left, and leave the one without a placement
    await host.sync([placementRow(placedSpace), placementRow(incomingSpace, machineId)], true);
    expect({ wanted, started, destroyed, unplaced }).toEqual({
        wanted: [incomingSpace],
        started: [staleSpace],
        destroyed: [staleSpace],
        unplaced: [lostSpace],
    });

    // activate incoming and placed spaces explicitly
    await host.activate(incomingSpace);
    await host.activate(placedSpace);
    expect(started).toEqual([staleSpace, incomingSpace, placedSpace]);

    // busy partitions are not evicted even past the idle window
    isBusy = true;
    now = 2_000;
    expect(await host.sweepIdle()).toBe(0);
    expect(closed).toEqual([]);

    // once idle, sweepIdle closes both partitions
    isBusy = false;
    expect(await host.sweepIdle()).toBe(2);
    expect(closed).toEqual([incomingSpace, placedSpace]);
    expect(await host.list()).toEqual([]);
});

test("eager policy activates all stored and placed spaces on sync and never idle-evicts", async () => {
    // set up a host with eager policy
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const spaceA = schema.identifier("space").parse(Identifier.create("space", environment));
    const spaceB = schema.identifier("space").parse(Identifier.create("space", environment));
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");

    const started: Identifier<"space">[] = [];
    const { storage } = fakeStorage([spaceA]);
    const host = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: storage.list,
        policy: { kind: "eager" },
        open: async (id) => {
            return {
                id,
                start: async () => {
                    started.push(id);
                },
                restartIfRoleChanged: async () => "primary",
                isIdle: () => true,
                close: async () => {},
                destroy: async () => {},
            };
        },
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 10_000,
    });

    // sync activates both stored and placed spaces up front
    await host.sync([placementRow(spaceB)], true);
    expect(started).toEqual([spaceA, spaceB]);
    expect(await host.sweepIdle(999_999)).toBe(0);
});

test("waitActive resolves once an asleep space activates or its caller aborts", async () => {
    // set up an on-demand host with an asleep space
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const space = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const { storage } = fakeStorage([]);
    const host = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: storage.list,
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => ({
            id,
            start: async () => {},
            restartIfRoleChanged: async () => "primary",
            isIdle: () => true,
            close: async () => {},
            destroy: async () => {},
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    // aborting a wait resolves without activating the space
    const cancelled = new AbortController();
    const aborted = host.waitActive(space, cancelled.signal);
    cancelled.abort();
    await aborted;
    expect(host.get(space)).toBeUndefined();

    // activating the space wakes a waiter without a second start
    let isAwake = false;
    const waiting = host.waitActive(space).then(() => {
        isAwake = true;
    });
    await Promise.resolve();
    expect(isAwake).toBe(false);
    await host.activate(space);
    await waiting;
    expect(isAwake).toBe(true);
});

test("open an evicted space after it closed", async () => {
    // set up a host whose partitions close once the test lets them
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const space = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    let running = 0;
    let most = 0;
    const closing = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();

    // evict twice concurrently, then activate while close is in flight: activate waits for close and reopens
    let opened = 0;
    let closeCount = 0;
    const secondClosing = Promise.withResolvers<void>();
    const secondClosed = Promise.withResolvers<void>();
    let now = 0;
    const pooled = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: fakeStorage([]).storage.list,
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => {
            opened += 1;
            running += 1;
            most = Math.max(most, running);
            const currentOpen = opened;

            return {
                id,
                start: async () => {},
                restartIfRoleChanged: async () => "primary",
                isIdle: () => true,
                close: async () => {
                    closeCount += 1;
                    if (currentOpen === 1) {
                        closing.resolve();
                        await closed.promise;
                    } else if (currentOpen === 3) {
                        secondClosing.resolve();
                        await secondClosed.promise;
                    }
                    running -= 1;
                },
                destroy: async () => {},
            };
        },
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => now,
    });

    const first = await pooled.activate(space);
    const evicting = [pooled.evict(space), pooled.evict(space)];
    await closing.promise;
    const reopening = pooled.activate(space);
    closed.resolve();
    const [evicted, second] = await Promise.all([Promise.all(evicting), reopening]);
    const trackedAfterEvict = await pooled.get(space);
    const sameActivation = await pooled.activate(space);

    // a later idle sweep closes the reopened space cleanly
    now = 1_000;
    const sweptSecond = await pooled.sweepIdle(now);
    const afterSweep = pooled.get(space);

    // reopen and closeAll against a concurrent activate preserve the new entry
    const third = await pooled.activate(space);
    const closingAll = pooled.closeAll();
    await secondClosing.promise;
    const duringCloseAll = pooled.activate(space);
    secondClosed.resolve();
    await closingAll;
    const afterCloseAll = await duringCloseAll;
    const reopened = await pooled.reopen(space);

    expect({
        evicted,
        isNew: second !== first,
        most,
        isTracked: trackedAfterEvict === second,
        isSameActivation: sameActivation === second,
        sweptSecond,
        afterSweep,
        isAfterCloseAllKept: (await pooled.get(space)) === reopened && afterCloseAll !== third,
        closeCount,
    }).toEqual({
        evicted: [true, false],
        isNew: true,
        most: 1,
        isTracked: true,
        isSameActivation: true,
        sweptSecond: 1,
        afterSweep: undefined,
        isAfterCloseAllKept: true,
        closeCount: 4,
    });
});

test("open a new space once", async () => {
    // create an on-demand pool recording wanted wakes
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const brandNew = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const wantedHistory: Identifier<"space">[][] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: fakeStorage([]).storage.list,
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => ({
            id,
            start: async () => {},
            restartIfRoleChanged: async () => "primary",
            isIdle: () => true,
            close: async () => {},
            destroy: async () => {},
        }),
        wake: (spaces) => {
            wantedHistory.push([...spaces]);
        },
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    // first sync wants the unserved space; after it serves and evicts, later syncs stop wanting it
    await pool.sync([placementRow(brandNew, null, { status: "starting", servedAt: null })], true);
    await pool.activate(brandNew);
    await pool.evict(brandNew, 2_000);
    await pool.sync([placementRow(brandNew, null, { status: "serving", servedAt: 1_000 })], false);

    expect({
        wantedHistory,
        activeAfterSecondSync: pool.entries().length,
    }).toEqual({
        wantedHistory: [[brandNew], []],
        activeAfterSecondSync: 0,
    });
});

test("leave spaces of a replaced server closed", async () => {
    // create an on-demand pool with an empty disk and already-served placements
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const replacedA = Identifier.create("space", environment);
    const replacedB = Identifier.create("space", environment);
    const servingWithoutTimestamp = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const wanted: Identifier<"space">[] = [];
    const opened: Identifier<"space">[] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: fakeStorage([]).storage.list,
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => {
            opened.push(id);

            return {
                id,
                start: async () => {},
                restartIfRoleChanged: async () => "primary",
                isIdle: () => true,
                close: async () => {},
                destroy: async () => {},
            };
        },
        wake: (spaces) => {
            wanted.push(...spaces);
        },
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    // sync leaves every served space closed and schedules zero wakes
    await pool.sync(
        [
            placementRow(replacedA, null, { status: "serving", servedAt: 100 }),
            placementRow(replacedB, null, { status: "starting", servedAt: 100 }),
            placementRow(servingWithoutTimestamp, null, { status: "serving", servedAt: null }),
        ],
        true,
    );

    expect({ wanted, opened, active: pool.entries().length }).toEqual({
        wanted: [],
        opened: [],
        active: 0,
    });
});

test("close a deleted space beside a hanging opening", async () => {
    // set up a pool with one hung opening and one already-started space that gets deleted
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const hung = Identifier.create("space", environment);
    const doomed = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    let isDoomedDeleted = false;
    const destroyed: Identifier<"space">[] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: fakeStorage([]).storage.list,
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => {
            if (id === hung) {
                return await new Promise<SpaceEntry>(() => {});
            }

            return {
                id,
                start: async () => {},
                restartIfRoleChanged: async () => (isDoomedDeleted ? "leaving" : "primary"),
                isIdle: () => true,
                close: async () => {},
                destroy: async () => {
                    destroyed.push(id);
                },
            };
        },
        wake: () => {},
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    // start doomed, start a hung activation, then delete doomed and sync
    await pool.activate(doomed);
    void pool.activate(hung);
    isDoomedDeleted = true;
    await pool.sync([placementRow(hung, null, { status: "starting", servedAt: null })], false);

    expect({ destroyed, hasDoomed: pool.get(doomed) !== undefined }).toEqual({
        destroyed: [doomed],
        hasDoomed: false,
    });
});

test("refuse an opening after a drain", async () => {
    // start a space, begin evicting it, queue an activate behind the close, then drain before close finishes
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const space = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const closing = Promise.withResolvers<void>();
    const finishClose = Promise.withResolvers<void>();
    let openCount = 0;
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: fakeStorage([]).storage.list,
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => {
            openCount += 1;

            return {
                id,
                start: async () => {},
                restartIfRoleChanged: async () => "primary",
                isIdle: () => true,
                close: async () => {
                    closing.resolve();
                    await finishClose.promise;
                },
                destroy: async () => {},
            };
        },
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    await pool.activate(space);
    const evicting = pool.evict(space);
    await closing.promise;
    const queued = pool.activate(space);
    health.set("draining", "machine is draining");
    finishClose.resolve();
    await evicting;

    let error: unknown;
    try {
        await queued;
    } catch (caught) {
        error = caught;
    }
    expect({
        openCount,
        isRefused: error !== undefined,
        isActive: pool.get(space) !== undefined,
    }).toEqual({
        openCount: 1,
        isRefused: true,
        isActive: false,
    });
});
