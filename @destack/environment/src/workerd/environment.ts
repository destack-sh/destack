import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { Clock } from "../clock/clock.ts";
import { NativeCrypto } from "../crypto/native.ts";
import { Environment } from "../environment/environment.ts";
import { Network } from "../network/network.ts";
import { HttpHandler } from "../server/http.ts";
import { LineExporter } from "../telemetry/line.ts";

/** The header Cloudflare writes a public request's client address into, which marks it public. */
export const CONNECTING_IP_HEADER = "cf-connecting-ip";

/** The system's environment on workerd, built on its first read. */
let system: WorkerdEnvironment | undefined;

/** The environment on workerd: the base, which an isolate serving fetches has alone. */
export type WorkerdEnvironment = Environment & {
    /** The handler answering each of the isolate's requests in its span. */
    readonly handler: HttpHandler;
};

/** Environments on workerd. */
export const WorkerdEnvironment = {
    /** The isolate's base, logging to its console and tracing each request in its span. */
    get system(): WorkerdEnvironment {
        // build the isolate's base once: logging to its console, writing errors as errors
        if (system === undefined) {
            const exporter = new LineExporter(
                (line, severity) => LineExporter.console(line, severity),
                LineExporter.options(process.env),
            );
            const telemetry = exporter.telemetry(
                Clock.system,
                new AsyncLocalStorageContextManager().enable(),
            );
            const base = {
                ...Environment.system,
                crypto: NativeCrypto,
                network: Network.workerd,
            };
            const handler = new HttpHandler(telemetry);
            system = { ...Environment.instrument(base, telemetry), handler };
        }

        return system;
    },

    /** Read the client address Cloudflare wrote into a public request, none for an internal one. */
    peer(request: Request): string | undefined {
        return request.headers.get(CONNECTING_IP_HEADER) ?? undefined;
    },

    /** Write text to the isolate's console, its own log. */
    print(text: string): void {
        console.log(text);
    },
};
