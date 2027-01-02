import { principal } from "@destack/access";
import { HOME_LOCATION_PATH } from "@destack/account/authentication";
import { Account, placement } from "@destack/account/object";
import { MemoryBucket } from "@destack/bucket";
import { Failure } from "@destack/error";
import { PackageMount, SpaceMount } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import { job } from "@destack/workflow";
import workflowPackage from "@destack/workflow/package";
import { Scope, Subject } from "@destack/sync";
import { Identifier } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TestComputer } from "../computer/test/computer.ts";
import { DEFAULT_IDLE_MILLISECONDS } from "../space/pool.ts";
import { ids, TestSpace } from "../test/index.ts";
import { MachineError } from "../error/index.ts";

/** How long a test waits for a runner to complete a placed job. */
const WAIT_MILLISECONDS = 15_000;

test("complete, fail, and cancel jobs with runner permissions", async () => {
    // open a space with an owner and a runner machine
    const fixture = await TestSpace.open();
    const owner = fixture.as(fixture.owner.subject).client(workflowPackage);
    const runnerSubject = principal.machine.reference(Scope.universe.id, fixture.machine.id);
    const runner = fixture.as(runnerSubject).client(workflowPackage);
    const runnerInput = Subject.object(runnerSubject);

    // create three jobs and verify only the assigned runner can complete them
    const first = await owner.job.create({
        spaceId: ids.space,
        runner: runnerInput,
        function: "agent.run",
        input: { prompt: "hi" },
    });
    const nonRunnerComplete = await refusal(
        owner.job.complete({ spaceId: ids.space, id: first.id, output: { ok: true } }),
    );
    await runner.job.complete({ spaceId: ids.space, id: first.id, output: { reply: "hello" } });
    const completed = await owner.job.get({ scope: ids.space, id: first.id });
    const secondComplete = await refusal(
        runner.job.complete({ spaceId: ids.space, id: first.id, output: { reply: "again" } }),
    );

    // fail a second job as the runner and cancel a third as the owner
    const second = await owner.job.create({
        spaceId: ids.space,
        runner: runnerInput,
        function: "agent.run",
        input: { prompt: "fail" },
    });
    const boom = Failure.of(MachineError.of("FUNCTION_NOT_FOUND", "function 'boom' not found"));
    await runner.job.fail({ spaceId: ids.space, id: second.id, failure: boom });
    const failed = await owner.job.get({ scope: ids.space, id: second.id });

    const third = await owner.job.create({
        spaceId: ids.space,
        runner: runnerInput,
        function: "agent.run",
        input: { prompt: "cancel" },
    });
    await owner.job.cancel({ spaceId: ids.space, id: third.id });
    const cancelled = await owner.job.get({ scope: ids.space, id: third.id });
    const secondCancel = await refusal(owner.job.cancel({ spaceId: ids.space, id: third.id }));

    expect([
        nonRunnerComplete[1],
        completed.output,
        completed.completedAt !== null,
        secondComplete[1],
        failed.failure?.reason,
        cancelled.failure?.reason,
        secondCancel[1],
    ]).toEqual([
        "PERMISSION_DENIED",
        { reply: "hello" },
        true,
        "JOB_BLOCKED",
        "FUNCTION_NOT_FOUND",
        "JOB_BLOCKED",
        "JOB_BLOCKED",
    ]);
});

