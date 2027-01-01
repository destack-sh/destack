import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { OriginPath } from "@destack/package";
import { FileResponse } from "@destack/package/file";
import { expect, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { PageStorage } from "../device/storage.ts";
import { serve, type ServiceFetchEvent, type ServiceScope } from "./service.ts";

/** The origin of the pages. */
const ORIGIN = "https://notes.example";

/** Register the listeners of a worker in a scope. */
function register(listen: ServiceScope["addEventListener"]): ServiceScope {
    return {
        location: { origin: ORIGIN },
        registration: { scope: `${ORIGIN}/`, navigationPreload: { enable: async () => {} } },
        clients: { claim: async () => {} },
        skipWaiting: async () => {},
        addEventListener: listen,
    };
}

test("answer files and pages alone", () => {
    // listen as a browser's worker does
    const environment = new BrowserSimulation(testSimulation()).environment("device");
    const listeners = new Map<string, (event: ServiceFetchEvent) => void>();
    const scope = register(
        (type: string, listener: (event: ServiceFetchEvent) => void) =>
            void listeners.set(type, listener),
    );
    serve(scope, {
        ...environment,
        network: { ...environment.network, fetch: async () => new Response("file") },
    });

    /** Report whether the worker answers a request as a page sends it. */
    const isAnswered = (
        path: string,
        sent: { method?: string; mode?: string; destination?: string; cache?: string } = {},
    ): boolean => {
        let isResponding = false;
        const { method = "GET", mode = "cors", destination = "", cache = "default" } = sent;
        listeners.get("fetch")?.({
            request: Object.defineProperties(new Request(new URL(path, ORIGIN), { method }), {
                mode: { value: mode },
                destination: { value: destination },
                cache: { value: cache },
            }),
            preloadResponse: Promise.resolve(new Response("page")),
            waitUntil: () => {},
            respondWith: () => void (isResponding = true),
        });

        return isResponding;
    };

    expect({
        script: isAnswered("/chunk.js", { destination: "script" }),
        image: isAnswered("/photo?v=one", { destination: "image", mode: "no-cors" }),
        catalogs: isAnswered("/catalog?v=one"),
        database: isAnswered(`${OriginPath.chunk}/sqlite.wasm`),
        bundle: isAnswered(`${OriginPath.bundle}.one.two/file.wasm`),
        call: isAnswered("/session"),
        upload: isAnswered("/photo?v=one", { method: "PUT" }),
        page: isAnswered("/notes", { destination: "document", mode: "navigate" }),
        end: isAnswered(OriginPath.end, { destination: "document", mode: "navigate" }),
        storing: isAnswered(`${OriginPath.chunk}/view.js`, { cache: "force-cache" }),
        foreign: isAnswered("https://other.example/a.png", {
            destination: "image",
            mode: "no-cors",
        }),
    }).toEqual({
        script: true,
        image: true,
        catalogs: true,
        database: true,
        bundle: true,
        call: false,
        upload: false,
        page: true,
        end: false,
        storing: false,
        foreign: false,
    });
});

test("answer a stored bundle offline", async () => {
    // serve the pages until the network fails
    const environment = new BrowserSimulation(testSimulation()).environment("device");
    const { promise: listener, resolve } =
        Promise.withResolvers<(event: ServiceFetchEvent) => void>();
    const scope = register((type: string, each: (event: ServiceFetchEvent) => void) => {
        if (type === "fetch") {
            resolve(each);
        }
    });
    let isOnline = true;
    const headers = { "cache-control": FileResponse.cacheControl("immutable", "public") };
    const fetch = async () => {
        if (!isOnline) {
            throw new TypeError("network failed");
        }

        return new Response("export {};", { headers });
    };
    serve(scope, { ...environment, network: { ...environment.network, fetch } });

    // load a module of the worker
    const answer = await listener;
    const load = async () => {
        const answered = Promise.withResolvers<Response>();
        const work: Promise<unknown>[] = [];
        answer({
            request: new Request(`${ORIGIN}${OriginPath.bundle}.one.two/host/view.js`),
            preloadResponse: Promise.resolve(undefined),
            waitUntil: (each) => void work.push(each),
            respondWith: (response) => answered.resolve(response),
        });
        const text = await (await answered.promise).text();
        await Promise.all(work);

        return text;
    };

    // expect the same module offline
    const online = await load();
    isOnline = false;
    expect([online, await load()]).toEqual(["export {};", "export {};"]);
});

/** Lose the connection of a page load. */
function lost(): Promise<Response> {
    return Promise.reject(new TypeError("network failed"));
}

/** Refuse a page load with a status. */
function refused(status: number): Promise<Response> {
    return Promise.resolve(new Response("refused", { status }));
}

test("answer the stored page while the server fails", async () => {
    // store a page of a visited origin
    const environment = new BrowserSimulation(testSimulation()).environment("device");
    const { promise: listener, resolve } =
        Promise.withResolvers<(event: ServiceFetchEvent) => void>();
    const scope = register((type: string, each: (event: ServiceFetchEvent) => void) => {
        if (type === "fetch") {
            resolve(each);
        }
    });
    vi.spyOn(PageStorage.prototype, "document").mockImplementation(async ({ pathname }) =>
        pathname === "/missing" ? undefined : new Response(`stored ${pathname}`),
    );
    serve(scope, environment);

    // open pages for each answer of the server
    const answer = await listener;
    const load = async (path: string, preloadResponse: Promise<Response>) => {
        const answered = Promise.withResolvers<Response>();
        preloadResponse.catch(() => undefined);
        answer({
            request: Object.defineProperties(new Request(`${ORIGIN}${path}`), {
                mode: { value: "navigate" },
                destination: { value: "document" },
            }),
            preloadResponse,
            waitUntil: () => {},
            respondWith: (response) => answered.resolve(response),
        });

        return await answered.promise.then(async (response) => await response.text(), String);
    };

    expect([
        await load("/notes", Promise.resolve(new Response("served"))),
        await load("/notes", refused(404)),
        await load("/notes", refused(503)),
        await load("/notes", lost()),
        await load("/missing", refused(503)),
        await load("/missing", lost()),
    ]).toEqual([
        "served",
        "refused",
        "stored /notes",
        "stored /notes",
        "refused",
        "TypeError: network failed",
    ]);
});
