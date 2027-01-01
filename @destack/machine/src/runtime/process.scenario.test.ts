import { Deadline, waitAborted } from "@destack/environment";
import { LocalBuildStore } from "@destack/build/store";
import { BuildImage, BuildLayer } from "@destack/package/manifest";
import type { InstanceExit } from "../runtime/runtime.ts";
import { Program } from "@destack/package/bun";
import { testHost } from "@destack/test/host";
import { MemoryBuild } from "@destack/package/manifest";
import { ResourceId } from "@destack/resource";
import { join } from "node:path";
import { expect, onTestFailed, onTestFinished, refusal, test } from "@destack/test";
import { Caller, CALLER_HEADER, principal } from "@destack/access";
import { PackageId } from "@destack/package";
import { type JsonObject, type JsonValue, schema } from "@destack/schema";
import { PackageMount } from "@destack/object";
import { type RunImport, WORKLOAD_FORMAT } from "@destack/object/workload";
import { Scope } from "@destack/sync";
import { ProcessRuntime } from "./process.ts";
import type { InstanceSpec } from "../runtime/runtime.ts";
import { testKeys, testSimulation } from "@destack/object/test";
import { testStore } from "@destack/build/test";

/** The package the runner's build belongs to. */
const PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000e7");

/** When the fixture's sessions were verified: 16 October 2026, UTC. */
const VERIFIED_AT = Date.UTC(2026, 9, 16);

/** The mount of the package's service below the installation. */
const MOUNT = PackageMount.path(PACKAGE);

/** The echo of a forwarded call: the runner's secret beside what the runner saw. */
const CallEcho = schema.looseObject({ secret: schema.string() });

/** The echo of a delivered request. */
const DeliveryEcho = schema.looseObject({
    path: schema.string(),
    isForwarded: schema.boolean(),
    caller: schema.unknown(),
});

/** A workload runner serving its start and its forwarded requests back, and crashing on request. */
const ECHO_RUNNER = `
import { appendFileSync } from "node:fs";
appendFileSync(process.env.HOME + "/starts", "start\\n");
const lines = console[Symbol.asyncIterator]();
const start = JSON.parse((await lines.next()).value);
const server = Bun.serve({
    unix: process.env.DESTACK_SERVER_SOCKET,
    fetch: async (request) => {
        if (new URL(request.url).pathname.endsWith("/crash")) {
            process.exit(3);
        }
        return Response.json({
            method: request.method,
            body: await request.text(),
            path: new URL(request.url).pathname,
            isForwarded: request.headers.get("authorization") === "Bearer " + start.secret,
            caller: JSON.parse(request.headers.get("${CALLER_HEADER}") ?? "null")?.caller.subject.id ?? null,
            scope: start.scope,
            installation: start.installation,
            bindings: start.bindings,
            egress: start.egress,
            secret: start.secret,
        });
    },
});
console.log(JSON.stringify({ format: "${WORKLOAD_FORMAT.tag}" }));
`;

/** More than the idle time of a handler, which is a minute. */
const IDLE_MILLISECONDS = 90_000;

/** A handler that answers its process id, at `/stream` until the call to `/end`. */
const STREAM_RUNNER = `
const lines = console[Symbol.asyncIterator]();
await lines.next();
const ended = Promise.withResolvers();
Bun.serve({
    unix: process.env.DESTACK_SERVER_SOCKET,
    fetch: (request) => {
        if (new URL(request.url).pathname.endsWith("/end")) {
            ended.resolve();
            return new Response(String(process.pid));
        }
        return new Response(async function* () {
            yield process.pid + " ";
            await ended.promise;
            yield String(process.pid);
        });
    },
});
console.log(JSON.stringify({ format: "${WORKLOAD_FORMAT.tag}" }));
`;

/** Collect the lines the instances write, printed once the test fails. */
function outputOf(): (spec: InstanceSpec, line: string) => void {
    const lines: string[] = [];
    onTestFailed(() => testHost().process.stderr.writeSync(lines.join("")));

    return (spec, line) => lines.push(`${spec.name}: ${line}\n`);
}

/** Write a fixture build's authored package.json, which a placed tree reads. */
function authored(
    name: string,
    dependencies: Readonly<Record<string, string>> = {},
): [string, Uint8Array<ArrayBuffer>] {
    const json = { name, version: "2026.9.0", type: "module", exports: {}, dependencies };

    return ["package.json", new TextEncoder().encode(JSON.stringify(json))];
}

