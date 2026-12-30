import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Forwarded } from "@destack/environment";
import { PackageId } from "@destack/package";
import { MemoryBuild } from "@destack/package/manifest";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { WORKLOAD_FORMAT } from "./start.ts";
import { endpointProxy, runWorkload, serveProcess } from "./process.ts";

/** The child that serves until its parent disconnects, then tells its parent it closed. */
const SERVER = `
import { BunEnvironment } from ${JSON.stringify(import.meta.resolve("@destack/environment/bun"))};
import { serveProcess } from ${JSON.stringify(join(import.meta.dirname, "process.ts"))};

const environment = BunEnvironment.system;
const stopping = new AbortController();
await serveProcess({
    endpoints: [{ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") }],
    environment,
    signal: stopping.signal,
    shutdown: () => stopping.abort(),
    ready: () => environment.process.parent?.send("ready"),
    close: async () => console.log("closed"),
});
`;

test("stop serving once the parent disconnects", async () => {
    // fork a serving child and wait until it listens
    const { files, process } = testHost();
    const directory = await files.makeTemporaryDirectory("serve-");
    const script = join(directory, "server.ts");
    await files.writeTextFile(script, SERVER);
    const preload = fileURLToPath(import.meta.resolve("@destack/package/bun/preload"));
    const child = process.fork([process.executable, "run", "--preload", preload, script], {
        workingDirectory: import.meta.dirname,
        stdout: "pipe",
    });
    const { promise: ready, resolve } = Promise.withResolvers<unknown>();
    using _subscription = child.channel.on(resolve);
    await ready;

    // disconnect as a dying parent does, and read how the child ended
    child.channel.disconnect();
    const code = await child.exited;
    const output = await new Response(child.stdout).text();
    await files.remove(directory, { recursive: true, force: true });

    expect({ code, output }).toEqual({ code: 0, output: "closed\n" });
});

test("refuse a start in a format the runner does not speak", async () => {
    // write a start a later host would, in the format after the runner's
    const later = `destack.object.workload/${WORKLOAD_FORMAT.current + 1}`;
    const start = {
        format: later,
        instance: "instance-019a0000-0000-7000-8000-000000000001",
        scope: "space-019a0000-0000-7000-8000-000000000002",
        installation: "installation-019a0000-0000-7000-8000-000000000003",
        name: "example",
        bindings: {},
        settings: {},
        secret: "secret",
        egress: "http://127.0.0.1:1/egress",
        url: "https://example.test/",
        universe: "https://example.test",
        telemetry: { delay: 1 },
        root: "0".repeat(64),
        development: null,
    };
    const lines = [JSON.stringify(start)][Symbol.iterator]();

    // run the runner on it, which answers its refusal in place of its ready line and ends
    const answers: unknown[] = [];
    await runWorkload(
        testHost(),
        async () => {
            throw new TypeError("the refused start runs no workload");
        },
        { next: async () => lines.next() },
        async (answer) => void answers.push(answer),
        "unused.sock",
    );

    // expect the one refusal to state the format and the range the runner reads
    expect(answers).toEqual([
        {
            refusal: `format '${later}' is not supported: this reads 'destack.object.workload/${WORKLOAD_FORMAT.oldest}' to '${WORKLOAD_FORMAT.tag}'`,
        },
    ]);
});

test("trust Cloudflare only with a client CA", () => {
    const plain = endpointProxy({});
    const withoutCa = endpointProxy({ tls: { cert: "CERT", key: "KEY" } });
    const withCa = endpointProxy({ tls: { cert: "CERT", key: "KEY", ca: "CA" } });
    const direct = endpointProxy({ tls: { cert: "CERT", key: "KEY", ca: "CA" }, isDirect: true });

    expect({
        plainEdge: plain("173.245.48.1"),
        plainLoopback: plain("127.0.0.1"),
        withoutCaEdge: withoutCa("173.245.48.1"),
        withCaLoopbackV4: withCa("127.0.0.1"),
        withCaLoopbackV6: withCa("::1"),
        withCaEdge: withCa("173.245.48.1"),
        directLoopback: direct("127.0.0.1"),
        directEdge: direct("173.245.48.1"),
    }).toEqual({
        plainEdge: undefined,
        plainLoopback: "proxy",
        withoutCaEdge: undefined,
        withCaLoopbackV4: "proxy",
        withCaLoopbackV6: "proxy",
        withCaEdge: "cloudflare",
        directLoopback: undefined,
        directEdge: undefined,
    });
});

