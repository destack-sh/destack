import { WORKERD_COMPATIBILITY_DATE } from "@destack/package/runtime";
import { Miniflare } from "miniflare";
import { MemoryBuild } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import { PackageMount } from "@destack/object";
import { WorkloadPath } from "@destack/package";
import { WORKLOAD_FORMAT, type WorkloadStart } from "@destack/object/workload";
import { testSimulation } from "@destack/object/test";
import { testHost } from "@destack/test/host";
import { expect, onTestFinished, test } from "@destack/test";
import { type DurableObjectInstanceStart, PartitionName } from "./instance.ts";
import { ECHO_PACKAGE } from "./test/package.ts";
import { bundleWorker } from "../test/bundle.ts";

/** The space whose object serves the echo workload's build. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-00000000f002");

/** The installation of the echo package. */
const INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-00000000f003");

/** A second installation of the echo package, beside the first in the space's object. */
const SECOND_INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-00000000f005");

/** The partition below the installation the scenario opens its WebSocket in. */
const PARTITION = "room-lobby";

/** The secret the partition's object and the workload prove each other's requests with. */
const SECRET = "partition-secret";

/** The module of the echo workload's build. */
const MODULE = "echo.js";

/** Describe the scenario Worker: the partitions' one class and a loader of workloads. */
async function describe(
    kept: { readonly served?: string; readonly storage?: string } = {},
): Promise<ConstructorParameters<typeof Miniflare>[0]> {
    // bundle the echo workload and the scenario Worker
    const [workload, script] = await Promise.all([
        bundleWorker(new URL("./test/echo.ts", import.meta.url)),
        bundleWorker(new URL("./test/partition.ts", import.meta.url)),
    ]);

    // run the Worker, its space's object serving the workload's one module
    return {
        modules: true,
        script,
        compatibilityDate: WORKERD_COMPATIBILITY_DATE,
        compatibilityFlags: ["nodejs_compat"],
        bindings: {
            DESTACK_JURISDICTION: "none",
            MODULE: workload,
            MODULE_NAME: MODULE,
            SPACE,
            SECRET,
            SERVED: kept.served ?? "",
        },
        ...(kept.storage === undefined ? {} : { durableObjectsPersist: kept.storage }),
        durableObjects: { PARTITION: { className: "Partition", useSQLite: true } },
        workerLoaders: { LOADER: {} },
    };
}

/** Run the scenario Worker. */
async function start(): Promise<Miniflare> {
    const worker = new Miniflare(await describe());
    onTestFinished(() => worker.dispose());

    return worker;
}

/** Start the echo workload at a path of the scenario Worker, in a partition or not. */
async function startEcho(
    worker: Miniflare,
    path: string,
    placed: { readonly installation: string; readonly secret: string; readonly partition?: string },
): Promise<number> {
    // describe the start of the echo package's build
    const { crypto } = testSimulation().environment("machine");
    const workload: WorkloadStart = {
        format: WORKLOAD_FORMAT.tag,
        development: null,
        instance: schema
            .identifier("instance")
            .parse("instance-01996ab0-0000-7000-8000-00000000f004"),
        scope: SPACE,
        installation: schema.identifier("installation").parse(placed.installation),
        name: "echo",
        universe: "https://destack.test",
        ...(placed.partition === undefined ? {} : { partition: placed.partition }),
        bindings: {},
        settings: {},
        secret: placed.secret,
        egress: "https://space/.destack/workload/egress",
        url: "https://space/installation",
        telemetry: { delay: 5000 },
        root: "00".repeat(32),
    };
    const build = await MemoryBuild.write(
        new Map(),
        { role: "app", package: ECHO_PACKAGE },
        crypto,
    );
    const manifest = new TextDecoder().decode(build.bytes);
    const started: DurableObjectInstanceStart = {
        workload: { start: workload, manifest },
        space: SPACE,
        main: MODULE,
    };

    // post the start, reading the answer to its end
    const startup = await worker.dispatchFetch(`https://partition/${path}${WorkloadPath.start}`, {
        method: "POST",
        body: JSON.stringify(started),
    });
    await startup.arrayBuffer();

    return startup.status;
}