/** Open a runtime with the spec of an instance that a runner's source serves. */
async function openRunner(runner: string, kind: InstanceSpec["kind"]) {
    // spec instances below a scratch directory, keyed from a world of their own
    const simulation = testSimulation();
    const world = simulation.environment("runtime");
    const directory = await world.files.makeTemporaryDirectory("destack-runtime-");
    onTestFinished(() => world.files.remove(directory, { recursive: true }));
    const packages = await testStore(world);
    onTestFinished(() => packages[Symbol.asyncDispose]());
    const runtime = new ProcessRuntime({
        isolation: "sandbox",
        isPublicOnly: false,
        program: Program.of({}, world.process.loader),
        environment: world,
        identity: async () => testKeys(world),
        directory,
        packages,
        egress: () => "http://127.0.0.1:7470/.destack/workload/egress",
        workloadTelemetry: { delay: 5000 },
        url: async () => "http://127.0.0.1:7470/installation",
        universe: async () => "https://destack.test",
        output: outputOf(),
    });
    onTestFinished(() => runtime.close());

    // spec a build with the runner in its server output
    const files = new Map([
        ["bun/workload.js", new TextEncoder().encode(runner)],
        authored("@example/notes"),
    ]);
    const build = await MemoryBuild.write(
        files,
        {
            role: "app",
            package: { id: PACKAGE, name: "@example/notes", version: "2026.9.0" },
            outputs: {
                bun: {
                    runtime: "bun",
                    emit: true,
                    workloads: {
                        notes: {
                            kind: "call",
                            entrypoint: "./workload/notes",
                            packages: [],
                            resources: [],
                            secrets: [],
                            compute: {},
                            sandbox: {},
                        },
                    },
                    views: {},
                    directory: "bun",
                    exports: {
                        "./workload/notes": {
                            path: "bun/workload.js",
                            imports: [],
                            stylesheets: [],
                            assets: [],
                        },
                    },
                    peers: {},
                },
            },
        },
        world.crypto,
    );
    const scope = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000e4");
    const instanceId = schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000e2");
    const board = "board";
    const boardSpace = schema
        .identifier("space")
        .parse("space-01996ab0-0000-7000-8000-0000000000eb");
    const image = await packages.putImage(BuildImage.of(await packages.put(build)));
    const spec: InstanceSpec = {
        code: "image",
        settings: {},
        instanceId,
        installationId: schema
            .identifier("installation")
            .parse("installation-01996ab0-0000-7000-8000-0000000000e1"),
        name: "notes",
        deploymentId: schema
            .identifier("deployment")
            .parse("deployment-01996ab0-0000-7000-8000-0000000000e3"),
        build,
        image,
        output: "bun",
        workload: "notes",
        kind,
        sandbox: {},
        directories: [],
        served: [],
        installations: [
            {
                packageId: PACKAGE,
                name: "board",
                package: PACKAGE,
                installation: board,
                scope: boardSpace,
            },
        ],
        scope,
        resources: [
            {
                id: ResourceId.parse("resource-01996ab0-0000-7000-8000-0000000000e5"),
                scope,
                kind: "database",
                spec: {},
                reference: "file:///spaces/main.db",
                packageId: PACKAGE,
                name: "main",
                provider: "sqlite",
            },
            {
                id: ResourceId.parse("resource-01996ab0-0000-7000-8000-0000000000e9"),
                scope,
                kind: "installation",
                spec: { package: PACKAGE },
                reference: "notes",
                packageId: PACKAGE,
                name: "notes",
                provider: "http",
            },
        ],
    };
    const owner = principal.user.reference(Scope.universe.id, "user-owner");
    const authentication = {
        caller: Caller.of(owner),
        credential: {
            kind: "session",
            id: "fixture",
            audience: PACKAGE,
            verifiedAt: VERIFIED_AT,
            expiresAt: VERIFIED_AT + 60_000,
        },
    };

    return {
        simulation,
        world,
        directory,
        runtime,
        spec,
        instanceId,
        authentication,
        scope,
        board,
        boardSpace,
    };
}

