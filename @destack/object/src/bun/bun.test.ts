import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";

/** The child that serves until its parent disconnects, then tells its parent it closed. */
const SERVER = `
import { BunEnvironment } from ${JSON.stringify(import.meta.resolve("@destack/environment/bun"))};
import { serveProcess } from ${JSON.stringify(join(import.meta.dirname, "bun.ts"))};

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

/** The child that serves until its standard input ends, then tells its host it closed. */
const PIPED_SERVER = `
import { BunEnvironment } from ${JSON.stringify(import.meta.resolve("@destack/environment/bun"))};
import { serveProcess } from ${JSON.stringify(join(import.meta.dirname, "bun.ts"))};

const environment = BunEnvironment.system;
const stopping = new AbortController();
await serveProcess({
    endpoints: [{ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") }],
    environment,
    signal: stopping.signal,
    shutdown: () => stopping.abort(),
    ready: async () => console.log("ready"),
    close: async () => console.log("closed"),
    lifeline: Bun.stdin.text().then(() => {}),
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

test("stop serving once the host closes standard input", async () => {
    // spawn a serving child on a pipe
    const { files, process } = testHost();
    const directory = await files.makeTemporaryDirectory("serve-");
    const script = join(directory, "server.ts");
    await files.writeTextFile(script, PIPED_SERVER);
    const preload = fileURLToPath(import.meta.resolve("@destack/package/bun/preload"));
    const child = process.spawn([process.executable, "run", "--preload", preload, script], {
        workingDirectory: import.meta.dirname,
        stdin: "pipe",
        stdout: "pipe",
    });

    // close the pipe as a dying host does, and read how the child ended
    await child.stdin.close();
    const code = await child.exited;
    const output = await new Response(child.stdout).text();
    await files.remove(directory, { recursive: true, force: true });

    expect({ code, output }).toEqual({ code: 0, output: "ready\nclosed\n" });
});