/** Converse with the echo service below a path over a WebSocket, one answer per message. */
async function converse(
    worker: Miniflare,
    path: string,
    id: string,
    messages: readonly string[],
): Promise<{ readonly protocol: string; readonly answers: readonly string[] }> {
    // open a WebSocket at the echo service's route, offering its protocol
    const origin = await worker.ready;
    const url = new URL(`/${path}${PackageMount.path(ECHO_PACKAGE.id)}/open?id=${id}`, origin);
    url.protocol = "ws:";
    const socket = testHost().network.websocket(url.href, "echo");
    await new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve());
        socket.addEventListener("close", (event) =>
            reject(new Error(`the object closed the WebSocket: ${event.code} '${event.reason}'`)),
        );
    });

    // send each message once the previous one answered, reading the answers in order
    const answers: string[] = [];
    for (const message of messages) {
        const answered = new Promise<void>((resolve) => {
            socket.addEventListener(
                "message",
                (event) => {
                    const data: unknown = event.data;
                    answers.push(
                        data instanceof ArrayBuffer ? new TextDecoder().decode(data) : String(data),
                    );
                    resolve();
                },
                { once: true },
            );
        });
        socket.send(message);
        await answered;
    }
    socket.close();

    return { protocol: socket.protocol, answers };
}

/** A module that calls its host in each way a run may end. */
const CALLING = `
export async function converse(names, call) {
    const greeted = await Promise.all(names.map((name) => call("greet", { name })));
    const refused = await call("leave", {}).then(() => "called", ({ message }) => message);
    return { greeted, refused };
}
export async function leave(call) {
    void call("write", {}).catch(() => {});
    await call("greet", { name: "Ada" });
    return "left";
}
export async function compute() {
    return await fetch("https://host/anything").then(() => "sent", () => "refused");
}
export async function wait(call) { return await call("write", {}); }
export async function download(call) {
    const answers = await Promise.all(
        [4, 1, 1, 1, 1, 1, 1, 1].map((count) => call("download", { count })),
    );
    const large = await call("download", { count: 100 });
    return { sizes: answers.map(({ body }) => body.length), status: answers[0].status, large };
}
`;

/** A module that writes to its host without end. */
const FLOODING = `
const name = "x".repeat(1024 * 1024);
export async function flood(call) {
    for (;;) await call("greet", { name });
}
`;

/** A module whose state every run in its isolate sees. */
const SHARED = `
import { abortIsolate } from "cloudflare:workers";
let runs = 0;
let kept;
export async function count(call) {
    runs += 1;
    const seen = runs;
    const before = await call("ask", {});
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { seen, answers: [before, await call("ask", {})] };
}
export async function keep(call) {
    kept = call;
    return await call("ask", {});
}
export async function steal() {
    return await kept("ask", {}).then((answer) => answer, () => "refused");
}
export async function end(call) {
    await call("ask", {});
    abortIsolate("ended");
}
export async function linger(call) {
    kept = call;
    await call("ask", {});
    await new Promise((resolve) => setTimeout(resolve, 200));
    return await call("ask", {});
}
`;

test("call imports from a run", async () => {
    // run an export in the space's object within a time
    const worker = await start();
    const run = async (name: string, within: number, body = CALLING) => {
        const url = `https://partition/${SPACE}/run?name=${name}&within=${within}`;
        const answered = await worker.dispatchFetch(url, { method: "POST", body });

        return await answered.json();
    };

    // call the imports it has, and nothing else
    expect(await run("converse", 10_000)).toEqual({
        result: {
            greeted: ["Hello Ada", "Hello Ben"],
            refused: "call is forbidden: the run has no import 'leave'",
        },
        settled: [],
    });

    // send nothing over the network
    expect(await run("compute", 10_000)).toEqual({ result: "refused", settled: [] });

    // stream bodies, more of them than run at once, and leave one over its limit
    const mebibyte = 1024 * 1024;
    expect(await run("download", 10_000)).toEqual({
        result: {
            sizes: [4, 1, 1, 1, 1, 1, 1, 1].map((count) => count * mebibyte),
            status: 200,
            large: {
                status: 200,
                headers: { "content-encoding": "gzip", "content-length": "20" },
                body: "",
                isTooLarge: true,
            },
        },
        settled: ["left"],
    });

    // settle a running call before its run ends
    expect(await run("leave", 10_000)).toEqual({ result: "left", settled: ["write"] });
    expect(await run("wait", 200)).toEqual({
        failure: "run of 'wait' exceeded its deadline",
        settled: ["write"],
    });

    // end one that writes without end
    expect(await run("flood", 10_000, FLOODING)).toEqual({
        failure: "run of 'flood' exceeds 67108864 bytes",
        settled: [],
    });
});

