/** The service workers of an origin, which answer the requests of its pages. */
export interface ServiceWorkerContainer {
    /** Register the module at a path as the service worker of a scope, which this page uses. */
    readonly register: (path: string, scope: string) => Promise<void>;
}

/** The browser's service workers, and none. */
export const ServiceWorkerContainer = {
    /** The browser's service workers, absent in a page that is not secure. */
    system: {
        register: async (path, scope) => {
            // leave a page whose browser has none
            if (!("serviceWorker" in navigator)) {
                return;
            }

            // register the module, whose script the browser reads anew at each check
            const { serviceWorker } = navigator;
            const registration = await serviceWorker.register(path, {
                scope,
                type: "module",
                updateViaCache: "none",
            });

            // let an active one answer a page that a hard reload loaded without it
            if (serviceWorker.controller === null) {
                registration.active?.postMessage(null);
            }
        },
    } satisfies ServiceWorkerContainer,

    /** A container that runs none. */
    none: { register: async () => {} } satisfies ServiceWorkerContainer,
};