test("dispatch placed jobs to a runner machine end to end", async () => {
    // start a computer with two registered job handlers and enroll it in a space
    const computer = await TestComputer.open({
        jobs: {
            "agent.echo": async (input) => ({ echoed: input }),
            "agent.fail": async () => {
                throw MachineError.of("FUNCTION_NOT_FOUND", "function 'agent.fail' not found");
            },
        },
    });
    const login = await computer.signIn(computer.world.owner.email);
    const { account: accountId } = computer.world.owner;
    await computer.enroll(login, accountId);
    const spaceId = await computer.space(login.id, accountId, "jobs");
    const { credential } = await computer.device.session(login.id);
    const token = await credential.token(workflowPackage.id, { partition: spaceId });
    const client = ObjectCollection.http(
        workflowPackage,
        {
            url: `${SpaceMount.url(computer.endpoint, spaceId)}${PackageMount.path(workflowPackage.id)}`,
            headers: { authorization: `Bearer ${token}` },
        },
        computer.device.environment,
    );
    const runner = Subject.object(
        principal.machine.reference(Scope.universe.id, computer.machine.id),
    );

    // create a succeeding job and a failing job targeting this runner
    const okJob = await client.job.create({
        spaceId,
        runner,
        function: "agent.echo",
        input: { prompt: "summarize" },
    });
    const badJob = await client.job.create({
        spaceId,
        runner,
        function: "agent.fail",
        input: {},
    });

    // wait for MachineRunner to replicate, execute, and record both outcomes
    const deadline = computer.clock.timeout(WAIT_MILLISECONDS);
    const waitDone = async (id: string) => {
        await computer.world.simulation.wait(
            (async () => {
                while (!deadline.aborted) {
                    const row = await client.job.get({ scope: spaceId, id });
                    if (row.completedAt !== null) {
                        return;
                    }
                    await computer.clock.sleep(25);
                }
            })(),
        );

        return await client.job.get({ scope: spaceId, id });
    };
    const [doneOk, doneBad] = await Promise.all([waitDone(okJob.id), waitDone(badJob.id)]);

    expect([doneOk.output, doneBad.failure?.reason, job.name]).toEqual([
        { echoed: { prompt: "summarize" } },
        "FUNCTION_NOT_FOUND",
        "job",
    ]);
});

test("follow open jobs alone on the runner", async () => {
    // start a computer with one fast handler and one gated handler
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let wasAborted = false;
    const computer = await TestComputer.open({
        jobs: {
            "agent.fast": async () => ({ ok: true }),
            "agent.gated": async (_input, context) => {
                context.signal.addEventListener("abort", () => {
                    wasAborted = true;
                });
                arrived.resolve();
                await release.promise;

                return { done: true };
            },
        },
    });
    const login = await computer.signIn(computer.world.owner.email);
    const { account: accountId } = computer.world.owner;
    await computer.enroll(login, accountId);
    const spaceId = await computer.space(login.id, accountId, "jobs-open");
    const { credential } = await computer.device.session(login.id);
    const token = await credential.token(workflowPackage.id, { partition: spaceId });
    const client = ObjectCollection.http(
        workflowPackage,
        {
            url: `${SpaceMount.url(computer.endpoint, spaceId)}${PackageMount.path(workflowPackage.id)}`,
            headers: { authorization: `Bearer ${token}` },
        },
        computer.device.environment,
    );
    const runner = Subject.object(
        principal.machine.reference(Scope.universe.id, computer.machine.id),
    );
    const deadline = computer.clock.timeout(WAIT_MILLISECONDS);
    const waitDone = async (id: string) => {
        await computer.world.simulation.wait(
            (async () => {
                while (!deadline.aborted) {
                    const row = await client.job.get({ scope: spaceId, id });
                    if (row.completedAt !== null) {
                        return;
                    }
                    await computer.clock.sleep(25);
                }
            })(),
        );

        return await client.job.get({ scope: spaceId, id });
    };

    // run three jobs to completion so the space holds three completed jobs for this runner
    const completedIds = await Promise.all(
        [1, 2, 3].map(async () => {
            const created = await client.job.create({
                spaceId,
                runner,
                function: "agent.fast",
                input: {},
            });

            return created.id;
        }),
    );
    await Promise.all(completedIds.map(waitDone));

    // start one open job and check that the runner holds only the open row
    const openJob = await client.job.create({
        spaceId,
        runner,
        function: "agent.gated",
        input: {},
    });
    await computer.world.simulation.wait(arrived.promise);
    const whileRunning = (
        await computer.machine.database.snapshot().read(job.table).findMany()
    ).map((row) => row.id);

    // complete the job and verify it leaves the replica without aborting runUntil
    release.resolve();
    const finished = await waitDone(openJob.id);
    await computer.world.simulation.until(async () => {
        const rows = await computer.machine.database.snapshot().read(job.table).findMany();

        return rows.length === 0;
    });

    expect({
        whileRunning,
        output: finished.output,
        failure: finished.failure,
        wasAborted,
    }).toEqual({
        whileRunning: [openJob.id],
        output: { done: true },
        failure: null,
        wasAborted: false,
    });
});