test("read the peer of a direct endpoint", async () => {
    // serve a direct loopback endpoint and send proxy headers from loopback
    const host = testHost();
    const stopping = new AbortController();
    const ready = Promise.withResolvers<URL>();
    let observedClient: string | undefined;
    const serving = serveProcess({
        endpoints: [
            {
                hostname: "127.0.0.1",
                port: 0,
                isDirect: true,
                fetch: (request) => {
                    observedClient = Forwarded.first(request).for;

                    return new Response("ok");
                },
            },
        ],
        environment: host,
        signal: stopping.signal,
        shutdown: () => stopping.abort(),
        close: async () => {},
        ready: async ([address]) => {
            if (address !== undefined) {
                ready.resolve(address);
            }
        },
    });
    const url = await ready.promise;
    const answer = await host.network.fetch(
        new Request(url, {
            headers: {
                "x-forwarded-for": "203.0.113.5",
                "cf-connecting-ip": "203.0.113.9",
            },
        }),
    );
    stopping.abort();
    await serving;

    expect({ status: answer.status, observedClient }).toEqual({
        status: 200,
        observedClient: "127.0.0.1",
    });
});

test("write the causes of a failed workload", async () => {
    // write a minimal build manifest into a temporary working directory
    const host = testHost();
    const directory = await host.files.makeTemporaryDirectory("workload-causes-");
    onTestFinished(() => host.files.remove(directory, { recursive: true, force: true }));
    const build = await MemoryBuild.write(
        new Map(),
        {
            role: "app",
            package: {
                id: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000e7"),
                name: "@example/notes",
                version: "2026.9.0",
            },
            outputs: {},
        },
        host.crypto,
    );
    await host.files.writeTextFile(
        join(directory, "manifest.json"),
        JSON.stringify(build.manifest),
    );

    // capture stderr while running a workload whose report receives nested and circular causes
    const lines: string[] = [];
    const stderr = { writeSync: (text: string) => void lines.push(text) };
    const process = new Proxy(host.process, {
        get: (target, property): unknown =>
            property === "workingDirectory"
                ? directory
                : property === "stderr"
                  ? stderr
                  : Reflect.get(target, property, target),
    });
    const environment = { ...host, process };
    const start = {
        format: WORKLOAD_FORMAT.tag,
        instance: "instance-019a0000-0000-7000-8000-000000000001",
        scope: "space-019a0000-0000-7000-8000-000000000002",
        installation: "installation-019a0000-0000-7000-8000-000000000003",
        name: "example",
        bindings: {},
        settings: {},
        secret: "secret",
        egress: "http://127.0.0.1:1/egress",
        url: "https://example.test/",
        universe: "https://example.test",
        telemetry: { delay: 1 },
        root: await build.digest(),
        development: null,
    };
    const input = [JSON.stringify(start)][Symbol.iterator]();
    await runWorkload(
        environment,
        async (_start, _build, report) => {
            // report a nested error and a circular cause chain
            const inner = new Error("connection closed");
            report(new Error("telemetry failed", { cause: inner }));
            const cycle = new Error("loop");
            Object.defineProperty(cycle, "cause", { value: cycle });
            report(cycle);
            const controller = new AbortController();
            controller.abort();

            return {
                signal: controller.signal,
                fetch: async () => new Response("ok"),
                shutdown: () => controller.abort(),
                close: async () => {},
                [Symbol.asyncDispose]: async () => {},
            };
        },
        { next: async () => input.next() },
        async () => {},
        join(directory, "workload.sock"),
    );

    expect({
        nested: lines[0],
        circular: lines[1],
    }).toEqual({
        nested: "workload failed: Error: telemetry failed: Error: connection closed\n",
        circular: `workload failed: ${Array.from({ length: 9 }, () => "Error: loop").join(": ")}\n`,
    });
});
