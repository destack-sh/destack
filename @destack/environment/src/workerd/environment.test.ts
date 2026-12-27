import { WORKERD_COMPATIBILITY_DATE } from "@destack/package/runtime";
import { ModuleTransformer } from "@destack/package/transform";
import { Resolver } from "@destack/package/resolver";
import { modulePlugin } from "@destack/package/vite";
import { testHost } from "@destack/test/host";
import { expect, onTestFinished, test } from "@destack/test";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { rolldown } from "rolldown";

/** Run the scenario in the Workers runtime until the test ends. */
async function runScenario(): Promise<Miniflare> {
    // bundle it for the runtime
    const bundle = await rolldown({
        input: fileURLToPath(new URL("./test/scenario.ts", import.meta.url)),
        platform: "browser",
        resolve: { conditionNames: ["workerd", "worker", "browser"] },
        external: [/^node:/u, /^cloudflare:/u, "async_hooks", "events"],
        plugins: [
            modulePlugin(
                new ModuleTransformer({
                    resolver: new Resolver(testHost().files, {
                        source: import.meta.destack.package.version,
                    }),
                }),
            ),
        ],
    });
    const { output } = await bundle.generate({ format: "esm" });
    const worker = new Miniflare({
        modules: true,
        script: output[0].code,
        compatibilityDate: WORKERD_COMPATIBILITY_DATE,
        compatibilityFlags: ["nodejs_compat"],
    });
    onTestFinished(() => worker.dispose());

    return worker;
}

test("decode compressed responses on workerd", async () => {
    // serve a body stored compressed under its content encoding
    const text = "stored bytes ".repeat(40);
    const compressed = gzipSync(Buffer.from(text));
    const server = Bun.serve({
        port: 0,
        fetch: () => new Response(compressed, { headers: { "content-encoding": "gzip" } }),
    });
    onTestFinished(() => server.stop(true));

    // run the scenario in the Workers runtime
    const worker = await runScenario();

    // read the body's text length decoded, and its compressed length as stored
    const target = encodeURIComponent(`http://127.0.0.1:${server.port}/`);
    const response = await worker.dispatchFetch(`https://scenario.test/?target=${target}`);
    expect(await response.json()).toEqual({
        decoded: [text.length, "gzip"],
        stored: [compressed.length, "gzip"],
    });
});

test("hash a stream on workerd", async () => {
    // hash 1 MiB of bytes sent as a stream
    const bytes = new Uint8Array(1024 * 1024).map((_byte, index) => index % 251);
    const worker = await runScenario();
    const response = await worker.dispatchFetch("https://scenario.test/", {
        method: "POST",
        body: bytes,
    });

    // answer the digest of the whole bytes
    const digest = await crypto.subtle.digest("SHA-512", bytes);
    expect(await response.json()).toEqual(new Uint8Array(digest).toHex());
});

test("forward an upgrade with its headers on workerd", async () => {
    // serve sockets that echo a message with the upgrade's headers, and refuse one upgrade
    const closed = Promise.withResolvers<number>();
    const server = Bun.serve<string | null>({
        port: 0,
        fetch: (request, serving) => {
            const { headers, url } = request;
            const data = headers.get("forwarded");
            const isOpened =
                !url.endsWith("/refused") &&
                serving.upgrade(request, {
                    data,
                    headers: { "sec-websocket-protocol": "notes" },
                });

            return isOpened ? undefined : new Response("busy", { status: 503 });
        },
        websocket: {
            message: (socket, message) => {
                socket.send(`${String(socket.data)} ${String(message)}`);
                socket.close(4001, "done");
            },
            close: (_socket, code) => closed.resolve(code),
        },
    });
    onTestFinished(() => server.stop(true));
    const worker = await runScenario();

    // open both through the isolate's network
    const read = async (path: string) => {
        const target = encodeURIComponent(`ws://127.0.0.1:${server.port}${path}`);

        return await (await worker.dispatchFetch(`https://scenario.test/?socket=${target}`)).json();
    };
    const opened = await read("/");
    const refused = await read("/refused");

    // expect the closed one closed at the server too
    expect({ opened, refused, code: await closed.promise }).toEqual({
        opened: ["open notes", "message host=notes.test hello", "close 4001 done"],
        refused: ["error busy", "close 1006 "],
        code: 4001,
    });
});