test("retry a first opening after the bucket refuses once", async () => {
    // refuse the first archive read for the new home once, then allow subsequent reads
    let hasFailedOnce = false;
    /** Memory bucket refusing the first index read for a newly placed home. */
    class OnceFailingBucket extends MemoryBucket {
        /** Reject the first index read for a space other than the platform home. */
        override async get(...arguments_: Parameters<MemoryBucket["get"]>) {
            const [key] = arguments_;
            if (!hasFailedOnce && key.endsWith("/index.json")) {
                hasFailedOnce = true;
                throw new Error("simulated bucket refusal");
            }

            return await super.get(...arguments_);
        }
    }

    const bucket = new OnceFailingBucket(testHost());
    const computer = await TestComputer.open({ region: "eu", bucket });
    const person = await computer.world.universe.signIn("grace@example.test");
    const homeId = Account.home(person.account);

    // advance simulated time past WAKE_RETRY without any placement change until the home serves
    await computer.world.simulation.sleep(5_000);
    await computer.world.simulation.until(async () => {
        const placed = await computer.machine.directory.snapshot
            .read(placement.table)
            .findFirst({ where: { space: { id: homeId } } });

        return placed?.machine.id === computer.machine.id && placed.servedAt !== null;
    });
    await computer.ready(homeId);

    const placed = await computer.machine.directory.snapshot
        .read(placement.table)
        .findFirst({ where: { space: { id: homeId } } });
    const captured = computer.world.telemetry.take();
    expect({
        hasFailedOnce,
        isServed: placed?.servedAt !== null,
        captured: captured.length,
    }).toEqual({
        hasFailedOnce: true,
        isServed: true,
        captured: 1,
    });
});

test("open a new home once", async () => {
    // start a managed regional computer running jobs with a bucket so idle eviction is active
    const computer = await TestComputer.open({
        region: "eu",
        bucket: new MemoryBucket(testHost()),
        jobs: {
            "agent.echo": async (input) => ({ echoed: input }),
        },
    });

    // sign a new person up: the alarm opens their home once until servedAt is recorded
    const person = await computer.world.universe.signIn("ada@example.test");
    const browser = computer.world.universe.browser();
    await browser.signIn(person.email, () => computer.world.universe.code());
    const homeId = Account.home(person.account);
    await computer.world.simulation.until(async () => {
        const placed = await computer.machine.directory.snapshot
            .read(placement.table)
            .findFirst({ where: { space: { id: homeId } } });

        return placed?.machine.id === computer.machine.id && placed.servedAt !== null;
    });
    await computer.ready(homeId);
    const home = await computer.machine.space(homeId);
    await computer.world.simulation.until(async () => {
        await home.archive?.sync();

        return await home.isIdle();
    });

    // evict and remove local disk to simulate a replaced server with an empty disk
    expect(
        await computer.machine.pool.evict(
            homeId,
            computer.clock.now() + DEFAULT_IDLE_MILLISECONDS + 1,
        ),
    ).toBe(true);
    const reference = computer.machine.databases.reference(homeId, homeId);
    await computer.machine.databases.drop(reference);
    await computer.world.simulation.sleep(100);

    // expect the already-served home on an empty disk to remain closed until visited
    const beforeVisit = {
        isActive: computer.machine.pool.get(homeId) !== undefined,
        isStored: await computer.machine.databases.exists(reference),
    };

    // follow the /home redirect as a browser navigation to open the home space on demand
    const redirect = await browser.navigate(HOME_LOCATION_PATH);
    const location = redirect.headers.get("location");
    expect([redirect.status, location !== null]).toEqual([302, true]);
    if (location === null) {
        throw new Error("missing redirect location");
    }
    const visited = await computer.machine.serveHost(
        new Request(location, {
            headers: { accept: "text/html", "sec-fetch-mode": "navigate" },
        }),
    );
    const afterVisit = {
        status: visited.status,
        isStored: await computer.machine.databases.exists(reference),
    };

    // create a job in the now-open home and verify MachineRunner completes it
    const login = await computer.signIn(person.email);
    const { credential } = await computer.device.session(login.id);
    const token = await credential.token(workflowPackage.id, { partition: homeId });
    const client = ObjectCollection.http(
        workflowPackage,
        {
            url: `${SpaceMount.url(computer.endpoint, homeId)}${PackageMount.path(workflowPackage.id)}`,
            headers: { authorization: `Bearer ${token}` },
        },
        computer.device.environment,
    );
    const runner = Subject.object(
        principal.machine.reference(Scope.universe.id, computer.machine.id),
    );
    const created = await client.job.create({
        spaceId: homeId,
        runner,
        function: "agent.echo",
        input: { prompt: "welcome" },
    });
    const deadline = computer.clock.timeout(WAIT_MILLISECONDS);
    await computer.world.simulation.wait(
        (async () => {
            while (!deadline.aborted) {
                const row = await client.job.get({ scope: homeId, id: created.id });
                if (row.completedAt !== null) {
                    return;
                }
                await computer.clock.sleep(25);
            }
        })(),
    );
    const completed = await client.job.get({ scope: homeId, id: created.id });

    expect({ beforeVisit, afterVisit, output: completed.output }).toEqual({
        beforeVisit: { isActive: false, isStored: false },
        afterVisit: { status: 302, isStored: true },
        output: { echoed: { prompt: "welcome" } },
    });
});

