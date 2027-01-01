import { PackageId } from "@destack/package";
import { MemoryBuild } from "@destack/package/manifest";
import { ResourceId } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
import { testKeys, testSimulation } from "@destack/object/test";
import { expect, refusal, test } from "@destack/test";
import { WORKLOAD_FORMAT } from "@destack/object/workload";
import { CallError } from "@destack/object/error";
import { Failure } from "@destack/error";
import { MachineError } from "../error/index.ts";
import { InstanceExit, InstanceRegistry, InstanceSpec, WorkloadRequest } from "./runtime.ts";

/** The image of the instance's build, which the test never reads. */
const IMAGE = Digest.parse("1".repeat(64));

/** The egress the instances call addresses below. */
const EGRESS = "http://127.0.0.1:7470/.destack/workload/egress";

/** The package the instance runs. */
const notes = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000e7"),
    name: "@example/notes",
    version: "2026.9.0",
};

/** Another package, whose resources the instance does not bind. */
const other = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000e8");

/** An instance as the registry stores it, with its spec and the secret its requests prove. */
interface Running {
    /** The instance's spec, as far as the registry reads it. */
    readonly spec: Pick<InstanceSpec, "instanceId" | "isStandby">;
    /** The secret its requests prove. */
    readonly secret: string;
}

/** The status code of a span that did not fail, as OpenTelemetry's `SpanStatusCode.UNSET`. */
const UNSET_STATUS = 0;

/** The instance the registry starts. */
const spec = {
    instanceId: schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000f2"),
};

test("start an instance once", async () => {
    // launch once for two starts at once, reading the secret before the launch resolves
    const registry = new InstanceRegistry<Running>("test", testSimulation().telemetry);
    const launched: string[] = [];
    const ready = Promise.withResolvers<void>();
    const launch = async (identify: (secret: string) => void) => {
        launched.push("launch");
        identify("first");
        await ready.promise;

        return { spec, secret: "first" };
    };
    const starts = [registry.start(spec, launch), registry.start(spec, launch)];
    const starting = [registry.identify("first"), registry.isRunning(spec.instanceId)];
    ready.resolve();
    await Promise.all(starts);

    // leave the running instance as it is for a later start
    await registry.start(spec, launch);

    expect([launched, starting, registry.isRunning(spec.instanceId)]).toEqual([
        ["launch"],
        [spec, false],
        true,
    ]);
});

test("cancel a start once its instance stops", async () => {
    // start an instance whose launch waits until it is cancelled, then stop it
    const simulation = testSimulation();
    const registry = new InstanceRegistry<Running>("test", simulation.telemetry);
    const launch = (_identify: (secret: string) => void, signal: AbortSignal) =>
        new Promise<Running>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
    const ended = registry.start(spec, launch).then(
        () => "done",
        (error: unknown) => (error instanceof Error ? error.name : "thrown"),
    );
    await registry.stop(spec.instanceId, async () => {});

    // expect the start to end as cancelled, which is not a fault of it
    const starts = simulation.telemetry.spans.filter(
        (span) => span.name === "destack.runtime.start",
    );
    expect({
        ended: await ended,
        starts: starts.map((span) => [span.status.code, span.attributes["error.type"]]),
        isRunning: registry.isRunning(spec.instanceId),
    }).toEqual({
        ended: "AbortError",
        starts: [[UNSET_STATUS, "CLIENT_CLOSED_REQUEST"]],
        isRunning: false,
    });
});

test("manage instance secrets", async () => {
    // fail a start after identifying its secret
    const registry = new InstanceRegistry<Running>("test", testSimulation().telemetry);
    const failed = await registry
        .start(spec, async (identify) => {
            identify("failed");
            throw new TypeError("the launch failed");
        })
        .then(
            () => "started",
            (error: Error) => error.message,
        );
    const afterFailure = registry.identify("failed");

    // start, then stop it, looking it up while it drains and after
    await registry.start(spec, async (identify) => {
        identify("second");

        return { spec, secret: "second" };
    });
    const draining: unknown[] = [];
    await registry.stop(spec.instanceId, async (running) => {
        draining.push(running, registry.isRunning(spec.instanceId), registry.identify("second"));
    });

    expect([failed, afterFailure, draining, registry.identify("second")]).toEqual([
        "the launch failed",
        undefined,
        [{ spec, secret: "second" }, false, spec],
        undefined,
    ]);
});

test("forget the current instance", async () => {
    // start, stop and start again
    const registry = new InstanceRegistry<Running>("test", testSimulation().telemetry);
    const first = { spec, secret: "first" };
    const second = { spec, secret: "second" };
    await registry.start(spec, async () => first);
    await registry.stop(spec.instanceId, async () => {});
    await registry.start(spec, async () => second);

    const exit = { code: 1 };
    const exited = registry.exited(spec.instanceId);
    expect([
        registry.forget(first, exit),
        registry.list(),
        registry.forget(second, exit),
        await exited,
    ]).toEqual([false, [second], true, exit]);
});

