import "../browser/baseline.ts";
import { BrowserEnvironment } from "@destack/environment/browser";
import { notify, type PushScope } from "./push.ts";
import { serve, type ServiceScope } from "./service.ts";

/** The service worker's own scope. */
declare const self: ServiceScope & PushScope;

// start in a service worker alone, as a build loads the module to read its declarations
if ("ServiceWorkerGlobalScope" in globalThis) {
    const { system } = BrowserEnvironment;
    serve(self, system);
    notify(self, system.clock);
}