test("wake an unstored space for a follower", async () => {
    // sign a person up on a managed computer, let it birth once, then evict and clear its disk
    const computer = await TestComputer.open({
        region: "eu",
        bucket: new MemoryBucket(testHost()),
        jobs: {
            "agent.echo": async (input) => ({ echoed: input }),
        },
    });
    const person = await computer.world.universe.signIn("grace@example.test");
    const homeId = Account.home(person.account);
    await computer.world.simulation.until(async () => {
        const placed = await computer.machine.directory.snapshot
            .read(placement.table)
            .findFirst({ where: { space: { id: homeId } } });

        return placed?.machine.id === computer.machine.id && placed.servedAt !== null;
    });
    await computer.ready(homeId);
    const home = await computer.machine.space(homeId);
    await computer.world.simulation.until(async () => {
        await home.archive?.sync();

        return await home.isIdle();
    });
    expect(
        await computer.machine.pool.evict(
            homeId,
            computer.clock.now() + DEFAULT_IDLE_MILLISECONDS + 1,
        ),
    ).toBe(true);
    const reference = computer.machine.databases.reference(homeId, homeId);
    await computer.machine.databases.drop(reference);
    await computer.world.simulation.sleep(100);
    const isStoredBefore = await computer.machine.databases.exists(reference);

    // subscribe through the default waking publisher and receive the first snapshot
    const publisher = computer.machine.publisher(homeId);
    const subscription = {
        name: "access",
        publication: "access",
        scope: homeId,
        target: homeId,
        parameters: {},
        revision: { log: "test", epoch: "first", sequence: 0 },
    };
    const abort = new AbortController();
    let isSnapshot = false;
    await computer.world.simulation.wait(
        (async () => {
            await publisher.wait?.(subscription, abort.signal);
            for await (const page of publisher.stream(subscription, abort.signal)) {
                if (page.reset) {
                    isSnapshot = true;
                    abort.abort();
                    break;
                }
            }
        })(),
    );

    expect({
        isStoredBefore,
        isSnapshot,
        isStoredAfter: await computer.machine.databases.exists(reference),
    }).toEqual({
        isStoredBefore: false,
        isSnapshot: true,
        isStoredAfter: true,
    });
});