test("separate the runs of spaces in one isolate", async () => {
    // run exports of one shared module in two spaces' objects
    const worker = await start();
    const other = "space-01996ab0-0000-7000-8000-00000000f006";
    const run = async (
        space: string,
        name: string,
        options = "within=10000",
        body: string = SHARED,
    ) => {
        const url = `https://partition/${space}/run?shared&name=${name}&${options}`;
        const answered = await worker.dispatchFetch(url, { method: "POST", body });

        return await answered.json();
    };

    // start the isolate, reading its code once
    expect(await run(SPACE, "count")).toEqual({
        result: { seen: 1, answers: [SPACE, SPACE] },
        settled: ["read", "ask", "ask"],
    });

    // answer each of two runs at once from its own space, both in one isolate that read its code
    const both = await Promise.all([run(SPACE, "count"), run(other, "count")]);
    expect(both).toEqual([
        { result: { seen: 2, answers: [SPACE, SPACE] }, settled: ["ask", "ask"] },
        { result: { seen: 3, answers: [other, other] }, settled: ["ask", "ask"] },
    ]);

    // refuse a run the way out that a run of another space left in the isolate
    expect(await run(SPACE, "keep")).toEqual({ result: SPACE, settled: ["ask"] });
    expect(await run(other, "steal")).toEqual({ result: "refused", settled: [] });

    // refuse it too when that run was cut off at its deadline, and the cut off run itself
    expect(await run(SPACE, "linger", "within=100&after=300")).toEqual({
        failure: "run of 'linger' exceeded its deadline",
        settled: ["ask"],
    });
    expect(await run(other, "steal")).toEqual({ result: "refused", settled: [] });
    expect(await run(other, "count")).toEqual({
        result: { seen: 4, answers: [other, other] },
        settled: ["ask", "ask"],
    });

    // give other code an isolate of its own
    const changed = `${SHARED}\n// another bundle of the same image`;
    expect(await run(other, "count", "within=10000", changed)).toEqual({
        result: { seen: 1, answers: [other, other] },
        settled: ["read", "ask", "ask"],
    });

    // tell an ended isolate from an error of the export, and start it again for the next run
    expect(await run(SPACE, "end")).toEqual({
        failure: "isolate of 'run' is unavailable: ended while 'end' ran",
        settled: ["ask"],
    });
    expect(await run(other, "count")).toEqual({
        result: { seen: 1, answers: [other, other] },
        settled: ["read", "ask", "ask"],
    });
});

test("take turns between three isolates after failures", async () => {
    // fail to read the code, which another space meets once
    const worker = await start();
    const other = "space-01996ab0-0000-7000-8000-00000000f006";
    const run = async (space: string, name: string, options = "") => {
        const url = `https://partition/${space}/run?shared&name=${name}&within=10000${options}`;
        const answered = await worker.dispatchFetch(url, { method: "POST", body: SHARED });

        return await answered.json();
    };
    const failure = "isolate of 'run' is unavailable: ended while 'count' ran";
    expect([
        await run(SPACE, "count", "&away"),
        await run(SPACE, "count"),
        await run(other, "count"),
        await run(other, "count"),
    ]).toEqual([
        { failure, settled: ["read"] },
        { result: { seen: 1, answers: [SPACE, SPACE] }, settled: ["read", "ask", "ask"] },
        { failure, settled: [] },
        { result: { seen: 2, answers: [other, other] }, settled: ["ask", "ask"] },
    ]);

    // use no more names for code that ends each isolate
    for (let ended = 0; ended < 6; ended += 1) {
        await run(SPACE, "end");
    }
    const answered = await worker.dispatchFetch(`https://partition/${SPACE}/isolates`);
    const names = schema.array(schema.string()).parse(await answered.json());
    expect(names.map((name) => name.split(" ").at(-1))).toEqual(["0", "1", "2"]);
});

test("keep sockets open across pings", async () => {
    // start the echo workload in the installation's partition, and converse on a WebSocket
    const worker = await start();
    const name = PartitionName.of({
        space: SPACE,
        installation: INSTALLATION,
        partition: PARTITION,
    });
    const status = await startEcho(worker, name, {
        installation: INSTALLATION,
        secret: SECRET,
        partition: PARTITION,
    });
    const conversed = await converse(worker, name, "socket-1", ["ping", "one", "two", "list"]);

    expect([status, conversed]).toEqual([
        200,
        {
            protocol: "echo",
            answers: ["pong", `${PARTITION} one`, `${PARTITION} two`, JSON.stringify(["socket-1"])],
        },
    ]);
});

