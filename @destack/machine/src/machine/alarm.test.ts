import { defineDatabase, defineTable, eq, integer, now, text } from "@destack/db";
import { ControlLoop, type Controller, type DatabaseConnection } from "@destack/db/database";
import { TaskGroup } from "@destack/environment";
import { TestDatabase } from "@destack/db/test";
import { Identifier } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { SpaceDatabase } from "../space/database.ts";
import { MachineAlarm } from "./alarm.ts";

/** Database schema with only the machine alarm table. */
const ALARM_DATABASE = defineDatabase({
    name: "machine-alarm-test",
    tables: [MachineAlarm.table],
});

/** Test table for an end-to-end ControlLoop scheduled wake-up. */
const taskTable = defineTable(
    "alarm_task",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        status: text("status").notNull(),
        runAt: integer("run_at").notNull(),
    },
    { log: {} },
);

/** Space database schema with a single logged task table on top of a real space main database. */
const TASK_DATABASE = SpaceDatabase.main({ tables: [taskTable] });

test("wake evicted spaces in due order and respect deletions", async () => {
    // open a simulated clock and in-memory database
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const spaceA = Identifier.create("space", environment);
    const spaceB = Identifier.create("space", environment);
    const spaceC = Identifier.create("space", environment);
    const woken: Identifier<"space">[] = [];
    const errors: unknown[] = [];

    try {
        await using alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                woken.push(spaceId);
                await alarm.alarm(spaceId).deleteAlarm();
            },
            capture: (error) => {
                errors.push(error);
            },
        });

        // schedule three spaces out of order, then delete the middle one
        alarm.start();
        const started = environment.clock.now();
        await alarm.alarm(spaceB).setAlarm(started + 2_000);
        await alarm.alarm(spaceA).setAlarm(started + 500);
        await alarm.alarm(spaceC).setAlarm(started + 1_000);
        await alarm.alarm(spaceC).deleteAlarm();

        // advance past spaceA's due time: only spaceA wakes
        await simulation.jump(started + 600);
        expect(woken).toEqual([spaceA]);

        // advance past spaceB's due time: spaceB wakes and deleted spaceC never does
        await simulation.jump(started + 2_600);
        expect(woken).toEqual([spaceA, spaceB]);
        expect(errors).toEqual([]);
    } finally {
        await testDatabase.close();
    }
});

test("keep row durable when a woken space re-sets the same due time or crashes", async () => {
    // a woken space re-sets the exact same dueAt, then gets evicted: row must stay and fire again
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const space = Identifier.create("space", environment);
    const wakes: number[] = [];

    try {
        const started = environment.clock.now();
        const dueAt = started + 1_000;
        {
            await using alarm = new MachineAlarm({
                database: testDatabase.database,
                environment,
                wake: async (spaceId) => {
                    wakes.push(environment.clock.now());
                    // re-set the exact same due time, then simulate immediate eviction
                    await alarm.alarm(spaceId).setAlarm(dueAt);
                },
                capture: (error) => {
                    throw error;
                },
            });
            alarm.start();
            await alarm.alarm(space).setAlarm(dueAt);
            await simulation.jump(dueAt);
            expect(wakes.length).toBe(1);
        }

        // after restart, the persisted row is still present and wakes the space again
        await using restarted = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                wakes.push(environment.clock.now());
                await restarted.alarm(spaceId).deleteAlarm();
            },
            capture: (error) => {
                throw error;
            },
        });
        restarted.start();
        await simulation.idle();
        expect(wakes.length).toBe(2);
    } finally {
        await testDatabase.close();
    }
});

test("retry a failing wake with backoff until it succeeds", async () => {
    // fail the first two wake attempts, then succeed on the third
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const space = Identifier.create("space", environment);
    const captured: unknown[] = [];
    let attempts = 0;
    let isSucceeded = false;

    try {
        await using alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                attempts += 1;
                if (attempts < 3) {
                    throw new Error(`wake failed #${attempts}`);
                }
                isSucceeded = true;
                await alarm.alarm(spaceId).deleteAlarm();
            },
            capture: (error) => {
                captured.push(error);
            },
        });

        alarm.start();
        const started = environment.clock.now();
        await alarm.alarm(space).setAlarm(started + 100);

        // first attempt fails at +100, retries after backoff, and succeeds on attempt 3
        await simulation.jump(started + 100);
        await simulation.jump(started + 10_000);
        await simulation.jump(started + 30_000);
        expect({ attempts, isSucceeded, captured: captured.length }).toEqual({
            attempts: 3,
            isSucceeded: true,
            captured: 2,
        });
    } finally {
        await testDatabase.close();
    }
});