test("run jobs in a stored space after restart", async () => {
    // start a computer without job handlers, open a space and leave a pending job on disk
    const first = await TestComputer.open({ jobs: {} });
    const login = await first.signIn(first.world.owner.email);
    const { account: accountId } = first.world.owner;
    await first.enroll(login, accountId);
    const spaceId = await first.space(login.id, accountId, "stored-jobs");
    const { credential } = await first.device.session(login.id);
    const token = await credential.token(workflowPackage.id, { partition: spaceId });
    const client = ObjectCollection.http(
        workflowPackage,
        {
            url: `${SpaceMount.url(first.endpoint, spaceId)}${PackageMount.path(workflowPackage.id)}`,
            headers: { authorization: `Bearer ${token}` },
        },
        first.device.environment,
    );
    const runner = Subject.object(principal.machine.reference(Scope.universe.id, first.machine.id));
    const created = await client.job.create({
        spaceId,
        runner,
        function: "agent.echo",
        input: { prompt: "after-restart" },
    });
    const reference = first.machine.databases.reference(spaceId, spaceId);
    const isStoredBeforeRestart = await first.machine.databases.exists(reference);

    // restart the computer over the same directory with the job handler registered
    await first.close();
    const keychains = Object.fromEntries(
        [...first.keychains].map(([service, keychain]) => [
            service,
            Object.fromEntries(keychain.secrets),
        ]),
    );
    const restarted = await TestComputer.open({
        world: first.world,
        directory: first.directory,
        keychains,
        jobs: {
            "agent.echo": async (input) => ({ echoed: input }),
        },
    });

    // wait for MachineRunner to wake the stored space without any external request
    await restarted.world.simulation.until(() => restarted.machine.pool.get(spaceId) !== undefined);

    // read the job with a new token, as the first one expires within a minute
    const session = await restarted.device.session(login.id);
    const renewed = await session.credential.token(workflowPackage.id, { partition: spaceId });
    const restartedClient = ObjectCollection.http(
        workflowPackage,
        {
            url: `${SpaceMount.url(restarted.endpoint, spaceId)}${PackageMount.path(workflowPackage.id)}`,
            headers: { authorization: `Bearer ${renewed}` },
        },
        restarted.device.environment,
    );
    const deadline = restarted.clock.timeout(WAIT_MILLISECONDS);
    await restarted.world.simulation.wait(
        (async () => {
            while (!deadline.aborted) {
                const row = await restartedClient.job.get({ scope: spaceId, id: created.id });
                if (row.completedAt !== null) {
                    return;
                }
                await restarted.clock.sleep(25);
            }
        })(),
    );
    const completed = await restartedClient.job.get({ scope: spaceId, id: created.id });

    expect({ isStoredBeforeRestart, output: completed.output }).toEqual({
        isStoredBeforeRestart: true,
        output: { echoed: { prompt: "after-restart" } },
    });
});

