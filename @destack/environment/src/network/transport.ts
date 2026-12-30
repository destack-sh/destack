import { type Attributes, type Span, SpanStatusCode } from "@opentelemetry/api";
import { ENVIRONMENT_SCOPE, SpanRunner } from "../telemetry/runner.ts";
import { Telemetry } from "../telemetry/telemetry.ts";
import type { ClientSocket, FetchOptions, Network, RelaySocket } from "./network.ts";
import type { Clock } from "../clock/clock.ts";
import { Deadline } from "../clock/deadline.ts";
import { copyRequest } from "./request.ts";
import { MILLISECONDS_PER_SECOND, RETRY_AFTER_HEADER } from "./retry.ts";
import type { ConnectOptions, Socket, SocketAddress } from "./socket/socket.ts";

/** The HTTP methods of RFC 9110 and RFC 5789, which spans and durations state as they are. */
const HTTP_METHODS: ReadonlySet<string> = new Set([
    "CONNECT",
    "DELETE",
    "GET",
    "HEAD",
    "OPTIONS",
    "PATCH",
    "POST",
    "PUT",
    "TRACE",
]);

/** The lowest status a client counts as failed: any 4xx or 5xx, as OpenTelemetry sets. */
const CLIENT_ERROR_STATUS = 400;

/** The status of a server that is starting or otherwise unavailable (RFC 9110 15.6.4). */
const UNAVAILABLE_STATUS = 503;

/** A wait in whole seconds, the first form Retry-After takes (RFC 9110 10.2.3). */
const SECONDS = /^\d+$/u;

/** An HTTP date in the IMF-fixdate form senders generate (RFC 9110 5.6.7). */
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u;

/** The default ports of URL schemes, which a URL without a port uses. */
const DEFAULT_PORTS: Readonly<Record<string, number>> = { "http:": 80, "https:": 443 };

/** HTTP methods as OpenTelemetry reports them. */
export const HttpMethod = {
    /** Read a request's method, any method RFC 9110 and RFC 5789 do not define as `_OTHER`. */
    of(method: string): string {
        return HTTP_METHODS.has(method) ? method : "_OTHER";
    },
};

/** A network sending each request in an `http.client` span with its trace, as otelhttp does. */
export class HttpTransport implements Network {
    /** The network the requests go through. */
    readonly source: Network;
    /** The telemetry the spans, durations and trace headers come from. */
    readonly #telemetry: Telemetry;
    /** The runner of the requests' spans. */
    readonly #span: SpanRunner;

