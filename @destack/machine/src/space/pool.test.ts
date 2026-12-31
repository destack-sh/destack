import { defineDatabase } from "@destack/db";
import { waitAborted } from "@destack/environment";
import { TestDatabase } from "@destack/db/test";
import { Health } from "@destack/object/server";
import { Identifier, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { testSimulation } from "@destack/test/world";
import { MachineError } from "../error/index.ts";
import { MachineAlarm } from "../machine/alarm.ts";
import { type SpaceEntry, type SpacePlacement, SpacePool, type SpacePoolAlarm } from "./pool.ts";

/** Idle deletion watch for mock SpaceEntry objects. */
const idleWatch: SpaceEntry["watchDeletion"] = async (_onChange, signal) => {
    await waitAborted(signal);
};

/** Build a test alarm stub from partial overrides. */
function testAlarm(overrides: Partial<SpacePoolAlarm> = {}): SpacePoolAlarm {
    return {
        sync: () => {},
        drop: () => {},
        retry: () => {},
        evicted: () => {},
        ...overrides,
    };
}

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
                    "PLACEMENT_UNAVAILABLE",
                    `'${id}' is unavailable: not placed yet`,
                );
            }

            return {
                id,
                watchDeletion: idleWatch,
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
        alarm: testAlarm({
            sync: (spaces) => {
                wanted.splice(0, wanted.length, ...spaces);
            },
            drop: (spaceId) => {
                const index = wanted.indexOf(spaceId);
                if (index >= 0) {
                    wanted.splice(index, 1);
                }
            },
        }),
        prune: async () => {},
        unplaced: (spaces) => {
            unplaced.push(...spaces);
        },
        capture: (error) => {
            throw error;
        },
        now: () => now,
    });

    // schedule incoming and unplaced stored spaces without blocking sync
    await host.sync([placementRow(placedSpace), placementRow(incomingSpace, machineId)], true);
    expect({ wanted, started, destroyed, unplaced }).toEqual({
        wanted: [incomingSpace, staleSpace, lostSpace],
        started: [],
        destroyed: [],
        unplaced: [],
    });

    // waking staleSpace destroys it, waking lostSpace reports it unplaced once and drops it from wanted
    await host.activate(staleSpace);
    await host.activate(lostSpace).catch(() => {});
    await Promise.resolve();
    expect({ started, destroyed, unplaced, wanted }).toEqual({
        started: [staleSpace],
        destroyed: [staleSpace],
        unplaced: [lostSpace],
        wanted: [incomingSpace],
    });

    // activate incoming and placed spaces explicitly
    await host.activate(incomingSpace);
    await host.activate(placedSpace);
    expect(started).toEqual([staleSpace, incomingSpace, placedSpace]);

    // busy partitions are not evicted even past the idle window
    isBusy = true;
    now = 2_000;
    expect(await host.evictIdle()).toBe(0);
    expect(closed).toEqual([]);

    // once idle, evictIdle closes both partitions
    isBusy = false;
    expect(await host.evictIdle()).toBe(2);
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
                watchDeletion: idleWatch,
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
    expect(await host.evictIdle(999_999)).toBe(0);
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
            watchDeletion: idleWatch,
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
                watchDeletion: idleWatch,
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
    const sweptSecond = await pooled.evictIdle(now);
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
            watchDeletion: idleWatch,
            start: async () => {},
            restartIfRoleChanged: async () => "primary",
            isIdle: () => true,
            close: async () => {},
            destroy: async () => {},
        }),
        alarm: testAlarm({
            sync: (spaces) => {
                wantedHistory.push([...spaces]);
            },
        }),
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
                watchDeletion: idleWatch,
                start: async () => {},
                restartIfRoleChanged: async () => "primary",
                isIdle: () => true,
                close: async () => {},
                destroy: async () => {},
            };
        },
        alarm: testAlarm({
            sync: (spaces) => {
                wanted.push(...spaces);
            },
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    // sync leaves serving spaces closed and schedules starting spaces for gradual wake
    await pool.sync(
        [
            placementRow(replacedA, null, { status: "serving", servedAt: 100 }),
            placementRow(replacedB, null, { status: "starting", servedAt: 100 }),
            placementRow(servingWithoutTimestamp, null, { status: "serving", servedAt: null }),
        ],
        true,
    );

    expect({ wanted, opened, active: pool.entries().length }).toEqual({
        wanted: [replacedB],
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
                watchDeletion: idleWatch,
                start: async () => {},
                restartIfRoleChanged: async () => (isDoomedDeleted ? "leaving" : "primary"),
                isIdle: () => true,
                close: async () => {},
                destroy: async () => {
                    destroyed.push(id);
                },
            };
        },
        alarm: testAlarm(),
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
                watchDeletion: idleWatch,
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

test("destroy a cancelled target after its opening failed", async () => {
    // target opens while moving, fails after cancel leaves its files on disk, then sync schedules cleanup
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const space = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const stored = new Set<Identifier<"space">>();
    const wanted: Identifier<"space">[] = [];
    const destroyed: Identifier<"space">[] = [];
    let isFirstOpen = true;
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: async () => [...stored],
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => {
            stored.add(id);
            if (isFirstOpen) {
                isFirstOpen = false;
                throw new Error("source disconnected");
            }

            return {
                id,
                watchDeletion: idleWatch,
                start: async () => {},
                restartIfRoleChanged: async () => "leaving",
                isIdle: () => true,
                close: async () => {},
                destroy: async () => {
                    stored.delete(id);
                    destroyed.push(id);
                },
            };
        },
        alarm: testAlarm({
            sync: (spaces) => {
                wanted.splice(0, wanted.length, ...spaces);
            },
            drop: (spaceId) => {
                const index = wanted.indexOf(spaceId);
                if (index >= 0) {
                    wanted.splice(index, 1);
                }
            },
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    // first open writes partial files and fails; cancel sync sees stored files with no placement and queues cleanup
    await pool.activate(space).catch(() => {});
    await pool.sync([], false);
    const wantedAfterCancel = [...wanted];

    // alarm wakes the unplaced space, which reconciles to leaving and destroys itself
    await pool.activate(space);
    await environment.clock.sleep(1);
    expect({
        wantedAfterCancel,
        destroyed,
        remaining: [...stored],
        wantedAfterDestroy: [...wanted],
    }).toEqual({
        wantedAfterCancel: [space],
        destroyed: [space],
        remaining: [],
        wantedAfterDestroy: [],
    });
});

test("destroy a cancelled target opened on demand", async () => {
    // a space with no placement opened on demand reconciles after start and destroys itself
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const space = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const destroyed: Identifier<"space">[] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: async () => [],
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => ({
            id,
            watchDeletion: idleWatch,
            start: async () => {},
            restartIfRoleChanged: async () => "leaving",
            isIdle: () => true,
            close: async () => {},
            destroy: async () => {
                destroyed.push(id);
            },
        }),
        alarm: testAlarm(),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    await pool.sync([], false);
    await pool.activate(space);
    await Promise.resolve();
    expect({ destroyed, isActive: pool.get(space) !== undefined }).toEqual({
        destroyed: [space],
        isActive: false,
    });
});

test("close spaces beside a hanging opening", async () => {
    // start one healthy space and one hanging opening, then call closeAll: the healthy space closes immediately
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const healthy = Identifier.create("space", environment);
    const hanging = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const closed: Identifier<"space">[] = [];
    const healthyClosed = Promise.withResolvers<void>();
    const releaseHanging = Promise.withResolvers<SpaceEntry>();
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: async () => [],
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => {
            if (id === hanging) {
                return await releaseHanging.promise;
            }

            return {
                id,
                watchDeletion: idleWatch,
                start: async () => {},
                restartIfRoleChanged: async () => "primary",
                isIdle: () => true,
                close: async () => {
                    closed.push(id);
                    healthyClosed.resolve();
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

    await pool.activate(healthy);
    void pool.activate(hanging);
    const closingAll = pool.closeAll();
    await healthyClosed.promise;
    expect(closed).toEqual([healthy]);

    // release hanging so closeAll settles cleanly
    releaseHanging.reject(new Error("aborted"));
    await closingAll;
});

test("close all while a post-start reconcile waits for the role", async () => {
    // hold restartIfRoleChanged open while closeAll closes the entry
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const space = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const roleRequested = Promise.withResolvers<void>();
    const finishRole = Promise.withResolvers<"primary" | "standby" | "leaving">();
    let closed = 0;
    let destroyed = 0;
    const captured: unknown[] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: async () => [],
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => ({
            id,
            watchDeletion: idleWatch,
            start: async () => {},
            restartIfRoleChanged: async () => {
                roleRequested.resolve();

                return await finishRole.promise;
            },
            isIdle: () => true,
            close: async () => {
                closed += 1;
            },
            destroy: async () => {
                destroyed += 1;
            },
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            captured.push(error);
        },
        now: () => 1_000,
    });

    await pool.activate(space);
    await roleRequested.promise;
    await pool.closeAll();
    finishRole.resolve("leaving");
    await environment.clock.sleep(1);

    expect({ closed, destroyed, captured }).toEqual({ closed: 1, destroyed: 0, captured: [] });
});

test("retry destroying an unplaced space after destroy fails", async () => {
    // fail destroy once and verify evicted notifies the scheduler to retry
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const space = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    let destroyAttempts = 0;
    const retried: Identifier<"space">[] = [];
    const captured: unknown[] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: async () => [],
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => ({
            id,
            watchDeletion: idleWatch,
            start: async () => {},
            restartIfRoleChanged: async () => "leaving",
            isIdle: () => true,
            close: async () => {},
            destroy: async () => {
                destroyAttempts += 1;
                if (destroyAttempts === 1) {
                    throw new Error("disk busy");
                }
            },
        }),
        alarm: testAlarm({
            retry: (id) => {
                retried.push(id);
            },
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            captured.push(error);
        },
        now: () => 1_000,
    });

    await pool.activate(space);
    await environment.clock.sleep(1);
    expect({ destroyAttempts, retried, captured: captured.length }).toEqual({
        destroyAttempts: 1,
        retried: [space],
        captured: 1,
    });

    // retry succeeds cleanly
    await pool.activate(space);
    await environment.clock.sleep(1);
    expect({ destroyAttempts, retried, captured: captured.length }).toEqual({
        destroyAttempts: 2,
        retried: [space],
        captured: 1,
    });
});

test("report nothing for an unplaced space request", async () => {
    // open throws PLACEMENT_UNAVAILABLE as SpaceSource.of does when a space is not placed here
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const space = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const captured: unknown[] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        policy: { kind: "on-demand", idleMilliseconds: 60_000 },
        list: async () => [],
        open: async (id) => {
            throw MachineError.of(
                "PLACEMENT_UNAVAILABLE",
                `space '${id}' is unavailable: not placed on this machine`,
            );
        },
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            captured.push(error);
        },
        now: () => 1_000,
    });

    await expect(pool.activate(space)).rejects.toThrow("not placed on this machine");
    expect(captured).toEqual([]);
});

test("evict oldest idle space when exceeding maxActive", async () => {
    // configure an on-demand pool with maxActive = 2 and track closed spaces
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const s1 = Identifier.create("space", environment);
    const s2 = Identifier.create("space", environment);
    const s3 = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    let now = 1_000;
    const closed: Identifier<"space">[] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        policy: { kind: "on-demand", idleMilliseconds: 60_000, maxActive: 2 },
        list: async () => [],
        open: async (id) => ({
            id,
            watchDeletion: idleWatch,
            start: async () => {},
            restartIfRoleChanged: async () => "primary",
            isIdle: () => true,
            close: async () => {
                closed.push(id);
            },
            destroy: async () => {},
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: () => {},
        now: () => now,
    });

    // opening 3 spaces past maxActive = 2 evicts the oldest idle space (s1)
    await pool.activate(s1);
    now = 2_000;
    await pool.activate(s2);
    now = 3_000;
    await pool.activate(s3);
    await pool.evictOverflow();

    expect({
        active: pool.entries().map(([id]) => id),
        closed,
    }).toEqual({
        active: [s2, s3],
        closed: [s1],
    });
});

test("wake 30 replaced sleeping spaces at most 8 at a time and record every alarm", async () => {
    // set up a real machine database, MachineAlarm, and SpacePool with 30 replaced spaces
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const machineId = Identifier.create("machine", environment);
    const opened = await TestDatabase.create(
        defineDatabase({ name: "pool-alarm-test", tables: [MachineAlarm.table] }),
        { environment, isMigrated: true },
    );
    const database = opened.database;
    onTestFinished(() => opened.close());
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    const spaces = Array.from({ length: 30 }, () => Identifier.create("space", environment));

    // track concurrent wakes and record each space's alarm into MachineAlarm on open
    let inFlight = 0;
    let maxConcurrent = 0;
    let completed = 0;
    const allDone = Promise.withResolvers<void>();
    const alarm = new MachineAlarm({
        database,
        environment,
        wake: async (spaceId) => {
            await pool.activate(spaceId);
        },
        capture: (error) => {
            throw error;
        },
    });
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        policy: { kind: "on-demand", idleMilliseconds: 60_000 },
        list: async () => [],
        open: async (id) => {
            inFlight += 1;
            maxConcurrent = Math.max(maxConcurrent, inFlight);
            await environment.clock.sleep(10);
            await alarm.set(id, 9_999_999_999_999);
            inFlight -= 1;
            completed += 1;
            if (completed === spaces.length) {
                allDone.resolve();
            }

            return {
                id,
                watchDeletion: idleWatch,
                start: async () => {},
                restartIfRoleChanged: async () => "primary",
                isIdle: () => true,
                close: async () => {},
                destroy: async () => {},
            };
        },
        alarm,
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => environment.clock.now(),
    });

    // sync 30 replaced spaces (status: "starting", servedAt: 100) and start the alarm loop
    alarm.start();
    onTestFinished(() => alarm.stop());
    await pool.sync(
        spaces.map((id) => placementRow(id, null, { status: "starting", servedAt: 100 })),
        false,
    );
    await simulation.wait(allDone.promise);

    // verify concurrency stayed <= 8 and every replaced space registered its alarm in the new table
    const recorded = await database.select().from(MachineAlarm.table);
    expect({
        completed,
        maxConcurrentWithinBound: maxConcurrent <= 8 && maxConcurrent > 1,
        recordedCount: recorded.length,
    }).toEqual({
        completed: 30,
        maxConcurrentWithinBound: true,
        recordedCount: 30,
    });
});

