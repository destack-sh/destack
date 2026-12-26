import { type Attributes, trace } from "@opentelemetry/api";
import { CALL_ERROR_STATUSES, Failure, type FailureTrace } from "@destack/error";
import { Deadline, REQUEST_TIMEOUT_MILLISECONDS } from "../clock/deadline.ts";
import { HttpMethod, HttpTransport } from "../network/transport.ts";
import { copyRequest } from "../network/request.ts";
import { MILLISECONDS_PER_SECOND, RETRY_AFTER_HEADER } from "../network/retry.ts";
import type { SocketListener, SocketListenOptions } from "../network/socket/socket.ts";
import { ENVIRONMENT_SCOPE, SpanRunner } from "../telemetry/runner.ts";
import { Telemetry } from "../telemetry/telemetry.ts";
import type { Listener, ServeOptions, Server, ServerUpgrade } from "./server.ts";

/** The lowest status a server counts as its own failure: any 5xx, as OpenTelemetry sets. */
const SERVER_ERROR_STATUS = 500;

/** The status of an accepted WebSocket upgrade, Switching Protocols (RFC 9110 15.2.2). */
const SWITCHING_PROTOCOLS = 101;

/** A server answering each request in an `http.server` span below the trace it carries. */
export class HttpServer implements Server {
    /** The server that accepts the connections. */
    readonly source: Server;
    /** The handler answering each request in its span. */
    readonly handler: HttpHandler;
    /** The telemetry naming the trace of a failed request. */
    readonly #telemetry: Telemetry;

    /** Trace a server's requests on a telemetry, as OpenTelemetry's HTTP server conventions do. */
    constructor(source: Server, telemetry: Telemetry) {
        this.source = source;
        this.handler = new HttpHandler(telemetry);
        this.#telemetry = telemetry;
    }

    /** Write the wait before a retry on headers, in whole seconds (RFC 9110 10.2.3). */
    static retryAfter(headers: Headers, milliseconds: number): void {
        const seconds = Math.ceil(milliseconds / MILLISECONDS_PER_SECOND);
        headers.set(RETRY_AFTER_HEADER, String(seconds));
    }

    /** Read the untraced server below a server, itself when untraced. */
    static sourceOf(server: Server): Server {
        return server instanceof HttpServer ? server.source : server;
    }

    /** Report the failure of a request's handler and answer it, naming its trace to operators. */
    static refuse(error: unknown, traceId?: string): Response {
        // report the error, which the answer hides
        reportError(error);

        // answer with the trace alone
        const failure = Failure.http("INTERNAL_SERVER_ERROR", "internal server error");
        const status = CALL_ERROR_STATUSES[failure.code];
        const data = traceId === undefined ? {} : { data: { traceId } satisfies FailureTrace };

        return Response.json({ defined: false, status, ...failure, ...data }, { status });
    }

    /** Accept requests, answering each in its span below the trace its headers carry. */
    readonly http = <Attachment>(options: ServeOptions<Attachment>): Listener =>
        this.source.http({
            ...options,
            fetch: async (request, peer) => {
                // refuse a failure in its span, which fails with it
                let refusal: Response | undefined;
                const answer = async (received: Request, from: string | undefined) => {
                    try {
                        return await options.fetch(received, from);
                    } catch (error) {
                        const active = this.#telemetry.context.active();
                        refusal = HttpServer.refuse(error, trace.getSpanContext(active)?.traceId);
                        throw error;
                    }
                };

                // answer the request, or its refusal once the span ended
                try {
                    return await this.handler.answer(request, peer, answer);
                } catch (error) {
                    if (refusal === undefined) {
                        throw error;
                    }

                    return refusal;
                }
            },
        });

    /** Accept stream sockets through the source server. */
    readonly socket = (options: SocketListenOptions): Promise<SocketListener> =>
        this.source.socket(options);
}

/** A handler answering each request in an `http.server` span below the trace it carries. */
export class HttpHandler {
    /** The telemetry the spans, durations and trace headers come from. */
    readonly #telemetry: Telemetry;
    /** The runner of the requests' spans. */
    readonly #span: SpanRunner;

    /** Trace requests on a telemetry, as OpenTelemetry's HTTP server conventions do. */
    constructor(telemetry: Telemetry) {
        this.#telemetry = telemetry;
        this.#span = SpanRunner.of(
            telemetry.tracers.getTracer(ENVIRONMENT_SCOPE),
            telemetry.meters.getMeter(ENVIRONMENT_SCOPE),
            telemetry,
        );
    }

    /** Copy a request with the active trace in its headers, to hand on to another object. */
    forward(request: Request): Request {
        const headers = new Headers(request.headers);
        Telemetry.inject(headers, this.#telemetry);

        return copyRequest(request, { headers });
    }

    /** Answer a request from its peer in its span below the trace its headers carry. */
    answer<Answer extends Response | ServerUpgrade<Attachment>, Attachment = unknown>(
        request: Request,
        peer: string | undefined,
        fetch: (request: Request, peer: string | undefined) => Answer | Promise<Answer>,
    ): Promise<Answer> {
        // describe the request by its method and scheme, its path and peer on the span alone
        const url = new URL(request.url);
        const method = HttpMethod.of(request.method);
        const bounded = {
            "http.request.method": method,
            "url.scheme": url.protocol.slice(0, -1),
        };
        const attributes = {
            ...bounded,
            "url.path": url.pathname,
            ...(peer === undefined ? {} : { "client.address": peer }),
        };
        let outcome: Attributes = {};

        // read the caller's timeout, at most the server's
        const timeout = Math.min(
            Deadline.read(request.headers) ?? REQUEST_TIMEOUT_MILLISECONDS,
            REQUEST_TIMEOUT_MILLISECONDS,
        );
        const deadline = Deadline.after(timeout, this.#telemetry.clock, request.signal);

        // answer it below its trace and deadline, noting the status or the upgrade
        const parent = Deadline.set(Telemetry.extract(request.headers, this.#telemetry), deadline);
        const answer = () =>
            this.#span(
                method,
                attributes,
                async (span) => {
                    // answer the request, an accepted upgrade answering no response
                    const answered = await fetch(request, peer);
                    const response = answered instanceof Response ? answered : SWITCHING_PROTOCOLS;
                    outcome = HttpTransport.answered(span, response, SERVER_ERROR_STATUS);

                    return answered;
                },
                {
                    kind: "server",
                    duration: {
                        name: "http.server.request.duration",
                        attributes: () => ({ ...bounded, ...outcome }),
                    },
                },
            );

        return this.#telemetry.context.with(parent, answer);
    }
}