test("run an instance as a process", async () => {
    // spec the echo runner, and collect the exits
    const opened = await openRunner(ECHO_RUNNER, "call");
    const { world, directory, runtime, spec, instanceId, authentication } = opened;
    const { scope, board, boardSpace } = opened;
    const exits: InstanceExit[] = [];
    const exit = Promise.withResolvers<void>();
    const echo = async (path: string) =>
        CallEcho.parse(
            await (
                await runtime.fetch(
                    instanceId,
                    `${MOUNT}${path}`,
                    new Request(`http://notes.test${path}`, {
                        method: "POST",
                        body: '{"after":1}',
                    }),
                    authentication,
                )
            ).json(),
        );

    // start twice at once and again and identify the one process by its runner's secret
    await Promise.all([runtime.start(spec), runtime.start(spec)]);
    await runtime.start(spec);
    void runtime.exited(instanceId).then((ended) => {
        exits.push(ended);
        exit.resolve();
    });
    const starts = await world.files.readTextFile(
        join(directory, spec.installationId, "data", "starts"),
    );
    const { secret, ...answered } = await echo("/store/stream");
    const identified = [runtime.identify(secret)?.instanceId, runtime.identify("other")];
    const delivered = DeliveryEcho.parse(
        await (
            await runtime.deliver(
                instanceId,
                `${MOUNT}/webhooks/pushes/notes`,
                new Request(`http://notes.test${MOUNT}/webhooks/pushes/notes`, {
                    method: "POST",
                    headers: {
                        [CALLER_HEADER]: JSON.stringify(authentication),
                        cookie: "session=forged",
                    },
                    body: "{}",
                }),
            )
        ).json(),
    );

    // report a crash to the machine and serve nothing afterwards
    await expect(
        runtime.fetch(
            instanceId,
            `${MOUNT}/crash`,
            new Request("http://notes.test/crash"),
            authentication,
        ),
    ).rejects.toBeInstanceOf(TypeError);
    await exit.promise;
    expect(exits).toEqual([{ code: 3 }]);
    const isRunning = runtime.isRunning(instanceId);

    expect({
        delivered: [delivered.path, delivered.isForwarded, delivered.caller],
        answered,
        identified,
        isRunning,
        starts,
    }).toEqual({
        delivered: [`/${PACKAGE}/webhooks/pushes/notes`, true, null],
        answered: {
            method: "POST",
            body: '{"after":1}',
            path: `/${PACKAGE}/store/stream`,
            isForwarded: true,
            caller: "user-owner",
            scope,
            installation: spec.installationId,
            bindings: {
                main: {
                    resource: "resource-01996ab0-0000-7000-8000-0000000000e5",
                    kind: "database",
                    provider: "sqlite",
                    reference: "file:///spaces/main.db",
                },
                notes: {
                    resource: "resource-01996ab0-0000-7000-8000-0000000000e9",
                    kind: "installation",
                    provider: "http",
                    reference: "http://127.0.0.1:7470/.destack/workload/egress/notes",
                    credential: secret,
                    scope,
                },
                board: {
                    resource: board,
                    kind: "installation",
                    provider: "http",
                    reference: `http://127.0.0.1:7470/.destack/workload/egress/${board}--${boardSpace}${MOUNT}`,
                    credential: secret,
                    scope: boardSpace,
                },
            },
            egress: "http://127.0.0.1:7470/.destack/workload/egress",
        },
        identified: [instanceId, undefined],
        isRunning: false,
        starts: "start\n",
    });
});

test("sleep a handler after the last answer", async () => {
    // open a handler whose answer ends on a later call
    const opened = await openRunner(STREAM_RUNNER, "handler");
    const { simulation, runtime, spec, instanceId, authentication } = opened;
    const send = async (path: string) =>
        await runtime.fetch(
            instanceId,
            `${MOUNT}${path}`,
            new Request(`http://notes.test${path}`),
            authentication,
        );
    await runtime.start(spec);

    // pass the idle time during an answer, then end the answer
    const streamed = await send("/stream");
    await simulation.jump(simulation.clock.now() + IDLE_MILLISECONDS);
    const first = await (await send("/end")).text();
    const text = await streamed.text();

    // pass the idle time without an answer, then wake the handler
    await simulation.idle();
    await simulation.jump(simulation.clock.now() + IDLE_MILLISECONDS);
    await simulation.idle();
    const second = await (await send("/end")).text();
    expect({ text, isWoken: first !== second }).toEqual({
        text: `${first} ${first}`,
        isWoken: true,
    });
});

