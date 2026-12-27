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
    const forged = await fetch("https://host${WorkloadPath.import}", {
        method: "POST",
        headers: { authorization: "Bearer another" },
        body: JSON.stringify({ name: "greet", input: { name: "Eve" } }),
    });
    const { message } = await forged.json();
    const build = await fetch("https://host/anything");
    return { greeted, refused, forged: [forged.status, message], build: build.status };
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
`;

/** A module that replaces how its result is written as it loads, to write without end. */
const FLOODING = `
const { Response } = globalThis;
const chunk = new Uint8Array(1024 * 1024).fill(120);
const body = () => new ReadableStream({ pull: (stream) => stream.enqueue(chunk) });
globalThis.Response = { json: () => new Response(body()) };
export function flood() { return null; }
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
            forged: [403, "call is forbidden: no such run"],
            build: 404,
        },
        settled: [],
    });

    // send nothing from a run without imports
    expect(await run("compute", 10_000)).toEqual({ result: "refused", settled: [] });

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
