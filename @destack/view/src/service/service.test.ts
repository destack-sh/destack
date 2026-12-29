import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { OriginPath } from "@destack/package";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { serve, type ServiceFetchEvent, type ServiceScope } from "./service.ts";

/** The origin of the pages. */
const ORIGIN = "https://notes.example";

test("answer files and leave every other request", () => {
    // listen as a browser's worker does
    const environment = new BrowserSimulation(testSimulation()).environment("device");
    const listeners = new Map<string, (event: ServiceFetchEvent) => void>();
    const scope: ServiceScope = {
        location: { origin: ORIGIN },
        clients: { claim: async () => {} },
        skipWaiting: async () => {},
        addEventListener: (type: string, listener: (event: ServiceFetchEvent) => void) =>
            void listeners.set(type, listener),
    };
    serve(scope, {
        ...environment,
        network: { ...environment.network, fetch: async () => new Response("file") },
    });

    /** Report whether the worker answers a request as a page sends it. */
    const isAnswered = (
        path: string,
        sent: { method?: string; mode?: string; destination?: string } = {},
    ): boolean => {
        let isResponding = false;
        const { method = "GET", mode = "cors", destination = "" } = sent;
        listeners.get("fetch")?.({
            request: Object.defineProperties(new Request(new URL(path, ORIGIN), { method }), {
                mode: { value: mode },
                destination: { value: destination },
            }),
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
        call: isAnswered("/session"),
        upload: isAnswered("/photo?v=one", { method: "PUT" }),
        page: isAnswered("/notes", { destination: "document", mode: "navigate" }),
        foreign: isAnswered("https://other.example/a.png", {
            destination: "image",
            mode: "no-cors",
        }),
    }).toEqual({
        script: true,
        image: true,
        catalogs: true,
        database: true,
        call: false,
        upload: false,
        page: false,
        foreign: false,
    });
});