/** The path of the exports the runs call. */
const RUNS_PATH = "bun/index.js";

/** Serve a build whose exports call imports, each run in a sandbox. */
async function openRuns() {
    // keep the builds in a store
    const simulation = testSimulation();
    const world = simulation.environment("runtime");
    const directory = await world.files.makeTemporaryDirectory("destack-runtime-");
    onTestFinished(() => world.files.remove(directory, { recursive: true }));
    const packages = await testStore(world);
    onTestFinished(() => packages[Symbol.asyncDispose]());
    const stored = async (
        name: string,
        role: "app" | "builtin",
        index: number,
        source: string,
        imports: readonly string[],
        dependencies: Readonly<Record<string, string>>,
    ) => {
        const id = PackageId.parse(`package-01996ab0-0000-7000-8000-0000000002b${index}`);
        const build = await MemoryBuild.write(
            new Map([
                ["bun/index.js", new TextEncoder().encode(source)],
                authored(name, dependencies),
            ]),
            {
                role,
                package: { id, name, version: "2026.9.0" },
                outputs: {
                    bun: {
                        runtime: "bun",
                        emit: true,
                        workloads: {},
                        views: {},
                        directory: "bun",
                        exports: {
                            ".": {
                                path: "bun/index.js",
                                imports: [...imports],
                                stylesheets: [],
                                assets: [],
                            },
                        },
                        peers: {},
                    },
                },
            },
            world.crypto,
        );

        return await packages.put(build);
    };
    const kit = await stored(
        "@example/kit",
        "builtin",
        1,
        'export const marker = "kit";\n',
        [],
        {},
    );
    const app = await stored(
        "@example/notes",
        "app",
        2,
        `import { marker } from "@example/kit";
        export function describe() { return marker; }
        export async function converse(names, call) {
            console.log("greeting");
            const greeted = await Promise.all(names.map((name) => call("greet", { name })));
            const refused = [];
            for (const name of ["leave", "fail"]) {
                refused.push(await call(name, {}).then(() => "called", ({ message }) => message));
            }
            return { greeted, refused };
        }
        export async function ramble(call) {
            for (;;) { await call("greet", { name: "Ada" }).catch(() => {}); }
        }
        export async function leave(call) {
            void call("write", {}).catch(() => {});
            await call("greet", { name: "Ada" });
            return "left";
        }
        export async function wait(call) { return await call("write", {}); }
        export async function crowd(call) {
            return await Promise.all(Array.from({ length: 40 }, () => call("count", {})));
        }
        export async function misread() { throw new TypeError("cannot read 'Dentist on Monday'"); }
        export async function shout() { process.stdout.write("hello\\n"); return null; }
        export async function flood() {
            for (;;) { await new Promise((resolve) => process.stdout.write("x".repeat(1024 * 1024), resolve)); }
        }
        export async function outside() { return await fetch("http://127.0.0.1:7470").then(({ status }) => status, () => "refused"); }
        `,
        ["@example/kit"],
        { "@example/kit": "2026.9.0" },
    );

    // link the app to the kit's build in its image
    const image = await packages.putImage(
        BuildImage.of(app, { [app]: { "@example/kit": kit }, [kit]: {} }),
    );
    const runtime = new ProcessRuntime({
        isolation: "sandbox",
        isPublicOnly: false,
        program: Program.of({}, world.process.loader),
        environment: world,
        identity: async () => testKeys(world),
        directory,
        packages,
        egress: () => "http://127.0.0.1:7470/.destack/workload/egress",
        workloadTelemetry: { delay: 5000 },
        url: async () => "http://127.0.0.1:7470/installation",
        universe: async () => "https://destack.test",
        output: outputOf(),
    });
    onTestFinished(() => runtime.close());

    return {
        simulation,
        world,
        run: async (
            name: string,
            input: readonly JsonValue[] = [],
            imports: Readonly<Record<string, RunImport>> = {},
        ) => await runtime.run(image, RUNS_PATH, name, input, imports),
    };
}

/** Greet by name. */
const greet = async ({ name }: JsonObject) => `Hello ${schema.string().parse(name)}`;

/** Fail. */
const fail = async () => await Promise.reject(new TypeError("the host is late"));

/** Describe the refusal of a run that exceeds a limit. */
const exhausted = (name: string, limit: string) => [
    "TOO_MANY_REQUESTS",
    "RUN_EXHAUSTED",
    `run of '${name}' exceeds ${limit}`,
];