test("forget an instance whose workload is gone", async () => {
    // start an instance, then answer as its workload and as another server
    const registry = new InstanceRegistry<Running>("test", testSimulation().telemetry);
    const running = { spec, secret: "first" };
    await registry.start(spec, async () => running);
    const isKept: boolean[] = [];
    for (const answer of [
        new Response("done"),
        new Response("overloaded", { status: 503 }),
        Response.json(MachineError.of("SPACE_UNAVAILABLE", "space is unavailable: starting"), {
            status: 503,
        }),
    ]) {
        await registry.observe(running, answer);
        isKept.push(registry.isRunning(spec.instanceId));
    }

    // answer as a host that runs no workload, passing the answer on
    const exited = registry.exited(spec.instanceId);
    const gone = CallError.response(
        MachineError.of("WORKLOAD_UNAVAILABLE", "workload is unavailable: none runs here"),
        testSimulation().telemetry,
    );
    const passed = await registry.observe(running, gone);

    expect({
        isKept,
        isRunning: registry.isRunning(spec.instanceId),
        exit: InstanceExit.describe(await exited),
        passed: (await Failure.read(passed)).message,
    }).toEqual({
        isKept: [true, true, true],
        isRunning: false,
        exit: "the workload failed: workload is unavailable: none runs here",
        passed: "workload is unavailable: none runs here",
    });
});

test("bind own resources by name", async () => {
    // describe an instance binding a database and an installation its package calls, in a world of its own
    const world = testSimulation().environment("test");
    const build = await MemoryBuild.write(new Map(), { role: "app", package: notes }, world.crypto);
    const scope = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000f4");
    const database = {
        id: ResourceId.parse("resource-01996ab0-0000-7000-8000-0000000000e5"),
        scope,
        kind: "database",
        spec: {},
        reference: "file:///spaces/main.db",
        packageId: notes.id,
        name: "main",
        provider: "sqlite",
    };
    const dependency = {
        ...database,
        id: ResourceId.parse("resource-01996ab0-0000-7000-8000-0000000000e9"),
        kind: "installation",
        spec: { package: notes.id },
        reference: "notes",
        name: "notes",
        provider: "http",
    };
    const bound: InstanceSpec = {
        code: "image",
        ...spec,
        installationId: schema
            .identifier("installation")
            .parse("installation-01996ab0-0000-7000-8000-0000000000f1"),
        name: "notes",
        deploymentId: schema
            .identifier("deployment")
            .parse("deployment-01996ab0-0000-7000-8000-0000000000f3"),
        output: "bun",
        workload: "main",
        kind: "call",
        scope,
        build,
        image: IMAGE,
        settings: {},
        sandbox: {},
        directories: [],
        served: [],
        installations: [],
        resources: [database, dependency],
    };
    const options = {
        egress: EGRESS,
        url: "https://notes--home.test",
        universe: "https://destack.test",
        telemetry: { delay: 5000 },
        identity: await testKeys(world),
        random: world.random,
        development: null,
    };

    // start it, then refuse a spec binding a resource of another package
    const started = await InstanceSpec.start(bound, options);
    const foreign = await refusal(
        InstanceSpec.start({ ...bound, resources: [{ ...database, packageId: other }] }, options),
    );

    // bind the database at its URL and the installation at the egress, proven by the instance's secret
    expect([started.bindings, foreign]).toEqual([
        {
            main: {
                resource: database.id,
                kind: "database",
                provider: "sqlite",
                reference: "file:///spaces/main.db",
            },
            notes: {
                resource: dependency.id,
                kind: "installation",
                provider: "http",
                reference: `${EGRESS}/notes`,
                credential: started.secret,
                scope,
            },
        },
        [
            "PRECONDITION_FAILED",
            "RESOURCE_BLOCKED",
            `cannot bind resource '${database.id}': does not bind a resource of '${notes.name}'`,
        ],
    ]);
});

test("refuse a runner in a later format, and a runner that refuses the start", async () => {
    // answer a start as a later runner does, then as a runner refusing the host's format does
    const range = `this reads 'destack.object.workload/${WORKLOAD_FORMAT.oldest}' to '${WORKLOAD_FORMAT.tag}'`;
    const later = `destack.object.workload/${WORKLOAD_FORMAT.current + 1}`;
    const earlier = `format '${WORKLOAD_FORMAT.tag}' is not supported: this reads '${later}' to '${later}'`;
    const answers = [{ format: later }, { refusal: earlier }];
    const refused = await Promise.all(
        answers.map((answer) => refusal((async () => WorkloadRequest.requireReady(answer))())),
    );

    // expect each refusal to state the format and the range of the side that refuses
    expect(refused).toEqual([
        [
            "NOT_IMPLEMENTED",
            "RUNNER_UNSUPPORTED",
            `runner is not supported: format '${later}' is not supported: ${range}`,
        ],
        ["NOT_IMPLEMENTED", "RUNNER_UNSUPPORTED", `runner is not supported: ${earlier}`],
    ]);
});