test("close entry before retry when destroy fails", async () => {
    // set up a pool whose first destroy throws while tracking open instances
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const spaceId = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    let openCount = 0;
    let maxOpen = 0;
    let destroyAttempts = 0;
    const retried: Identifier<"space">[] = [];
    const captured: unknown[] = [];
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        policy: { kind: "on-demand", idleMilliseconds: 60_000 },
        list: async () => [spaceId],
        open: async (id) => {
            openCount += 1;
            maxOpen = Math.max(maxOpen, openCount);
            let isClosed = false;
            const release = () => {
                if (!isClosed) {
                    isClosed = true;
                    openCount -= 1;
                }
            };

            return {
                id,
                watchDeletion: idleWatch,
                start: async () => {},
                restartIfRoleChanged: async () => "leaving",
                isIdle: () => true,
                close: async () => {
                    release();
                },
                destroy: async () => {
                    destroyAttempts += 1;
                    if (destroyAttempts === 1) {
                        throw new Error("simulated destroy failure");
                    }
                    release();
                },
            };
        },
        alarm: testAlarm({
            retry: (id) => {
                retried.push(id);
            },
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            captured.push(error);
        },
        now: () => 1_000,
    });

    // first destroy fails, closes entry cleanly, and schedules retry; second succeeds with <= 1 open
    await pool.activate(spaceId);
    await pool.sync([], false);
    const openAfterFailure = openCount;
    await pool.activate(spaceId);
    await pool.sync([], false);

    expect({
        destroyAttempts,
        openAfterFailure,
        openAfterSuccess: openCount,
        maxOpen,
        retriedCount: retried.length,
        capturedCount: captured.length,
    }).toEqual({
        destroyAttempts: 2,
        openAfterFailure: 0,
        openAfterSuccess: 0,
        maxOpen: 1,
        retriedCount: 1,
        capturedCount: 1,
    });
});