/** Make an import that writes until its run ends and a little longer, telling when it does. */
function writer() {
    const started = Promise.withResolvers<void>();
    const settled: string[] = [];

    return {
        started: started.promise,
        settled,
        write: async (_input: JsonObject, signal: AbortSignal) => {
            started.resolve();
            await waitAborted(signal);
            await testHost().clock.sleep(10);
            settled.push("write");

            return null;
        },
    };
}

test("run an export with the packages its image links, off the network", async () => {
    const { run } = await openRuns();
    expect([await run("describe"), await run("outside")]).toEqual(["kit", 403]);
});

test("call imports from a run, refusing one it does not have", async () => {
    const { run } = await openRuns();
    expect(await run("converse", [["Ada", "Ben"]], { greet, fail })).toEqual({
        greeted: ["Hello Ada", "Hello Ben"],
        refused: ["call is forbidden: the run has no import 'leave'", "the host is late"],
    });
});

test("run eight calls of a run at once", async () => {
    // hold the calls until eight run, and note how many run as each starts
    const { run } = await openRuns();
    const full = Promise.withResolvers<void>();
    const counts: number[] = [];
    let running = 0;
    const count = async () => {
        running += 1;
        counts.push(running);
        if (running === 8) {
            full.resolve();
        }
        await full.promise;
        running -= 1;

        return null;
    };
    await run("crowd", [], { count });
    expect([counts.length, Math.max(...counts)]).toEqual([40, 8]);
});

test("end a run that calls or writes without end, or writes over its calls", async () => {
    const { run } = await openRuns();
    expect([
        await refusal(run("ramble", [], { greet })),
        await refusal(run("flood")),
        await refusal(run("shout")),
    ]).toEqual([
        exhausted("ramble", "1000 calls"),
        exhausted("flood", "67108864 bytes"),
        [
            "BAD_REQUEST",
            "MODULE_INVALID",
            "module of 'shout' is invalid: must not write to its standard output",
        ],
    ]);
});

test("log where a run failed, without its message", async () => {
    // fail with a message that has content
    const { simulation, run } = await openRuns();
    const [code, reason] = await refusal(run("misread"));
    const { logs } = simulation.telemetry;
    const failed = logs.filter(({ eventName }) => eventName === "destack.run.failed");

    expect({ code, reason, logged: failed.map(({ attributes }) => attributes) }).toEqual({
        code: "BAD_GATEWAY",
        reason: "RUNTIME_UNREACHABLE",
        logged: [
            {
                "destack.run.export": "misread",
                "code.stacktrace": "at misread (bun/index.js:24:53)\nat [eval]:33:30",
            },
        ],
    });
});

test("settle a call before its run ends", async () => {
    // cancel a run at its deadline while it waits for a call
    const { world, run } = await openRuns();
    const { started, settled, write } = writer();
    const { context } = world.telemetry;
    const cancel = new AbortController();
    const deadline = new Deadline(world.clock.now(), cancel.signal, world.clock);
    const waited = context.with(Deadline.set(context.active(), deadline), () =>
        run("wait", [], { write }).catch(String),
    );
    await started;
    cancel.abort(new DOMException("passed", "TimeoutError"));
    expect([await waited, [...settled]]).toEqual([
        "TimeoutError: run of 'wait' exceeded its deadline",
        ["write"],
    ]);

    // return from one that leaves a call
    expect([await run("leave", [], { greet, write }), settled]).toEqual([
        "left",
        ["write", "write"],
    ]);
});

/** A workload runner answering each request with the status of a fetch of the URL it names. */
const FETCH_RUNNER = `
const lines = console[Symbol.asyncIterator]();
await lines.next();
const server = Bun.serve({
    unix: process.env.DESTACK_SERVER_SOCKET,
    fetch: async (request) => {
        const target = new URL(request.url).searchParams.get("target");
        const response = await fetch(target, { signal: AbortSignal.timeout(2000) });
        return Response.json({ status: response.status, text: response.ok ? await response.text() : null });
    },
});
console.log(JSON.stringify({ format: "${WORKLOAD_FORMAT.tag}" }));
`;

/** The answer of the fetching runner. */
const FetchEcho = schema.object({ status: schema.number(), text: schema.string().nullable() });

