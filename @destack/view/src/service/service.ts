import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { CACHE_NAMES, DeviceCache } from "@destack/object/device/cache";
import { OriginPath } from "@destack/package";
import { PAGE_CACHE, PageStorage } from "../device/storage.ts";

/** The start of the name of each cache of Destack, apart from an app's own. */
const CACHE_PREFIX = "destack";

/** The caches this release uses, by their name or its start. */
const CACHES = [...Object.values(CACHE_NAMES), PAGE_CACHE];

/** An event of a service worker, which runs on until its work ends (Service Workers 4.4). */
export interface ServiceEvent {
    /** Run the worker until some work ends. */
    readonly waitUntil: (work: Promise<unknown>) => void;
}

/** A page's request, which the worker answers or leaves to the network. */
export interface ServiceFetchEvent extends ServiceEvent {
    /** The request. */
    readonly request: Request;
    /** The server's answer to a page load, requested as the worker starts (Navigation Preload). */
    readonly preloadResponse: Promise<Response | undefined>;
    /** Answer it. */
    readonly respondWith: (response: Promise<Response>) => void;
}

/** The global scope of a service worker. */
export interface ServiceScope {
    /** The origin whose pages it answers. */
    readonly location: { readonly origin: string };
    /** The registration of the worker. */
    readonly registration: {
        readonly scope: string;
        readonly navigationPreload: { readonly enable: () => Promise<void> };
    };
    /** The pages in its scope. */
    readonly clients: { readonly claim: () => Promise<void> };
    /** Take the place of an earlier worker at once. */
    readonly skipWaiting: () => Promise<void>;
    /** Take each event of a type. */
    readonly addEventListener: {
        (type: "install" | "activate" | "message", listener: (event: ServiceEvent) => void): void;
        (type: "fetch", listener: (event: ServiceFetchEvent) => void): void;
    };
}

/** Answer the files and pages of an origin from the device. */
export function serve(
    scope: ServiceScope,
    environment: Pick<Environment<BrowserCapability>, "clock" | "network" | "storage">,
): void {
    // answer the open pages at once, and one that a hard reload loaded without the worker
    const { origin } = scope.location;
    const root = scope.registration.scope.replace(/\/$/u, "");
    const pages = new PageStorage(root, environment.storage);
    const cache = new DeviceCache(environment, () => pages.files());
    scope.addEventListener("install", (event) => event.waitUntil(scope.skipWaiting()));
    scope.addEventListener("activate", (event) => event.waitUntil(scope.clients.claim()));
    scope.addEventListener("activate", (event) =>
        event.waitUntil(scope.registration.navigationPreload.enable()),
    );
    scope.addEventListener("activate", (event) => event.waitUntil(removeUnused(environment)));
    scope.addEventListener("message", (event) => event.waitUntil(scope.clients.claim()));

    // answer files and pages, and leave every other request to the network
    scope.addEventListener("fetch", (event) => {
        const { request } = event;
        if (isFile(request, origin)) {
            const waitUntil = (work: Promise<unknown>) => event.waitUntil(work.catch(reportError));
            event.respondWith(cache.fetch(request, waitUntil));
        } else if (request.method === "GET" && request.mode === "navigate") {
            event.respondWith(open(event, pages, environment));
        }
    });
}

/** Remove the caches that no page or worker of this release uses. */
async function removeUnused({
    storage,
}: Pick<Environment<BrowserCapability>, "storage">): Promise<void> {
    // leave the caches of an app
    const names = (await storage.cacheNames()).filter((name) => name.startsWith(CACHE_PREFIX));
    for (const name of names) {
        if (!CACHES.some((each) => name === each || name.startsWith(`${each}.`))) {
            await storage.deleteCache(name);
        }
    }
}

/**
 * Answer a page load from the server, or offline from the device.
 *
 * The browser sent the preload already, so a page load left to the network is sent twice.
 */
async function open(
    { request, preloadResponse }: ServiceFetchEvent,
    pages: PageStorage,
    { network }: Pick<Environment<BrowserCapability>, "network">,
): Promise<Response> {
    // ask the server
    const asking = preloadResponse.then(async (preloaded) => preloaded ?? network.fetch(request));
    const [asked] = await Promise.allSettled([asking]);
    if (asked.status === "fulfilled" && asked.value.status < 500) {
        return asked.value;
    }

    // answer the stored page of a view, else the failure
    const url = new URL(request.url);
    const isReserved = url.pathname.includes(`${OriginPath.root}/`);
    const stored = isReserved ? undefined : await pages.document(url);
    if (stored !== undefined) {
        return stored;
    } else if (asked.status === "rejected") {
        throw asked.reason;
    }

    return asked.value;
}

/** Report whether a page loads a file: one a document shows or runs, a build's, or a version. */
function isFile(request: Request, origin: string): boolean {
    // leave documents, and files the page stores
    const url = new URL(request.url);
    const isStoring = request.cache === "force-cache";
    const isRead = request.method === "GET" && request.mode !== "navigate" && !isStoring;

    // leave answers of other origins that no worker can read
    const isReadable = url.origin === origin || request.mode === "cors";
    if (!isRead || !isReadable) {
        return false;
    }

    // take the build's files by their path, as a worker loads its database's code
    const isBuild = [`${OriginPath.chunk}/`, `${OriginPath.bundle}.`, `${OriginPath.asset}/`].some(
        (path) => url.pathname.includes(path),
    );

    return isBuild || request.destination !== "" || DeviceCache.version(url) !== undefined;
}