test("host installations in a space object", async () => {
    // start the echo workload of two installations in the space's object, each with its own secret
    const worker = await start();
    const installations = [INSTALLATION, SECOND_INSTALLATION];
    const statuses = await Promise.all(
        installations.map((installation) =>
            startEcho(worker, `${SPACE}/${installation}`, {
                installation,
                secret: `${SECRET}:${installation}`,
            }),
        ),
    );

    // converse with each on a WebSocket of its own, listing only its own sockets
    const conversed = await Promise.all(
        installations.map((installation, index) =>
            converse(worker, `${SPACE}/${installation}`, `socket-${index}`, ["ping", "hi", "list"]),
        ),
    );

    // move the first installation's wake-up with its own secret, then with the second's
    const move = async (secret: string) => {
        const response = await worker.dispatchFetch(
            `https://partition/${SPACE}/${INSTALLATION}${WorkloadPath.alarm}`,
            {
                method: "POST",
                headers: { authorization: `Bearer ${secret}` },
                body: JSON.stringify({ at: 4_102_444_800_000 }),
            },
        );

        return [response.status, await response.json()];
    };
    const own = await move(`${SECRET}:${INSTALLATION}`);
    const foreign = await move(`${SECRET}:${SECOND_INSTALLATION}`);

    expect({ statuses, conversed, own, foreign }).toEqual({
        statuses: [200, 200],
        conversed: installations.map((installation, index) => ({
            protocol: "echo",
            answers: ["pong", `${installation} hi`, JSON.stringify([`socket-${index}`])],
        })),
        own: [200, {}],
        foreign: [
            401,
            {
                defined: true,
                code: "UNAUTHORIZED",
                status: 401,
                message: "authentication required: the instance secret is invalid",
                reason: "INSTANCE_SECRET_UNAUTHENTICATED",
                domain: "@destack/machine",
            },
        ],
    });
});

test("restart workloads with their space", async () => {
    // start the echo workload in a space whose storage a restart keeps, then stop the Worker
    const { files } = testHost();
    const storage = await files.makeTemporaryDirectory("destack-partition-");
    onTestFinished(() => files.remove(storage, { recursive: true }));
    const path = `${SPACE}/${INSTALLATION}`;
    const first = new Miniflare(await describe({ storage }));
    const old = { installation: INSTALLATION, secret: `${SECRET}:old` };
    let before: number;
    try {
        before = await startEcho(first, path, old);
    } finally {
        await first.dispose();
    }

    // run the Worker again on the kept storage, its space serving its build to the new start's secret alone
    const secret = `${SECRET}:${INSTALLATION}`;
    const second = new Miniflare(await describe({ storage, served: secret }));
    onTestFinished(() => second.dispose());
    const after = await startEcho(second, path, { installation: INSTALLATION, secret });
    const conversed = await converse(second, path, "socket-0", ["ping"]);

    // start the workload on its new secret, without loading the stored start's code to drain it
    expect({ before, after, conversed }).toEqual({
        before: 200,
        after: 200,
        conversed: { protocol: "echo", answers: ["pong"] },
    });
});

test("end a refused stored start", async () => {
    // start the echo workload in a space whose storage a restart keeps, then stop the Worker
    const { files } = testHost();
    const storage = await files.makeTemporaryDirectory("destack-partition-");
    onTestFinished(() => files.remove(storage, { recursive: true }));
    const path = `${SPACE}/${INSTALLATION}`;
    const first = new Miniflare(await describe({ storage }));
    try {
        await startEcho(first, path, { installation: INSTALLATION, secret: `${SECRET}:old` });
    } finally {
        await first.dispose();
    }

    // run the Worker again, its space serving only a start it has not made yet, and call the workload twice
    const second = new Miniflare(await describe({ storage, served: `${SECRET}:${INSTALLATION}` }));
    onTestFinished(() => second.dispose());
    const call = async () => {
        const response = await second.dispatchFetch(
            `https://partition/${path}${PackageMount.path(ECHO_PACKAGE.id)}/open?id=socket-0`,
        );

        const { code, reason, message } = schema
            .looseObject({
                code: schema.string(),
                reason: schema.string(),
                message: schema.string(),
            })
            .parse(await response.json());

        return [response.status, code, reason, message];
    };
    const ended = await call();
    const after = await call();

    // refuse the call as the start ending, then as no start running, without reading the space again
    expect({ ended, after }).toEqual({
        ended: [
            503,
            "SERVICE_UNAVAILABLE",
            "WORKLOAD_UNAVAILABLE",
            "workload is unavailable: its start ended",
        ],
        after: [
            503,
            "SERVICE_UNAVAILABLE",
            "WORKLOAD_UNAVAILABLE",
            "workload is unavailable: no workload runs here",
        ],
    });
});