test("deny undeclared hosts", async () => {
    // serve two loopback hosts, keyed from a world of their own
    const world = testSimulation().environment("runtime");
    const directory = await world.files.makeTemporaryDirectory("destack-runtime-");
    onTestFinished(() => world.files.remove(directory, { recursive: true }));
    const allowed = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response("allowed"),
    });
    const denied = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response("denied"),
    });
    onTestFinished(() => allowed.stop(true));
    onTestFinished(() => denied.stop(true));
    const packages = await testStore(world);
    onTestFinished(() => packages[Symbol.asyncDispose]());
    const runtime = new ProcessRuntime({
        isolation: "sandbox",
        isPublicOnly: false,
        program: Program.of({}, world.process.loader),
        environment: world,
        identity: async () => testKeys(world),
        directory,
        packages,
        egress: () => "http://127.0.0.1:7470/.destack/workload/egress",
        workloadTelemetry: { delay: 5000 },
        url: async () => "http://127.0.0.1:7470/installation",
        universe: async () => "https://destack.test",
        output: outputOf(),
    });
    onTestFinished(() => runtime.close());

    // spec a workload granted the one host
    const workload = {
        kind: "call" as const,
        entrypoint: "./workload/fetch",
        packages: [],
        resources: [],
        secrets: [],
        compute: {},
        sandbox: {},
    };
    const build = await MemoryBuild.write(
        new Map([
            ["bun/workload.js", new TextEncoder().encode(FETCH_RUNNER)],
            authored("@example/fetch"),
        ]),
        {
            role: "app",
            package: { id: PACKAGE, name: "@example/fetch", version: "2026.10.0" },
            outputs: {
                bun: {
                    runtime: "bun",
                    emit: true,
                    workloads: { fetch: workload },
                    views: {},
                    directory: "bun",
                    exports: {
                        "./workload/fetch": {
                            path: "bun/workload.js",
                            imports: [],
                            stylesheets: [],
                            assets: [],
                        },
                    },
                    peers: {},
                },
            },
        },
        world.crypto,
    );
    const scope = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d4");
    const instanceId = schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000d2");
    const image = await packages.putImage(BuildImage.of(await packages.put(build)));
    const spec: InstanceSpec = {
        code: "image",
        settings: {},
        instanceId,
        installationId: schema
            .identifier("installation")
            .parse("installation-01996ab0-0000-7000-8000-0000000000d1"),
        name: "notes",
        deploymentId: schema
            .identifier("deployment")
            .parse("deployment-01996ab0-0000-7000-8000-0000000000d3"),
        build,
        image,
        output: "bun",
        workload: "fetch",
        kind: "call",
        scope,
        sandbox: {
            network: { connect: [allowed.url.host] },
        },
        directories: [],
        served: [],
        installations: [],
        resources: [],
    };
    const owner = principal.user.reference(Scope.universe.id, "user-owner");
    const authentication = {
        caller: Caller.of(owner),
        credential: {
            kind: "session",
            id: "fixture",
            audience: PACKAGE,
            verifiedAt: VERIFIED_AT,
            expiresAt: VERIFIED_AT + 60_000,
        },
    };

    // fetch both hosts from the workload
    await runtime.start(spec);
    const call = async (target: URL) =>
        FetchEcho.parse(
            await (
                await runtime.fetch(
                    instanceId,
                    `${MOUNT}/fetch?target=${encodeURIComponent(target.href)}`,
                    new Request("http://fetch.test/fetch"),
                    authentication,
                )
            ).json(),
        );
    const answers = [await call(allowed.url), await call(denied.url)];

    // refuse a workload granted any host before it starts
    const anyHost = runtime.start({
        ...spec,
        instanceId: schema
            .identifier("instance")
            .parse("instance-01996ab0-0000-7000-8000-0000000000d6"),
        sandbox: { network: { connect: ["*"] } },
    });
    expect(await refusal(anyHost)).toEqual([
        "BAD_REQUEST",
        "ABILITY_INVALID",
        "connect ability is invalid: connecting to any host is not enforced by this machine's sandbox, which allows listed hosts only",
    ]);
    expect(answers).toEqual([
        { status: 200, text: "allowed" },
        { status: 403, text: null },
    ]);
});

