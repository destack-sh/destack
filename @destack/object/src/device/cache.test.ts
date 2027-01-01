import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { FileResponse, type FileCaching } from "@destack/package/file";
import { present } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { DeviceCache } from "./cache.ts";

/** A day, for which a cache takes new files. */
const DAY = 24 * 60 * 60_000;

/** More than an origin stores before unused files go. */
const FULL = 2 * 1024 * 1024 * 1024;

/** The origin of the files. */
const ORIGIN = "https://notes.example";

/** Open the cache of a device whose server has some files. */
function open(required: readonly string[] = []) {
    // serve the files by their path, recording each request that reaches the server
    const simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("device");
    const requests: string[] = [];
    const server = {
        files: new Map<string, () => Response>(),
        requests,
        isReachable: true,
        usage: 0,
    };
    vi.spyOn(browser.storage, "usage").mockImplementation(async () => server.usage);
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
    const cache = new DeviceCache(environment, async () => required);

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

test("load a file ahead of use", async () => {
    // load a module twice, then a missing one
    const { server, cache } = open();
    server.files.set("/module.js", file("code", "immutable"));
    const { signal } = new AbortController();
    await cache.load(`${ORIGIN}/module.js`, signal);
    await cache.load(`${ORIGIN}/module.js`, signal);
    const missing = cache.load(`${ORIGIN}/missing.js`, signal);
    await expect(missing).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(server.requests).toEqual(["/module.js", "/missing.js"]);
});

test("remove unused files of a full device", async () => {
    // store the files of a page and two photos, and fill the device
    const { simulation, server, environment, cache, read } = open([`${ORIGIN}/page.js`]);
    for (const path of ["/page.js", "/used", "/unused"]) {
        server.files.set(path, file(path, "immutable"));
        await read(path);
    }
    server.usage = FULL;

    // start a second cache at once, use one photo, and remove the first cache after a day
    const caches = [];
    for (const path of ["/used", "/used", "/used"]) {
        await cache.evict();
        caches.push((await environment.storage.cacheNames()).length);
        await simulation.sleep(DAY);
        await read(path);
    }
    server.isReachable = false;
    const offline = ["/page.js", "/used", "/unused"].map((path) => read(path).catch(String));

    expect([caches, await Promise.all(offline)]).toEqual([
        [2, 2, 2],
        ["200 /page.js", "200 /used", "TypeError: server unreachable"],
    ]);
});

test("remove files past the browser's list limit", async () => {
    // store files whose addresses a browser does not list together
    const { simulation, server, environment, cache, read } = open();
    for (let index = 0; index < 11; index += 1) {
        const path = `/${index}${"a".repeat(1024 * 1024)}`;
        server.files.set(path, file("code", "immutable"));
        await read(path);
    }
    const [name] = await environment.storage.cacheNames();
    const stored = await environment.storage.cache(present(name, "the cache"));
    await expect(stored.keys()).rejects.toThrow("Operation too large.");

    // remove them two days later
    server.usage = FULL;
    await simulation.sleep(DAY);
    await cache.evict();
    await simulation.sleep(DAY);
    await cache.evict();

    expect([
        (await environment.storage.cacheNames()).includes(name ?? ""),
        server.requests.length,
    ]).toEqual([false, 11]);
});

test("store the first files in one cache", async () => {
    // request files at once by a page and a worker, each at another time
    const { server, environment, read } = open();
    let now = environment.clock.now();
    vi.spyOn(environment.clock, "now").mockImplementation(() => (now += 1));
    const worker = new DeviceCache(environment);
    const paths = Array.from({ length: 20 }, (_, index) => `/${index}`);
    for (const path of paths) {
        server.files.set(path, file(path, "immutable"));
    }
    const { signal } = new AbortController();
    await Promise.all(
        paths.flatMap((path) => [read(path), worker.load(`${ORIGIN}${path}?v=${path}`, signal)]),
    );

    expect((await environment.storage.cacheNames()).length).toBe(1);
});

test("store a file after another worker removed caches", async () => {
    // start two caches in a worker while a page stays open
    const { simulation, server, environment, cache } = open();
    const page = new DeviceCache(environment);
    const store = async (path: string) => {
        const { body, headers } = new Response(path, {
            headers: { "cache-control": "max-age=31536000, immutable" },
        });
        await page.put(new URL(path, ORIGIN), new Response(body, { headers }));
    };
    await store("/first?v=1");
    server.usage = FULL;
    for (let day = 0; day < 2; day += 1) {
        await simulation.sleep(DAY);
        await cache.evict();
    }

    // store a file by the page, and find both by the worker
    await store("/second?v=2");
    const find = async (path: string) => await (await cache.match(new URL(path, ORIGIN)))?.text();
    const [current = ""] = (await environment.storage.cacheNames()).toSorted().toReversed();
    const stored = await (await environment.storage.cache(current)).keys();
    expect({
        caches: (await environment.storage.cacheNames()).length,
        found: [await find("/first?v=1"), await find("/second?v=2")],
        current: stored.length,
    }).toEqual({ caches: 2, found: [undefined, "/second?v=2"], current: 1 });
});