test("skip a stop of another start", async () => {
    // replace a start, then stop the replaced one, as a deployment does
    const worker = await start();
    const path = `${SPACE}/${INSTALLATION}`;
    const [old, current] = [`${SECRET}:old`, `${SECRET}:${INSTALLATION}`];
    const stop = async (secret: string) => {
        const response = await worker.dispatchFetch(
            `https://partition/${path}${WorkloadPath.stop}`,
            { method: "POST", headers: { authorization: `Bearer ${secret}` } },
        );
        await response.arrayBuffer();

        return response.status;
    };
    const call = async () => {
        const response = await worker.dispatchFetch(
            `https://partition/${path}${PackageMount.path(ECHO_PACKAGE.id)}/open?id=socket-0`,
        );
        await response.arrayBuffer();

        return response.status;
    };
    await startEcho(worker, path, { installation: INSTALLATION, secret: old });
    await startEcho(worker, path, { installation: INSTALLATION, secret: current });
    const replaced = await stop(old);
    const conversed = await converse(worker, path, "socket-0", ["ping"]);

    // stop the running one
    const stopped = await stop(current);
    const refused = await call();

    expect({ replaced, conversed, stopped, refused }).toEqual({
        replaced: 200,
        conversed: { protocol: "echo", answers: ["pong"] },
        stopped: 200,
        refused: 503,
    });
});

test("end a stored start on wake-up", async () => {
    // start the echo workload, set its wake-up a second ahead, then stop the Worker
    const { files, clock } = testHost();
    const storage = await files.makeTemporaryDirectory("destack-partition-");
    onTestFinished(() => files.remove(storage, { recursive: true }));
    const path = `${SPACE}/${INSTALLATION}`;
    const old = `${SECRET}:old`;
    const first = new Miniflare(await describe({ storage }));
    try {
        await startEcho(first, path, { installation: INSTALLATION, secret: old });
        const moved = await first.dispatchFetch(`https://partition/${path}${WorkloadPath.alarm}`, {
            method: "POST",
            headers: { authorization: `Bearer ${old}` },
            body: JSON.stringify({ at: clock.now() + 1000 }),
        });
        await moved.arrayBuffer();
    } finally {
        await first.dispose();
    }

    // run the Worker again, its space serving only a start it has not made yet
    const second = new Miniflare(await describe({ storage, served: `${SECRET}:${INSTALLATION}` }));
    onTestFinished(() => second.dispose());

    // read the stored start without loading its code, until the ringing wake-up ended it
    const stored = async () => {
        const response = await second.dispatchFetch(
            `https://partition/${path}${WorkloadPath.build}/x`,
        );

        return schema.looseObject({ message: schema.string() }).parse(await response.json())
            .message;
    };
    await expect.poll(stored).toBe("workload is unavailable: no workload runs here");
});

test("replace an unreadable stored start", async () => {
    // store a start of another format
    const worker = await start();
    const path = `${SPACE}/${INSTALLATION}`;
    const url = `https://partition/${SPACE}/store?key=start:${INSTALLATION}`;
    const body = JSON.stringify({ workload: { start: { format: "destack.object.workload/0" } } });
    const stored = await worker.dispatchFetch(url, { method: "POST", body });

    // call the workload, then start it anew
    const refused = await worker.dispatchFetch(
        `https://partition/${path}${PackageMount.path(ECHO_PACKAGE.id)}/open?id=socket-0`,
    );
    const { message } = schema
        .looseObject({ message: schema.string() })
        .parse(await refused.json());
    const secret = `${SECRET}:${INSTALLATION}`;
    const status = await startEcho(worker, path, { installation: INSTALLATION, secret });
    const conversed = await converse(worker, path, "socket-0", ["ping"]);

    expect({ stored: stored.status, refused: refused.status, message, status, conversed }).toEqual({
        stored: 204,
        refused: 503,
        message: "workload is unavailable: no workload runs here",
        status: 200,
        conversed: { protocol: "echo", answers: ["pong"] },
    });
});