test("call a shared package's export", async () => {
    // share one package's server, and a module only another export imports
    const world = testSimulation().environment("runtime");
    const directory = await world.files.makeTemporaryDirectory("destack-runtime-");
    onTestFinished(() => world.files.remove(directory, { recursive: true }));
    const packages = await testStore(world);
    onTestFinished(() => packages[Symbol.asyncDispose]());
    const own = { marker: "own", describe: () => "own" };
    const runtime = new ProcessRuntime({
        isolation: "sandbox",
        isPublicOnly: false,
        program: Program.of(
            {
                "@example/shared/server": async () => own,
                "@example/shared/tools": async () => {
                    throw new Error("loaded the tools");
                },
            },
            world.process.loader,
        ),
        environment: world,
        identity: async () => testKeys(world),
        directory,
        packages,
        egress: () => "http://127.0.0.1:7470/.destack/workload/egress",
        workloadTelemetry: { delay: 5000 },
        url: async () => "http://127.0.0.1:7470/installation",
        universe: async () => "https://destack.test",
        output: outputOf(),
    });
    onTestFinished(() => runtime.close());
    const stored = async (name: string, index: number) => {
        const files = new Map([
            [
                "bun/server.js",
                new TextEncoder().encode(
                    'export const marker = "placed";\nexport const later = () => import("@example/shared/server");\n',
                ),
            ],
            authored(name),
        ]);
        const id = PackageId.parse(`package-01996ab0-0000-7000-8000-0000000001a${index}`);
        const build = await MemoryBuild.write(
            files,
            {
                role: "app",
                package: { id, name, version: "2026.9.0" },
                outputs: {
                    bun: {
                        runtime: "bun",
                        emit: true,
                        workloads: {},
                        views: {},
                        directory: "bun",
                        exports: {
                            "./server": {
                                path: "bun/server.js",
                                imports: ["@example/shared/server"],
                                stylesheets: [],
                                assets: [],
                            },
                            "./tools": {
                                path: "bun/server.js",
                                imports: ["@example/shared/tools"],
                                stylesheets: [],
                                assets: [],
                            },
                        },
                        peers: {},
                    },
                },
            },
            world.crypto,
        );

        const root = await packages.put(build);

        return await packages.putImage(BuildImage.of(root));
    };
    const [shared, other] = [await stored("@example/shared", 1), await stored("@example/other", 2)];

    // answer the shared one with the machine's instance, and load the other from its placed build
    const imported = [
        await runtime.import(shared, "./server"),
        await runtime.import(other, "./server"),
    ];

    // import the shared one on demand from the placed build
    const placed = schema
        .looseObject({ marker: schema.string(), later: schema.instanceof(Function) })
        .parse(imported[1]);
    const later = schema
        .looseObject({ marker: schema.string(), describe: schema.instanceof(Function) })
        .parse(await Reflect.apply(placed.later, undefined, []));

    // call the shared one's export in the machine's instance too, which a sandbox could not load
    const called = await runtime.run(shared, "bun/server.js", "describe", [], {});
    expect([imported[0] === own, placed.marker, later.describe === own.describe, called]).toEqual([
        true,
        "placed",
        true,
        "own",
    ]);
});