    /** Trace a network's requests on a telemetry, as OpenTelemetry's HTTP client conventions do. */
    constructor(source: Network, telemetry: Telemetry) {
        this.source = source;
        this.#telemetry = telemetry;
        this.#span = SpanRunner.of(
            telemetry.tracers.getTracer(ENVIRONMENT_SCOPE),
            telemetry.meters.getMeter(ENVIRONMENT_SCOPE),
            telemetry,
        );
    }

    /** The origin the network below sends its requests from. */
    get origin(): string | undefined {
        return this.source.origin;
    }

    /** Read the untraced network below a network, itself when untraced. */
    static sourceOf(network: Network): Network {
        return network instanceof HttpTransport ? network.source : network;
    }

    /** Read a URL's port, its scheme's default when it gives none. */
    static port(url: URL): number {
        return url.port === "" ? (DEFAULT_PORTS[url.protocol] ?? 0) : Number(url.port);
    }

    /** Note an answer's status on a span, failing it unless it states a wait. */
    static answered(span: Span, answer: Response | number, failing: number): Attributes {
        // describe the status, and its failure from the lowest failing status
        const status = typeof answer === "number" ? answer : answer.status;
        const failed = status >= failing ? { "error.type": String(status) } : {};
        const outcome = { "http.response.status_code": status, ...failed };

        // note it on the span, failing the span with it unless it asks the caller to come back later
        const isWaitStated = typeof answer !== "number" && answer.headers.has(RETRY_AFTER_HEADER);
        span.setAttributes(outcome);
        if (status >= failing && !isWaitStated) {
            span.setStatus({ code: SpanStatusCode.ERROR });
        }

        return outcome;
    }

    /** Read the wait a response states from now, in milliseconds: whole seconds, or a date. */
    static retryAfter(response: Pick<Response, "headers">, now: number): number | undefined {
        // read whole seconds, else a valid date as the wait until it
        const header = response.headers.get(RETRY_AFTER_HEADER) ?? "";
        const date = HTTP_DATE.test(header) ? Date.parse(header) : Number.NaN;
        if (SECONDS.test(header)) {
            return Number(header) * MILLISECONDS_PER_SECOND;
        } else if (Number.isFinite(date)) {
            return Math.max(0, date - now);
        } else {
            return undefined;
        }
    }

    /** Send a request again after each wait a starting server states, until a deadline. */
    static async wait(
        send: () => Promise<Response>,
        clock: Pick<Clock, "now" | "sleep">,
        deadline: number,
        signal?: AbortSignal,
    ): Promise<Response> {
        // send again while a 503 states a wait that ends before the deadline
        let response = await send();
        for (
            let wait = HttpTransport.#startingRetryAfter(response, clock.now());
            wait !== undefined && clock.now() + wait < deadline;
            wait = HttpTransport.#startingRetryAfter(response, clock.now())
        ) {
            await response.body?.cancel();
            await clock.sleep(wait, signal);
            response = await send();
        }

        return response;
    }

    /** Read the wait a starting server states, absent for another answer. */
    static #startingRetryAfter(response: Response, now: number): number | undefined {
        const wait =
            response.status === UNAVAILABLE_STATUS
                ? HttpTransport.retryAfter(response, now)
                : undefined;

        return wait !== undefined && wait > 0 ? wait : undefined;
    }

    /** Send a request in its span with its trace, its duration by method, scheme and status. */
    readonly fetch = (request: Request, options?: FetchOptions): Promise<Response> => {
        // describe the request by its method and scheme, its server and URL on the span alone
        const url = new URL(request.url);
        const method = HttpMethod.of(request.method);
        const bounded = {
            "http.request.method": method,
            "url.scheme": url.protocol.slice(0, -1),
        };
        const attributes = {
            ...bounded,
            "server.address": url.hostname,
            "server.port": HttpTransport.port(url),
            "url.full": `${url.origin}${url.pathname}`,
        };
        let outcome: Attributes = {};

        // send it with its trace in its headers, noting the status it answers
        return this.#span(
            method,
            attributes,
            async (span) => {
                // write the trace and the time left, in a browser for its own origin alone
                const headers = new Headers(request.headers);
                const deadline = Deadline.get(this.#telemetry.context.active());
                const { origin } = this.source;
                if (origin === undefined || origin === url.origin) {
                    Telemetry.inject(headers, this.#telemetry);
                    deadline?.write(headers);
                }

                // stop it at the deadline
                const signal =
                    deadline === undefined
                        ? request.signal
                        : AbortSignal.any([request.signal, deadline.signal]);
                const copy = copyRequest(request, { headers, signal });

                // send it, adding the method and URL to a passed deadline
                let response: Response;
                try {
                    response = await this.source.fetch(copy, options);
                } catch (error) {
                    if (error instanceof DOMException && error.name === "TimeoutError") {
                        const timedOut = new DOMException(
                            `${method} ${url.origin}${url.pathname} timed out`,
                            "TimeoutError",
                        );
                        Object.defineProperty(timedOut, "cause", {
                            value: error,
                            configurable: true,
                        });
                        throw timedOut;
                    }
                    throw error;
                }

                // read the outcome from the answer
                outcome = HttpTransport.answered(span, response, CLIENT_ERROR_STATUS);

                return response;
            },
            {
                kind: "client",
                duration: {
                    name: "http.client.request.duration",
                    attributes: () => ({ ...bounded, ...outcome }),
                },
            },
        );
    };

    /** Open a connection through the source network, in a span until it opens. */
    readonly connect = (address: SocketAddress, options?: ConnectOptions): Socket => {
        // start the span now, ending it once the socket opens or fails to
        const socket = this.source.connect(address, options);
        const server =
            "unix" in address
                ? { "server.address": address.unix }
                : { "server.address": address.hostname, "server.port": address.port };
        const opened = this.#span("destack.network.connect", server, () => socket.opened);

        // leave the failure to the socket's owner, as the span records it
        opened.catch(() => undefined);

        return socket;
    };

    /** Open a WebSocket through the source network. */
    readonly websocket = (url: string, protocols?: string | readonly string[]): ClientSocket =>
        this.source.websocket(url, protocols);

    /** Open a WebSocket as a forwarded upgrade through the source network. */
    readonly forward = (upgrade: Request, url: string): RelaySocket =>
        this.source.forward(upgrade, url);

    /** Resolve a host name in a `dns.lookup` span, as OpenTelemetry names it. */
    readonly resolve = (hostname: string): Promise<readonly string[]> =>
        this.#span("dns.lookup", { "dns.question.name": hostname }, () =>
            this.source.resolve(hostname),
        );

    /** Settle once the network below comes back. */
    readonly online = (signal: AbortSignal): Promise<void> => this.source.online(signal);

    /** Settle once the network below goes down. */
    readonly offline = (signal: AbortSignal): Promise<void> => this.source.offline(signal);

    /** Whether the link below is up. */
    get isOnline(): boolean {
        return this.source.isOnline;
    }
}