test("evict an idle home of a runner", async () => {
    // open a regional runner backed by a bucket with a job handler we can hold across idle windows
    let runs = 0;
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const computer = await TestComputer.open({
        region: "eu",
        bucket: new MemoryBucket(testHost()),
        jobs: {
            "agent.echo": async (input) => {
                runs += 1;
                started.resolve();
                await finish.promise;

                return { echoed: input };
            },
        },
    });
    const person = await computer.world.universe.signIn("idle@example.test");
    const homeId = Account.home(person.account);
    await computer.world.simulation.until(async () => {
        const placed = await computer.machine.directory.snapshot
            .read(placement.table)
            .findFirst({ where: { space: { id: homeId } } });

        return placed?.machine.id === computer.machine.id;
    });

    // wait for the home to finish birthing (servedAt recorded) and flush its archive
    await computer.world.simulation.until(async () => {
        const placed = await computer.machine.directory.snapshot
            .read(placement.table)
            .findFirst({ where: { space: { id: homeId } } });

        return placed?.machine.id === computer.machine.id && placed.servedAt !== null;
    });
    await computer.ready(homeId);
    const space = await computer.machine.space(homeId);
    await computer.world.simulation.until(async () => {
        await space.archive?.sync();

        return await space.isIdle();
    });
    const isAwakeAfterVisit = computer.machine.pool.get(homeId) !== undefined;

    // evict the home past the idle window: own follow and local workloads must not pin it open
    const isEvictedWhenIdle = await computer.machine.pool.evict(
        homeId,
        computer.clock.now() + DEFAULT_IDLE_MILLISECONDS + 1,
    );

    // let the runner's ended follow retry: the closed home must stay closed
    await computer.world.simulation.sleep(5_000);
    const isClosedAfterIdle = computer.machine.pool.get(homeId) === undefined;

    // a job assigned to an absent runner must not hold the home open
    const login = await computer.signIn(person.email);
    const { credential } = await computer.device.session(login.id);
    const token = await credential.token(workflowPackage.id, { partition: homeId });
    const client = ObjectCollection.http(
        workflowPackage,
        {
            url: `${SpaceMount.url(computer.endpoint, homeId)}${PackageMount.path(workflowPackage.id)}`,
            headers: { authorization: `Bearer ${token}` },
        },
        computer.device.environment,
    );
    const offlineRunner = Subject.object(
        principal.machine.reference(
            Scope.universe.id,
            Identifier.create("machine", computer.device.environment),
        ),
    );
    await client.job.create({
        spaceId: homeId,
        runner: offlineRunner,
        function: "agent.echo",
        input: { prompt: "offline" },
    });
    await computer.world.simulation.sleep(1_000);
    const spaceWithOfflineJob = await computer.machine.space(homeId);
    await spaceWithOfflineJob.archive?.sync();
    const isEvictedWithOfflineJob = await computer.machine.pool.evict(
        homeId,
        computer.clock.now() + DEFAULT_IDLE_MILLISECONDS * 2 + 1,
    );

    // create a job for this runner: it wakes the home, stays open across two idle windows, then evicts
    const runner = Subject.object(
        principal.machine.reference(Scope.universe.id, computer.machine.id),
    );
    const created = await client.job.create({
        spaceId: homeId,
        runner,
        function: "agent.echo",
        input: { prompt: "after-eviction" },
    });
    await computer.world.simulation.wait(started.promise);
    const activeSpace = await computer.machine.space(homeId);
    await activeSpace.archive?.sync();
    const isEvictedDuringJob = await computer.machine.pool.evict(
        homeId,
        computer.clock.now() + DEFAULT_IDLE_MILLISECONDS * 3 + 1,
    );
    const isAwakeDuringJob = computer.machine.pool.get(homeId) !== undefined;

    finish.resolve();
    const deadline = computer.clock.timeout(WAIT_MILLISECONDS);
    await computer.world.simulation.wait(
        (async () => {
            while (!deadline.aborted) {
                const row = await client.job.get({ scope: homeId, id: created.id });
                if (row.completedAt !== null) {
                    return;
                }
                await computer.clock.sleep(25);
            }
        })(),
    );
    const completed = await client.job.get({ scope: homeId, id: created.id });
    await activeSpace.archive?.sync();
    const isEvictedAfterJob = await computer.machine.pool.evict(
        homeId,
        computer.clock.now() + DEFAULT_IDLE_MILLISECONDS * 4 + 1,
    );

    expect({
        isAwakeAfterVisit,
        isEvictedWhenIdle,
        isClosedAfterIdle,
        isEvictedWithOfflineJob,
        isEvictedDuringJob,
        isAwakeDuringJob,
        runs,
        output: completed.output,
        isEvictedAfterJob,
    }).toEqual({
        isAwakeAfterVisit: true,
        isEvictedWhenIdle: true,
        isClosedAfterIdle: true,
        isEvictedWithOfflineJob: true,
        isEvictedDuringJob: false,
        isAwakeDuringJob: true,
        runs: 1,
        output: { echoed: { prompt: "after-eviction" } },
        isEvictedAfterJob: true,
    });
});