test("start a standby instance with its first open", async () => {
    // start an unproven handler workload eagerly so a broken revision fails deployment
    const registry = new InstanceRegistry<{
        readonly spec: Pick<InstanceSpec, "instanceId" | "isStandby">;
        readonly secret: string;
    }>("test", testSimulation().telemetry);
    let eagerLaunches = 0;
    const unprovenId = schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000f8");
    const unproven = { instanceId: unprovenId, isStandby: false };
    await registry.start(unproven, async () => {
        eagerLaunches += 1;

        return { spec: unproven, secret: "eager" };
    });

    // register a proven handler workload on standby without launching it eagerly
    const handler = { ...spec, isStandby: true };
    let launches = 0;
    const gate = Promise.withResolvers<void>();
    await registry.start(handler, async () => {
        launches += 1;
        await gate.promise;

        return { spec: handler, secret: "lazy" };
    });
    const beforeOpen = { isRunning: registry.isRunning(handler.instanceId), launches };

    // coalesce concurrent opens into one launch
    const first = registry.open(handler.instanceId);
    const second = registry.open(handler.instanceId);
    gate.resolve();
    const [openedFirst, openedSecond] = await Promise.all([first, second]);

    // stop a standby handler before open without launching or draining
    let drains = 0;
    const idleId = schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000f9");
    const idle = { instanceId: idleId, isStandby: true };
    await registry.start(idle, async () => {
        launches += 1;

        return { spec: idle, secret: "idle" };
    });
    await registry.stop(idleId, async () => {
        drains += 1;
    });

    // resolve exited on failed first open, then recover on an eager retry start
    const failingId = schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000fa");
    const failing = { instanceId: failingId, isStandby: true };
    await registry.start(failing, async () => {
        throw MachineError.of("WORKLOAD_UNAVAILABLE", "workload is unavailable: did not start");
    });
    const exited = registry.exited(failingId);
    const failed = await refusal(registry.open(failingId));
    const exit = InstanceExit.describe(await exited);
    await registry.start({ ...failing, isStandby: false }, async () => ({
        spec: { ...failing, isStandby: false },
        secret: "recovered",
    }));
    const recovered = await registry.open(failingId);

    expect({
        eagerLaunches,
        beforeOpen,
        launches,
        drains,
        secrets: [openedFirst.secret, openedSecond.secret],
        failed,
        exit,
        recovered: recovered.secret,
    }).toEqual({
        eagerLaunches: 1,
        beforeOpen: { isRunning: true, launches: 0 },
        launches: 1,
        drains: 0,
        secrets: ["lazy", "lazy"],
        failed: [
            "SERVICE_UNAVAILABLE",
            "WORKLOAD_UNAVAILABLE",
            "workload is unavailable: did not start",
        ],
        exit: "the workload failed: workload is unavailable: did not start",
        recovered: "recovered",
    });
});

test("put a running handler back on standby and relaunch on open", async () => {
    // start a handler eagerly, then put it to sleep and wake it on the next open
    const simulation = testSimulation();
    const registry = new InstanceRegistry<Running>(
        "process",
        simulation.environment("machine").telemetry,
    );
    const instanceId = schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000fb");
    const handlerSpec = { instanceId, isStandby: false };
    let launches = 0;
    let drains = 0;
    await registry.start(handlerSpec, async (identify) => {
        launches += 1;
        const secret = `secret-${launches}`;
        identify(secret);

        return { spec: handlerSpec, secret };
    });

    // sleep drains the runner, clears its secret, and keeps the instance in standby without exiting
    let hasExited = false;
    void registry.exited(instanceId).then(() => {
        hasExited = true;
    });
    const slept = await registry.sleep(instanceId, async () => {
        drains += 1;
    });
    const afterSleep = {
        slept,
        isRunning: registry.isRunning(instanceId),
        oldSecret: registry.identify("secret-1"),
        listed: registry.list().length,
        hasExited,
    };

    // next open relaunches a fresh runner
    const reopened = await registry.open(instanceId);

    expect({
        afterSleep,
        launches,
        drains,
        reopenedSecret: reopened.secret,
        newSecret: registry.identify(reopened.secret)?.instanceId,
    }).toEqual({
        afterSleep: {
            slept: true,
            isRunning: true,
            oldSecret: undefined,
            listed: 0,
            hasExited: false,
        },
        launches: 2,
        drains: 1,
        reopenedSecret: "secret-2",
        newSecret: instanceId,
    });
});