test("reconcile an unplaced space on deletion", async () => {
    // open a space, drop its placement, then signal local deletion through watchDeletion
    const environment = testHost();
    const machineId = Identifier.create("machine", environment);
    const spaceId = Identifier.create("space", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    let role: "primary" | "unplaced" | "leaving" = "primary";
    let destroyed = 0;
    let triggerDeletion: (() => Promise<void>) | undefined;
    let isWatchAborted = false;
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        policy: { kind: "on-demand", idleMilliseconds: 60_000 },
        list: async () => [spaceId],
        open: async (id) => ({
            id,
            start: async () => {},
            restartIfRoleChanged: async () => {
                if (role === "unplaced") {
                    throw MachineError.of(
                        "PLACEMENT_UNAVAILABLE",
                        `space '${id}' is unavailable: not placed yet`,
                    );
                }

                return role;
            },
            isIdle: () => true,
            close: async () => {},
            destroy: async () => {
                destroyed += 1;
            },
            watchDeletion: async (onChange, signal) => {
                triggerDeletion = onChange;
                await waitAborted(signal);
                isWatchAborted = true;
            },
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => 1_000,
    });

    // missing placement alone leaves the space open and starts the watch
    await pool.activate(spaceId);
    role = "unplaced";
    await pool.sync([], false);
    const isOpenWhileUnplaced = pool.get(spaceId) !== undefined;
    const destroyedWhileUnplaced = destroyed;

    // local deletion wakes the watch, reconciles through the same path, and stops the watch
    role = "leaving";
    await triggerDeletion?.();

    expect({
        isOpenWhileUnplaced,
        destroyedWhileUnplaced,
        destroyedAfterDeletion: destroyed,
        isOpenAfterDeletion: pool.get(spaceId) !== undefined,
        isWatchAborted,
    }).toEqual({
        isOpenWhileUnplaced: true,
        destroyedWhileUnplaced: 0,
        destroyedAfterDeletion: 1,
        isOpenAfterDeletion: false,
        isWatchAborted: true,
    });
});

test("evict passes isParked to close", async () => {
    // configure an on-demand pool recording close options
    const environment = testHost();
    const spaceId = Identifier.create("space", environment);
    const machineId = Identifier.create("machine", environment);
    const health = new Health(machineId, environment.telemetry);
    health.set("up", "enabled");
    let now = 1_000;
    const parked: (boolean | undefined)[] = [];
    let isWaitingDuringClose = false;
    const pool = new SpacePool<SpaceEntry>({
        machineId,
        health,
        policy: { kind: "on-demand", idleMilliseconds: 60_000 },
        list: async () => [spaceId],
        open: async (id) => ({
            id,
            start: async () => {},
            restartIfRoleChanged: async () => "primary",
            isIdle: () => true,
            close: async (options) => {
                parked.push(options?.isParked);
                if (options?.isParked === true) {
                    const controller = new AbortController();
                    let isResolved = false;
                    void pool.waitActive(id, controller.signal).then(() => {
                        isResolved = true;
                    });
                    await Promise.resolve();
                    isWaitingDuringClose = !isResolved;
                    controller.abort();
                }
            },
            destroy: async () => {},
            watchDeletion: async (_onChange, signal) => {
                await waitAborted(signal);
            },
        }),
        prune: async () => {},
        unplaced: () => {},
        capture: (error) => {
            throw error;
        },
        now: () => now,
    });

    // idle eviction sets isParked and marks closing before waitActive
    await pool.activate(spaceId);
    now += 60_000;
    await pool.evictIdle(now);
    await pool.activate(spaceId);
    await pool.close(spaceId);

    expect({ parked, isWaitingDuringClose }).toEqual({
        parked: [true, undefined],
        isWaitingDuringClose: true,
    });
});

test("compute defaultMaxActive from host memory", () => {
    const gib = 1024 * 1024 * 1024;

    expect({
        tiny: SpacePool.defaultMaxActive(512 * 1024 * 1024),
        twoGib: SpacePool.defaultMaxActive(2 * gib),
        fourGib: SpacePool.defaultMaxActive(4 * gib),
        eightGib: SpacePool.defaultMaxActive(8 * gib),
    }).toEqual({
        tiny: 4,
        twoGib: 28,
        fourGib: 60,
        eightGib: 124,
    });
});