test("handle concurrent sets and slow wakes without blocking other spaces", async () => {
    // set two alarms concurrently; the earlier one blocks while the second is due shortly after
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const slow = Identifier.create("space", environment);
    const fast = Identifier.create("space", environment);
    const releaseSlow = Promise.withResolvers<void>();
    const events: string[] = [];

    try {
        await using alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                if (spaceId === slow) {
                    events.push("slow:start");
                    await releaseSlow.promise;
                    events.push("slow:end");
                } else {
                    events.push("fast");
                }
                await alarm.alarm(spaceId).deleteAlarm();
            },
            capture: (error) => {
                throw error;
            },
        });

        alarm.start();
        const started = environment.clock.now();
        await Promise.all([
            alarm.alarm(slow).setAlarm(started + 100),
            alarm.alarm(fast).setAlarm(started + 200),
        ]);

        // fast wakes at +200 even though slow is still in flight
        await simulation.jump(started + 250);
        expect(events).toEqual(["slow:start", "fast"]);

        releaseSlow.resolve();
        await simulation.idle();
        expect(events).toEqual(["slow:start", "fast", "slow:end"]);
    } finally {
        await testDatabase.close();
    }
});

test("recover after a transient database read error in the scheduler loop", async () => {
    // fail the first select on the alarm table, then allow subsequent reads to succeed
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const space = Identifier.create("space", environment);
    const captured: unknown[] = [];
    const woken: Identifier<"space">[] = [];
    let isFirstSelect = true;
    const originalSelect = testDatabase.database.select.bind(testDatabase.database);
    const select: DatabaseConnection["select"] = (...args) => {
        if (isFirstSelect) {
            isFirstSelect = false;
            throw new Error("transient alarm read error");
        }

        return originalSelect(...args);
    };
    const flakyDatabase = Object.assign(testDatabase.database, { select });

    try {
        await using alarm = new MachineAlarm({
            database: flakyDatabase,
            environment,
            wake: async (spaceId) => {
                woken.push(spaceId);
                await alarm.alarm(spaceId).deleteAlarm();
            },
            capture: (error) => {
                captured.push(error);
            },
        });

        alarm.start();
        const started = environment.clock.now();
        await alarm.alarm(space).setAlarm(started + 50);

        // after backoff, the loop recovers and wakes the space
        await simulation.jump(started + 5_000);
        expect({ captured: captured.length, woken }).toEqual({ captured: 1, woken: [space] });
    } finally {
        await testDatabase.close();
    }
});

test("wake an evicted space ControlLoop when its due key arrives and after a restart", async () => {
    // wire a real ControlLoop to MachineAlarm, evict it before dueAt, then restart and advance time
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const machineDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const spaceDatabase = await TestDatabase.create(TASK_DATABASE, {
        environment,
        isMigrated: true,
    });
    const spaceId = Identifier.create("space", environment);
    const started = environment.clock.now();
    const dueAt = started + 5_000;

    // define a controller that marks tasks done once their runAt arrives
    const controller: Controller<typeof taskTable> = {
        name: "run-task",
        table: taskTable,
        when: { status: "open", runAt: { lte: now } },
        reconcile: async (rows) => {
            for (const row of rows) {
                await spaceDatabase.database.transaction(async (transaction) => {
                    await transaction
                        .update(taskTable)
                        .set({ status: "done" })
                        .where(eq(taskTable.id, row.id));
                });
            }
        },
    };

    const startSpace = (alarm: MachineAlarm) => {
        const tasks = new TaskGroup();
        const loop = new ControlLoop(
            spaceDatabase.database,
            [{ projections: [], controllers: [controller], cursors: [] }],
            { alarm: alarm.alarm(spaceId) },
        );
        tasks.run((signal) => loop.run(signal));

        return { loop, close: () => tasks.close() };
    };

    try {
        // insert a future task, let the ControlLoop persist the alarm, then evict (stop) the loop
        await spaceDatabase.database.transaction(async (transaction) => {
            await transaction.insert(taskTable).values({
                id: "task-1",
                scope: spaceId,
                status: "open",
                runAt: dueAt,
            });
        });

        {
            await using alarm = new MachineAlarm({
                database: machineDatabase.database,
                environment,
                wake: async () => {},
                capture: (error) => {
                    throw error;
                },
            });
            const running = startSpace(alarm);
            await running.loop.idle();

            // evicting the space stops its ControlLoop without deleting the persisted alarm row
            await running.close();
            alarm.evicted(spaceId);
        }

        // verify the alarm row survived eviction and machine restart
        const persisted = await machineDatabase.database.select().from(MachineAlarm.table);
        expect(persisted).toEqual([{ spaceId, dueAt }]);

        // restart MachineAlarm, advance past dueAt, and verify it wakes the space and finishes the task
        let active: ReturnType<typeof startSpace> | undefined;
        await using restarted = new MachineAlarm({
            database: machineDatabase.database,
            environment,
            wake: async () => {
                active ??= startSpace(restarted);
            },
            capture: (error) => {
                throw error;
            },
        });
        restarted.start();
        await simulation.jump(dueAt + 100);
        await active?.loop.idle();
        await active?.close();

        // the task is completed and the ControlLoop deleted its alarm row
        const [task] = await spaceDatabase.database.select().from(taskTable);
        const remaining = await machineDatabase.database.select().from(MachineAlarm.table);
        expect({ status: task?.status, remaining }).toEqual({
            status: "done",
            remaining: [],
        });
    } finally {
        await spaceDatabase.close();
        await machineDatabase.close();
    }
});

