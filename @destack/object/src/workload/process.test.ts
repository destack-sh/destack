import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { WORKLOAD_FORMAT } from "./start.ts";
import { cloudflarePeerMatcher, runWorkload } from "./process.ts";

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

test("trust non-loopback peers as Cloudflare only when a client CA is configured", () => {
    const withoutTls = cloudflarePeerMatcher(undefined);
    const withoutCa = cloudflarePeerMatcher({ cert: "CERT", key: "KEY" });
    const withCa = cloudflarePeerMatcher({ cert: "CERT", key: "KEY", ca: "CA" });

    expect({
        withoutTls,
        withoutCa,
        loopbackV4: withCa?.("127.0.0.1"),
        loopbackV6: withCa?.("::1"),
        edgePeer: withCa?.("173.245.48.1"),
    }).toEqual({
        withoutTls: undefined,
        withoutCa: undefined,
        loopbackV4: false,
        loopbackV6: false,
        edgePeer: true,
    });
});