test("share the modules that a placed builtin imports", async () => {
    // write a package whose server imports one module and exports it
    const world = testSimulation().environment("runtime");
    const directory = await world.files.makeTemporaryDirectory("destack-runtime-");
    onTestFinished(() => world.files.remove(directory, { recursive: true }));
    const written = async (role: "app" | "builtin", name: string, index: number, from: string) => {
        const id = PackageId.parse(`package-01996ab0-0000-7000-8000-0000000001b${index}`);
        const requires = { [from.split("/").slice(0, 2).join("/")]: "2026.9.0" };
        const script = `export { shared } from "${from}";\n`;

        return await MemoryBuild.write(
            new Map([["bun/server.js", new TextEncoder().encode(script)], authored(name)]),
            {
                role,
                package: { id, name, version: "2026.9.0" },
                requires: role === "app" ? requires : {},
                outputs: {
                    bun: {
                        runtime: "bun",
                        emit: true,
                        workloads: {},
                        views: {},
                        directory: "bun",
                        exports: {
                            "./server": {
                                path: "bun/server.js",
                                imports: [from],
                                stylesheets: [],
                                assets: [],
                            },
                        },
                        peers: {},
                    },
                },
            },
            world.crypto,
        );
    };

    // ship a builtin that the program does not share in a layer, and an app that requires it
    await using distributor = await LocalBuildStore.temporary(world);
    const builtin = await distributor.put(
        await written("builtin", "@example/builtin", 1, "@example/shared/server"),
    );
    const shipped = join(directory, "shipped");
    const release = await distributor.putImage(BuildImage.of(builtin));
    await distributor.writeLayer([release], [], shipped, "computer");
    await using store = await testStore(world);
    const path = join(directory, "store");
    await using packages = await LocalBuildStore.of({
        blobs: store.blobs,
        directory: path,
        trees: LocalBuildStore.ownedTrees(path),
        environment: world,
        layer: await BuildLayer.open(shipped, world),
    });
    const root = await packages.put(
        await written("app", "@example/app", 2, "@example/builtin/server"),
    );
    const app = await packages.putImage(BuildImage.of(root, {}, ["@example/builtin"]));

    // import the app's server, whose builtin takes the program's own module
    const shared = { marker: "own" };
    await using runtime = new AsyncDisposableStack();
    const loading = runtime.adopt(
        new ProcessRuntime({
            isolation: "sandbox",
            isPublicOnly: false,
            program: Program.of(
                { "@example/shared/server": async () => ({ shared }) },
                world.process.loader,
            ),
            environment: world,
            identity: async () => testKeys(world),
            directory,
            packages,
            egress: () => "http://127.0.0.1:7470/.destack/workload/egress",
            workloadTelemetry: { delay: 5000 },
            url: async () => "http://127.0.0.1:7470/installation",
            universe: async () => "https://destack.test",
            output: outputOf(),
        }),
        (each) => each.close(),
    );
    const server = await loading.import(app, "./server");
    expect(schema.looseObject({ shared: schema.unknown() }).parse(server).shared).toBe(shared);
});

test("load native addons on hosts only", async () => {
    // store a release whose Bun output carries a native addon
    const world = testSimulation().environment("runtime");
    const directory = await world.files.makeTemporaryDirectory("destack-runtime-");
    onTestFinished(() => world.files.remove(directory, { recursive: true }));
    const packages = await testStore(world);
    onTestFinished(() => packages[Symbol.asyncDispose]());
    const name = "@example/native";
    const files = new Map([
        [
            "bun/server.js",
            new TextEncoder().encode(
                'export const marker = "native";\nexport function describe() { return "native"; }\n',
            ),
        ],
        ["bun/addon.node", new Uint8Array(0)],
        authored(name),
    ]);
    const build = await MemoryBuild.write(
        files,
        {
            role: "app",
            package: {
                id: PackageId.parse("package-01996ab0-0000-7000-8000-0000000001b1"),
                name,
                version: "2026.9.0",
            },
            outputs: {
                bun: {
                    runtime: "bun",
                    emit: true,
                    workloads: {},
                    views: {},
                    directory: "bun",
                    exports: {
                        "./server": {
                            path: "bun/server.js",
                            imports: [],
                            stylesheets: [],
                            assets: [],
                        },
                    },
                    peers: {},
                },
            },
        },
        world.crypto,
    );
    const image = await packages.putImage(BuildImage.of(await packages.put(build)));

    // call it sandboxed, then import it as a host installation does, on one sandboxed runtime
    const runtime = new ProcessRuntime({
        isolation: "sandbox",
        isPublicOnly: false,
        program: Program.of({}, world.process.loader),
        environment: world,
        identity: async () => testKeys(world),
        directory,
        packages,
        egress: () => "http://127.0.0.1:7470/.destack/workload/egress",
        workloadTelemetry: { delay: 5000 },
        url: async () => "http://127.0.0.1:7470/installation",
        universe: async () => "https://destack.test",
        output: outputOf(),
    });
    onTestFinished(() => runtime.close());
    const sandboxed = await refusal(runtime.run(image, "bun/server.js", "describe", [], {}));
    const hosted = await runtime.import(image, "./server");

    // refuse the addon in the sandbox, and load it for the host installation
    expect([
        sandboxed,
        schema.looseObject({ marker: schema.string() }).parse(hosted).marker,
    ]).toEqual([
        [
            "BAD_REQUEST",
            "RELEASE_INVALID",
            "release '@example/native@2026.9.0' is invalid: runs the native addon 'bun/addon.node', which only host packages may",
        ],
        "native",
    ]);
});
