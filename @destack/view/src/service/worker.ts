import "../browser/baseline.ts";
import { BrowserEnvironment } from "@destack/environment/browser";
import { serve, type ServiceScope } from "./service.ts";

/** The service worker's own scope. */
declare const self: ServiceScope;

// start in a service worker alone, as a build loads the module to read its declarations
if ("ServiceWorkerGlobalScope" in globalThis) {
    serve(self, BrowserEnvironment.system);
}
