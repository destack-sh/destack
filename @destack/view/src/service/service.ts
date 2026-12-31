import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { DeviceCache } from "@destack/object/device/cache";
import { OriginPath } from "@destack/package";

/** An event of a service worker, which runs on until its work ends (Service Workers 4.4). */
interface ServiceEvent {
    /** Run the worker until some work ends. */
    readonly waitUntil: (work: Promise<unknown>) => void;
}

/** A page's request, which the worker answers or leaves to the network. */
export interface ServiceFetchEvent extends ServiceEvent {
    /** The request. */
    readonly request: Request;
    /** Answer it. */
    readonly respondWith: (response: Promise<Response>) => void;
}

/** The global scope of a service worker. */
export interface ServiceScope {
    /** The origin whose pages it answers. */
    readonly location: { readonly origin: string };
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

/** Answer the files of an origin's pages through the device's cache. */
export function serve(
    scope: ServiceScope,
    environment: Pick<Environment<BrowserCapability>, "clock" | "network" | "storage">,
): void {
    // answer the open pages at once, and one that a hard reload loaded without the worker
    const cache = new DeviceCache(environment);
    scope.addEventListener("install", (event) => event.waitUntil(scope.skipWaiting()));
    scope.addEventListener("activate", (event) => event.waitUntil(scope.clients.claim()));
    scope.addEventListener("message", (event) => event.waitUntil(scope.clients.claim()));

    // answer files, and leave every other request to the network
    scope.addEventListener("fetch", (event) => {
        if (isFile(event.request, scope.location.origin)) {
            const waitUntil = (work: Promise<unknown>) => event.waitUntil(work.catch(reportError));
            event.respondWith(cache.fetch(event.request, waitUntil));
        }
    });
}

/** Report whether a page loads a file: one a document shows or runs, a build's, or a version. */
function isFile(request: Request, origin: string): boolean {
    // leave documents, and answers of other origins that no worker can read
    const url = new URL(request.url);
    const isRead = request.method === "GET" && request.mode !== "navigate";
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
