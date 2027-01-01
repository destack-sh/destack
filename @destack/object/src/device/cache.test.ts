import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { FileResponse, type FileCaching } from "@destack/package/file";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { DeviceCache } from "./cache.ts";

/** A day and a second. */
const LATER = 24 * 60 * 60_000 + 1000;

/** The origin of the files. */
const ORIGIN = "https://notes.example";

/** Open the cache of a device whose server has some files. */
function open() {
    // serve the files by their path, recording each request that reaches the server
    const simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("device");
    const requests: string[] = [];
    const server = { files: new Map<string, () => Response>(), requests, isReachable: true };
    const environment = {
        ...browser,
        network: {
            ...browser.network,
            fetch: async ({ url }: Request) => {
                const { pathname } = new URL(url);
                if (!server.isReachable) {
                    throw new TypeError("server unreachable");
                }
                server.requests.push(pathname);

                return server.files.get(pathname)?.() ?? new Response("missing", { status: 404 });
            },
        },
    };
    const cache = new DeviceCache(environment);

    /** Request an address, and wait until its file is stored. */
    const read = async (address: string, headers: Record<string, string> = {}) => {
        const work: Promise<unknown>[] = [];
        const request = new Request(new URL(address, ORIGIN), { headers });
        const answered = await cache.fetch(request, (each) => void work.push(each));
        const text = await answered.text();
        await Promise.all(work);

        return `${answered.status} ${text}`;
    };

    return { simulation, server, environment, cache, read };
}

/** Describe a file by its caching. */
function file(text: string, caching: FileCaching, etag = `"${text}"`): () => Response {
    const headers = { "cache-control": FileResponse.cacheControl(caching), etag };

    return () => new Response(text, { headers });
}

test("request an immutable file once", async () => {
    // read a chunk twice, then a range of it, and a photo at three addresses
    const { server, read } = open();
    server.files.set("/chunk.js", file("code", "immutable"));
    server.files.set("/photo/1", file("photo", "immutable"));
    const answers = [
        await read("/chunk.js"),
        await read("/chunk.js"),
        await read("/chunk.js", { range: "bytes=1-2" }),
        await read("/photo/1?v=one"),
        await read("/copy/2?v=one"),
        await read("https://other.example/photo/1?v=one"),
    ];

    expect([answers, server.requests]).toEqual([
        ["200 code", "200 code", "206 od", "200 photo", "200 photo", "200 photo"],
        ["/chunk.js", "/photo/1", "/photo/1"],
    ]);
});

test("read other files as stored while the server fails", async () => {
    // read a module before and after its update, then without the server
    const { server, read } = open();
    server.files.set("/module.js", file("first", "revalidate"));
    server.files.set("/session", () => new Response("secret", { headers: { etag: '"s"' } }));
    const online = [await read("/module.js"), await read("/session")];
    server.files.set("/module.js", file("second", "revalidate"));
    online.push(await read("/module.js"));
    server.files.set("/module.js", () => new Response("down", { status: 503 }));
    const failing = await read("/module.js");
    server.isReachable = false;
    const offline = [await read("/module.js"), await read("/session").catch(String)];

    expect([online, failing, offline]).toEqual([
        ["200 first", "200 secret", "200 second"],
        "200 second",
        ["200 second", "TypeError: server unreachable"],
    ]);
});

test("read an older version at its own address", async () => {
    // answer a version the server replaced, whose bytes are another version's
    const { server, read } = open();
    server.files.set("/photo/1", file("new", "revalidate"));

    expect([await read("/photo/1?v=old"), await read("/copy/2?v=old")]).toEqual([
        "200 new",
        "404 missing",
    ]);
});

test("store whole files of a common size", async () => {
    const { server, read } = open();
    const large = "a".repeat(65 * 1024 * 1024);
    const headers = { "cache-control": FileResponse.cacheControl("immutable") };
    server.files.set("/large", () => new Response(large, { headers }));
    server.files.set("/range", () => new Response("part", { status: 206, headers }));
    server.files.set("/refused", () => new Response("no", { status: 403, headers }));
    for (const path of ["/large", "/range", "/refused"]) {
        await read(path);
        await read(path);
    }

    // expect each request to reach the server
    expect(server.requests).toEqual([
        "/large",
        "/large",
        "/range",
        "/range",
        "/refused",
        "/refused",
    ]);
});

test("store a loaded file past the limit", async () => {
    // load a module twice, then a missing one
    const { server, environment } = open();
    server.files.set("/module.js", file("code", "immutable"));
    const cache = new DeviceCache(environment, async () => [`${ORIGIN}/module.js`]);
    const { signal } = new AbortController();
    await cache.load(`${ORIGIN}/module.js`, signal);
    await cache.load(`${ORIGIN}/module.js`, signal);
    const missing = cache.load(`${ORIGIN}/missing.js`, signal);
    await expect(missing).rejects.toMatchObject({ code: "NOT_FOUND" });

    // store more files than the limit
    const size = String(2 * 1024 * 1024 * 1024);
    const headers = { "cache-control": FileResponse.cacheControl("immutable") };
    const film = new Response("film", { headers: { ...headers, "content-length": size } });
    await cache.put(new URL("/film?v=one", ORIGIN), film);
    await cache.trim();
    const stored = await environment.storage.cache("destack.device");
    expect({
        requests: server.requests,
        stored: (await stored.keys()).map(({ url }) => url),
    }).toEqual({
        requests: ["/module.js", "/missing.js"],
        stored: [`${ORIGIN}/module.js`],
    });
});

test("trim files unused the longest", async () => {
    // store three uploads of 400 MiB by their size, and read the oldest a day later
    const { simulation, server, cache, read } = open();
    const headers = {
        "cache-control": FileResponse.cacheControl("immutable"),
        "content-length": String(400 * 1024 * 1024),
    };
    for (const version of ["one", "two", "three"]) {
        await cache.put(
            new URL(`${ORIGIN}/store?v=${version}`),
            new Response(version, { headers }),
        );
        await simulation.sleep(1000);
    }
    await simulation.sleep(LATER);
    await read("/photo?v=one");
    await cache.trim();

    const answers = [
        await read("/photo?v=one"),
        await read("/photo?v=two"),
        await read("/photo?v=three"),
    ];
    expect([answers, server.requests]).toEqual([
        ["200 one", "404 missing", "200 three"],
        ["/photo"],
    ]);
});