test("run one loop through stops and starts during a wake", async () => {
    // wake a space slowly, and count the wakes of another
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const slow = Identifier.create("space", environment);
    const other = Identifier.create("space", environment);
    const release = Promise.withResolvers<void>();
    const woken: Identifier<"space">[] = [];

    try {
        await using alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                woken.push(spaceId);
                await (spaceId === slow ? release.promise : undefined);
                await alarm.alarm(spaceId).deleteAlarm();
            },
            capture: (error) => {
                throw error;
            },
        });

        // stop and start again before the first wake ends
        alarm.start();
        const started = environment.clock.now();
        await alarm.alarm(slow).setAlarm(started + 100);
        await simulation.jump(started + 200);
        const stops = [alarm.stop()];
        alarm.start();
        stops.push(alarm.stop());
        alarm.start();

        // run once the wake ends, waking the other space a single time
        await alarm.alarm(other).setAlarm(started + 300);
        await simulation.jump(started + 400);
        const during = [...woken];
        release.resolve();
        await Promise.all(stops);
        await simulation.idle();
        const after = [...woken];

        // stay asleep after a stop that follows a start
        alarm.start();
        await alarm.stop();
        await alarm.alarm(other).setAlarm(started + 500);
        await simulation.jump(started + 600);
        expect({ during, after, stopped: woken }).toEqual({
            during: [slow],
            after: [slow, other],
            stopped: [slow, other],
        });
    } finally {
        await testDatabase.close();
    }
});

test("dispose cleanly while a database read is in flight", async () => {
    // open a scheduler, trigger concurrent sets, and dispose immediately before closing the database
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const spaceA = Identifier.create("space", environment);
    const spaceB = Identifier.create("space", environment);
    const errors: unknown[] = [];

    const alarm = new MachineAlarm({
        database: testDatabase.database,
        environment,
        wake: async () => {},
        capture: (error) => {
            errors.push(error);
        },
    });
    alarm.start();
    const started = environment.clock.now();
    await Promise.all([
        alarm.alarm(spaceA).setAlarm(started + 1_000),
        alarm.alarm(spaceB).setAlarm(started + 2_000),
    ]);
    await alarm[Symbol.asyncDispose]();
    await testDatabase.close();
    await simulation.jump(started + 5_000);
    expect(errors).toEqual([]);
});

test("retry a failed opening", async () => {
    // set up an alarm whose wanted wake fails once and succeeds on retry
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const space = Identifier.create("space", environment);
    let attempts = 0;
    const errors: unknown[] = [];

    try {
        const alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async () => {
                attempts += 1;
                if (attempts === 1) {
                    throw new Error("bucket refused");
                }
            },
            capture: (error) => {
                errors.push(error);
            },
        });
        alarm.start();
        alarm.sync(new Set([space]));
        await simulation.idle();

        // advance past backoff without calling sync again: the alarm retries and succeeds
        await simulation.sleep(10_000);
        await simulation.idle();
        await alarm.stop();

        expect({ attempts, captured: errors.length }).toEqual({ attempts: 2, captured: 1 });
    } finally {
        await testDatabase.close();
    }
});

