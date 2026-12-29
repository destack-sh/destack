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
): SpacePlacement {
    return {
        space: { id: space },
        target: target === null ? null : { id: target },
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
        prune: async () => {},
        unplaced: (spaces) => {
            unplaced.push(...spaces);
        },
        capture: (error) => {
            throw error;
        },
        now: () => now,
    });

    // start the incoming space, destroy the one that left, and leave the one without a placement
    await host.sync([placementRow(placedSpace), placementRow(incomingSpace, machineId)], true);
    expect({ started, destroyed, unplaced }).toEqual({
        started: [incomingSpace, staleSpace],
        destroyed: [staleSpace],
        unplaced: [lostSpace],
    });

    // explicit activate boots placedSpace on demand
    await host.activate(placedSpace);
    expect(started).toEqual([incomingSpace, staleSpace, placedSpace]);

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
    const host = new SpacePool<SpaceEntry>({
        machineId,
        health,
        list: fakeStorage([]).storage.list,
        policy: { kind: "on-demand", idleMilliseconds: 500 },
        open: async (id) => {
            running += 1;
            most = Math.max(most, running);

            return {
                id,
                start: async () => {},
                restartIfRoleChanged: async () => "primary",
                close: async () => {
                    closing.resolve();
                    await closed.promise;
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
        now: () => 0,
    });

    // evict twice concurrently, then activate while close is in flight: activate waits for close and reopens
    const first = await host.activate(space);
    const evicting = [host.evict(space), host.evict(space)];
    await closing.promise;
    const reopening = host.activate(space);
    closed.resolve();
    const [evicted, second] = await Promise.all([Promise.all(evicting), reopening]);
    expect({ evicted, isNew: second !== first, most }).toEqual({
        evicted: [true, false],
        isNew: true,
        most: 1,
    });
});