test("run alarms beside hanging openings", async () => {
    // hang 9 wanted openings (exceeding the bound of 8) and schedule one persisted alarm
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const wanted = Array.from({ length: 9 }, () => Identifier.create("space", environment));
    const scheduled = Identifier.create("space", environment);
    const resolvers = new Map<Identifier<"space">, PromiseWithResolvers<void>>();
    const started: Identifier<"space">[] = [];
    const wokenScheduled: Identifier<"space">[] = [];

    try {
        const alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                if (spaceId === scheduled) {
                    wokenScheduled.push(spaceId);
                    await alarm.alarm(spaceId).deleteAlarm();

                    return;
                }
                started.push(spaceId);
                const pending = Promise.withResolvers<void>();
                resolvers.set(spaceId, pending);
                await pending.promise;
            },
            capture: (error) => {
                throw error;
            },
        });
        alarm.start();
        alarm.sync(new Set(wanted));
        await simulation.idle();
        const concurrentWhileHung = started.length;

        // a persisted alarm fires even while all 8 wanted slots are occupied
        const startedAt = environment.clock.now();
        await alarm.alarm(scheduled).setAlarm(startedAt + 100);
        await simulation.sleep(100);
        await simulation.idle();
        const scheduledRan = wokenScheduled.length;

        // release the hung openings and stop cleanly
        for (const pending of resolvers.values()) {
            pending.resolve();
        }
        await simulation.idle();
        for (const pending of resolvers.values()) {
            pending.resolve();
        }
        await alarm.stop();

        expect({ concurrentWhileHung, scheduledRan, totalStarted: started.length }).toEqual({
            concurrentWhileHung: 8,
            scheduledRan: 1,
            totalStarted: 9,
        });
    } finally {
        await testDatabase.close();
    }
});

test("back off after failed destroys", async () => {
    // fail destroy three times through MachineAlarm.retry, verify backoff gaps, then succeed on fourth try
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const space = Identifier.create("space", environment);
    const attemptTimes: number[] = [];
    let isGone = false;

    try {
        const alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                attemptTimes.push(environment.clock.now());
                if (attemptTimes.length <= 3) {
                    alarm.retry(spaceId);

                    return;
                }
                isGone = true;
                alarm.drop(spaceId);
            },
            capture: (error) => {
                throw error;
            },
        });
        alarm.start();
        alarm.sync(new Set([space]));
        await simulation.idle();
        await simulation.sleep(20_000);
        await simulation.idle();
        await alarm.stop();

        // verify 4 total tries, increasing backoff intervals between retries, and space gone at the end
        const gaps = attemptTimes.slice(1).map((at, index) => at - (attemptTimes[index] ?? 0));
        expect({
            attempts: attemptTimes.length,
            isBackedOff: gaps.every((gap) => gap >= 500) && (gaps[2] ?? 0) > (gaps[0] ?? 0),
            isGone,
        }).toEqual({
            attempts: 4,
            isBackedOff: true,
            isGone: true,
        });
    } finally {
        await testDatabase.close();
    }
});

test("retry a failed destroy without prior sync", async () => {
    // arm retry for a space never added via sync, fail the first wake through retry, then drop on the second
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const space = Identifier.create("space", environment);
    const attemptTimes: number[] = [];

    try {
        const alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                attemptTimes.push(environment.clock.now());
                if (attemptTimes.length === 1) {
                    alarm.retry(spaceId);

                    return;
                }
                alarm.drop(spaceId);
            },
            capture: (error) => {
                throw error;
            },
        });
        alarm.start();
        const armedAt = environment.clock.now();
        alarm.retry(space);
        await simulation.idle();
        await simulation.sleep(10_000);
        await simulation.idle();
        await alarm.stop();

        const firstDelay = (attemptTimes[0] ?? 0) - armedAt;
        const secondDelay = (attemptTimes[1] ?? 0) - (attemptTimes[0] ?? 0);
        expect({
            attempts: attemptTimes.length,
            isBackedOff: firstDelay >= 500 && secondDelay > firstDelay,
        }).toEqual({
            attempts: 2,
            isBackedOff: true,
        });
    } finally {
        await testDatabase.close();
    }
});

test("retry a failed reopen", async () => {
    // arm a retry, run sync without the space while its reopen is in flight, and fail that reopen
    const simulation = testSimulation();
    const environment = simulation.environment("machine");
    const testDatabase = await TestDatabase.create(ALARM_DATABASE, {
        environment,
        isMigrated: true,
    });
    const space = Identifier.create("space", environment);
    const attempts: number[] = [];
    const errors: unknown[] = [];

    try {
        const alarm = new MachineAlarm({
            database: testDatabase.database,
            environment,
            wake: async (spaceId) => {
                attempts.push(environment.clock.now());
                if (attempts.length === 1) {
                    alarm.sync(new Set());
                    throw new Error("reopen failed mid-sync");
                }
                alarm.drop(spaceId);
            },
            capture: (error) => {
                errors.push(error);
            },
        });
        alarm.start();
        alarm.retry(space);
        await simulation.idle();
        await simulation.sleep(10_000);
        await simulation.idle();
        await alarm.stop();

        expect({
            attempts: attempts.length,
            capturedCount: errors.length,
        }).toEqual({
            attempts: 2,
            capturedCount: 1,
        });
    } finally {
        await testDatabase.close();
    }
});
