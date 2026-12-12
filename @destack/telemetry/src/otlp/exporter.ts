import { CallErrorCode, Failure } from "@destack/error";
import { OriginPath } from "@destack/package";
import { type Digest, type Identifier, schema } from "@destack/schema";
import type { Resource } from "@opentelemetry/resources";
import { type ExportResult, ExportResultCode } from "@opentelemetry/core";
import { JsonLogsSerializer, JsonTraceSerializer } from "@opentelemetry/otlp-transformer";
import {
    BatchLogRecordProcessor,
    type LogRecordExporter,
    type ReadableLogRecord,
} from "@opentelemetry/sdk-logs";
import { BatchSpanProcessor, type ReadableSpan, type SpanExporter } from "@opentelemetry/sdk-trace";
import type { TelemetryMeterProvider, TelemetryOptions } from "../sdk/index.ts";
import { RatioSampler } from "../trace/sampler.ts";
import { TailSampler } from "../trace/tail.ts";
import { StackFrame, type Symbolicator } from "@destack/package/stack";
import type { LineExporter } from "@destack/environment/line";
import { type Environment, Random, Backoff, RetryPolicy } from "@destack/environment";
import { TelemetryError } from "../error/error.ts";

/** The most bytes a keepalive request carries, as browsers refuse a larger body (Fetch). */
const KEEPALIVE_BYTES = 65_536;

/** How long one export may take by default before it fails: OTLP's OTEL_EXPORTER_OTLP_TIMEOUT. */
const EXPORT_TIMEOUT_MILLISECONDS = 10_000;

/** How a refused export retries, as OpenTelemetry JS's exporters do. */
const EXPORT_RETRY = RetryPolicy.of({
    backoffCoefficient: 1.5,
    maximumInterval: 5000,
    maximumAttempts: 5,
    jitter: "full",
});

/** The statuses OTLP/HTTP retries: too many requests, a bad gateway, unavailable, a timeout. */
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);

/** The base URL OpenTelemetry's exporters post each signal below, as its specification sets. */
const ENDPOINT_VARIABLE = "OTEL_EXPORTER_OTLP_ENDPOINT";

/** The variable setting how long spans batch before an export, as OpenTelemetry names it. */
const DELAY_VARIABLE = "OTEL_BSP_SCHEDULE_DELAY";

/** An OTLP/HTTP export response, reporting rejected items in its partial success. */
const ExportResponse = schema.looseObject({
    partialSuccess: schema
        .looseObject({ errorMessage: schema.string().exactOptional() })
        .exactOptional(),
});

/** The attribute an exception record keeps its symbolicated frames in, as JSON. */
export const FRAMES_ATTRIBUTE = "destack.exception.frames";

/** The largest OTLP/JSON export taken, the OpenTelemetry Collector's default of 20 MiB. */
export const OTLP_EXPORT_BYTES = 20 * 1024 * 1024;

/** The OTLP signals, named as their HTTP paths name them. */
const SIGNALS = ["traces", "metrics", "logs"] as const;

/** An OTLP signal, named as its HTTP path names it. */
export type OtlpSignal = (typeof SIGNALS)[number];

/** The OTLP signals by their HTTP paths below the origin path. */
const SIGNAL_PATHS: ReadonlyMap<string, OtlpSignal> = new Map([
    [`${OriginPath.telemetry}/v1/traces`, "traces"],
    [`${OriginPath.telemetry}/v1/logs`, "logs"],
    [`${OriginPath.telemetry}/v1/metrics`, "metrics"],
]);

/** The OTLP signals, and the signal of an origin path. */
export const OtlpSignal = {
    /** Every OTLP signal. */
    all: SIGNALS,

    /** Read the signal an OTLP/HTTP path below the origin path takes, absent for any other path. */
    at(pathname: string): OtlpSignal | undefined {
        return SIGNAL_PATHS.get(pathname);
    },
};

/** The emitter of an OTLP export, as its receiver verified it. */
export interface OtlpEmitter {
    /** The space of the installation, or the machine whose own telemetry it is. */
    readonly scope: string;
    /** The installation, absent for the scope's own telemetry. */
    readonly installation?: Identifier<"installation">;
    /** The workload instance, absent for a page. */
    readonly instance?: Identifier<"instance">;
    /** The digest of the emitting build's manifest, absent for a release no host resolved. */
    readonly build?: Digest;
    /** The browser a page's export came from, as the forwarding server saw it. */
    readonly visitor?: {
        /** The browser's address. */
        readonly address: string;
        /** The browser's user agent. */
        readonly userAgent: string;
    };
    /** The person signed in to the page of the export, as the forwarding server verified them. */
    readonly person?: Identifier<"user">;
}

/** Where an exporter posts OTLP/HTTP requests, as OpenTelemetry's endpoint and headers. */
export interface OtlpTarget {
    /** The base URL each signal posts below at `/v1/<signal>`, as OTEL_EXPORTER_OTLP_ENDPOINT. */
    readonly endpoint: string;
    /** Read the headers of each request, such as a current authorization. */
    readonly headers?: () => Record<string, string>;
    /** Read whether a request outlives its page, as one sent while the page hides must. */
    readonly isKeepalive?: () => boolean;
    /** Send a request: an environment's network fetch, or a local client such as a machine's. */
    readonly fetch: (request: Request) => Promise<Response>;
    /** The clock, randomness and network a refused export waits on before it retries. */
    readonly environment: Pick<Environment, "clock" | "random" | "network">;
}

/** Deliver one OTLP/JSON export request of a signal, rejecting a refused or aborted delivery. */
export type OtlpSend = (signal: OtlpSignal, body: Uint8Array, abort: AbortSignal) => Promise<void>;

/** How an exporter reads exceptions and how long it lets a delivery take. */
export interface OtlpExporterOptions {
    /** The symbolicator of the build the exceptions ran, absent where none is at hand. */
    readonly symbolicator?: Pick<Symbolicator, "frames">;
    /** How long one delivery may take before its export fails, in milliseconds. */
    readonly timeout?: number;
}

/** Exports every signal as OTLP/JSON through one delivery. */
export class OtlpExporter {
    /** How long spans and records batch before an export by default: OpenTelemetry's 5 s. */
    static readonly DEFAULT_DELAY = 5000;

    /** Deliver one request. */
    readonly #send: OtlpSend;
    /** Report an exception whose frames the exporter could not read. */
    readonly #report: (error: Error) => void;
    /** The symbolicator of the build the exceptions ran, absent where none is at hand. */
    readonly #symbolicator: Pick<Symbolicator, "frames"> | undefined;
    /** The deliveries in flight. */
    readonly #pending = new Set<Promise<void>>();
    /** How long one delivery may take before its export fails, in milliseconds. */
    readonly #timeout: number;

    /** The log record exporter, symbolicating exceptions first. */
    readonly logs: LogRecordExporter = {
        export: (records: ReadableLogRecord[], done: (result: ExportResult) => void) => {
            const exporting = this.#symbolicate(records).then(() =>
                this.deliver("logs", JsonLogsSerializer.serializeRequest(records), done),
            );
            this.#pending.add(exporting);
            exporting.finally(() => this.#pending.delete(exporting)).catch(reportError);
        },
        shutdown: () => this.drain(),
        forceFlush: () => this.drain(),
    };

    /** The span exporter. */
    readonly traces: SpanExporter = {
        export: (spans: ReadableSpan[], done: (result: ExportResult) => void) =>
            this.deliver("traces", JsonTraceSerializer.serializeRequest(spans), done),
        shutdown: () => this.drain(),
        forceFlush: () => this.drain(),
    };

    /** Export through a delivery, symbolicating through a build. */
    constructor(send: OtlpSend, report: (error: Error) => void, options: OtlpExporterOptions = {}) {
        // keep the delivery, the report, the symbolicator and the timeout
        this.#send = send;
        this.#report = report;
        this.#symbolicator = options.symbolicator;
        this.#timeout = options.timeout ?? EXPORT_TIMEOUT_MILLISECONDS;
    }

    /** Export over OTLP/HTTP below a target's endpoint, each signal at its `/v1/<signal>` path. */
    static http(
        target: OtlpTarget,
        report: (error: Error) => void,
        symbolicator?: Pick<Symbolicator, "frames">,
    ): OtlpExporter {
        return new OtlpExporter(
            (signal, body, abort) => OtlpExporter.post(target, signal, body, abort),
            report,
            symbolicator === undefined ? {} : { symbolicator },
        );
    }

    /** Add an export of spans and log records to the endpoint a process's variables set. */
    static endpoint(
        options: TelemetryOptions,
        environment: Pick<Environment<"process">, "process" | "network" | "clock" | "random">,
    ): TelemetryOptions {
        // leave the options without an endpoint
        const { variables } = environment.process;
        const endpoint = variables[ENDPOINT_VARIABLE];
        if (endpoint === undefined) {
            return options;
        }

        // export every span and record beside the options' own processors, batched as the variables set
        const exporter = OtlpExporter.http(
            {
                endpoint,
                fetch: (request) => environment.network.fetch(request),
                environment,
            },
            options.report,
        );
        const scheduledDelayMillis = OtlpExporter.delay(variables);

        return {
            ...options,
            signals: (meters) => {
                // add a batch processor per signal to the options' own setup
                const { traces, logs } = options.signals(meters);
                const spans = new BatchSpanProcessor({
                    exporter: exporter.traces,
                    scheduledDelayMillis,
                });
                const records = new BatchLogRecordProcessor({
                    exporter: exporter.logs,
                    scheduledDelayMillis,
                });

                return {
                    traces: {
                        ...traces,
                        spanProcessors: [...(traces.spanProcessors ?? []), spans],
                    },
                    logs: { ...logs, processors: [...(logs.processors ?? []), records] },
                };
            },
        };
    }

    /** Read how long spans and records batch before an export from variables, in milliseconds. */
    static delay(variables: Readonly<Record<string, string | undefined>>): number {
        const set = variables[DELAY_VARIABLE];

        return set === undefined
            ? OtlpExporter.DEFAULT_DELAY
            : schema.number().int().positive().parse(Number(set));
    }

    /** Post spans as one OTLP/JSON request to the endpoint variables set, none without one. */
    static spans(
        environment: Pick<Environment<"process">, "process" | "network" | "clock" | "random">,
    ): ((spans: readonly ReadableSpan[]) => Promise<void>) | undefined {
        // post nothing without an endpoint
        const endpoint = environment.process.variables[ENDPOINT_VARIABLE];
        if (endpoint === undefined) {
            return undefined;
        }

        return async (spans) => {
            // serialize the spans, then post them as the traces signal
            const body = JsonTraceSerializer.serializeRequest([...spans]);
            if (body === undefined) {
                throw new TypeError("trace export failed: the spans did not serialize");
            }

            await OtlpExporter.post(
                {
                    endpoint,
                    fetch: (request) => environment.network.fetch(request),
                    environment,
                },
                "traces",
                body,
                new AbortController().signal,
            );
        };
    }

    /** Post one OTLP/JSON export request of a signal to a target, rejecting a refused delivery. */
    static async post(
        target: OtlpTarget,
        signal: OtlpSignal,
        body: Uint8Array,
        abort: AbortSignal,
    ): Promise<void> {
        // view the serialized bytes over their ArrayBuffer
        const buffer = body.buffer;
        if (!(buffer instanceof ArrayBuffer)) {
            throw new TypeError("otlp request bytes must be in an ArrayBuffer");
        }
        const bytes = new Uint8Array(buffer, body.byteOffset, body.byteLength);

        // post the request to the signal's path, outliving a hiding page only within the browsers' keepalive quota
        const isKeepalive = target.isKeepalive?.() === true && bytes.byteLength <= KEEPALIVE_BYTES;
        const send = () =>
            target.fetch(
                new Request(`${target.endpoint}/v1/${signal}`, {
                    method: "POST",
                    headers: { "content-type": "application/json", ...target.headers?.() },
                    body: bytes,
                    signal: abort,
                    ...(isKeepalive ? { keepalive: true } : {}),
                }),
            );

        // retry transient failures to send
        const attempt = () =>
            send().catch((error: unknown) => {
                if (!Failure.isTransient(Failure.of(error))) {
                    throw error;
                }

                return error;
            });

        // retry a refusal OTLP/HTTP retries, backing off until the attempts or the export's time run out
        let sent = await attempt();
        const { clock, random, network } = target.environment;
        const backoff = new Backoff(EXPORT_RETRY, clock, network, () => Random.fraction(random));
        while (
            (!(sent instanceof Response) || RETRYABLE_STATUSES.has(sent.status)) &&
            backoff.fail()
        ) {
            // end the retries on the export's timeout
            try {
                await backoff.wait(abort);
            } catch (error) {
                if (error !== abort.reason) {
                    throw error;
                }
                break;
            }

            // send again
            if (sent instanceof Response) {
                await sent.body?.cancel();
            }
            sent = await attempt();
        }

        // rethrow the last failure
        if (!(sent instanceof Response)) {
            throw sent;
        }

        // refuse a delivery the endpoint refused
        const response = sent;
        const text = await response.text();
        if (RETRYABLE_STATUSES.has(response.status)) {
            throw TelemetryError.of(
                "RECEIVER_UNAVAILABLE",
                `otlp '${signal}' receiver is unavailable: answered '${String(response.status)}': '${text}'`,
            );
        } else if (!response.ok) {
            const code = CallErrorCode.of(response.status);
            throw Failure.error(
                Failure.http(
                    code,
                    `otlp '${signal}' export failed with ${response.status}: '${text}'`,
                ),
            );
        }

        // refuse a delivery the endpoint accepted only in part
        const partial =
            text === "" ? undefined : ExportResponse.parse(JSON.parse(text)).partialSuccess;
        if (partial?.errorMessage !== undefined && partial.errorMessage !== "") {
            throw TelemetryError.of(
                "EXPORT_INVALID",
                `otlp export '${signal}' is invalid: partly rejected: ${partial.errorMessage}`,
            );
        }
    }

    /** Build telemetry options that sample an owner's traces. */
    options(
        owner: { readonly name: string; readonly version: string },
        options: {
            /** Make the application's meter provider, an exporting one on a server. */
            readonly meters: (resource: Resource) => TelemetryMeterProvider;
            readonly ratio?: number;
            /** The runtime's log printing every record beside the export, if any. */
            readonly local: LineExporter | undefined;
            /** How long spans and records batch before an export, in milliseconds, else 5 s. */
            readonly delay?: number;
        },
    ): TelemetryOptions {
        return {
            name: owner.name,
            version: owner.version,
            report: this.#report,
            meters: options.meters,
            signals: (meters) => {
                // sample a ratio of traces and every failed or slow one, batched by the delay
                const scheduledDelayMillis = options.delay ?? OtlpExporter.DEFAULT_DELAY;
                const tail = new TailSampler(
                    new BatchSpanProcessor({
                        exporter: this.traces,
                        scheduledDelayMillis,
                    }),
                    new BatchLogRecordProcessor({
                        exporter: this.logs,
                        scheduledDelayMillis,
                    }),
                    meters,
                );

                return {
                    traces: {
                        sampler: new RatioSampler(options.ratio ?? 1),
                        spanProcessors:
                            options.local === undefined
                                ? [tail.spans]
                                : [tail.spans, options.local.spans],
                    },
                    logs: {
                        processors:
                            options.local === undefined
                                ? [tail.logs]
                                : [tail.logs, options.local.processor],
                    },
                };
            },
        };
    }

    /** Deliver one serialized request and complete the export with its outcome. */
    deliver(
        signal: OtlpSignal,
        body: Uint8Array | undefined,
        done: (result: ExportResult) => void,
    ): void {
        // fail a request the serializer could not encode
        if (body === undefined) {
            const error = new Error(`otlp '${signal}' request could not be serialized`);
            done({ code: ExportResultCode.FAILED, error });

            return;
        }

        // deliver it within the export timeout, as OTLP exporters do
        const abort = AbortSignal.timeout(this.#timeout);
        const timedOut = new Promise<never>((_resolve, reject) => {
            abort.addEventListener("abort", () => reject(abort.reason), { once: true });
        });
        const delivery = Promise.race([this.#send(signal, body, abort), timedOut]).then(
            () => done({ code: ExportResultCode.SUCCESS }),
            (cause: unknown) => {
                const error = cause instanceof Error ? cause : new Error(String(cause));
                done({ code: ExportResultCode.FAILED, error });
            },
        );
        this.#pending.add(delivery);
        delivery.finally(() => this.#pending.delete(delivery)).catch(reportError);
    }

    /** Attach each exception record's frames, symbolicated through the build it ran. */
    async #symbolicate(records: readonly ReadableLogRecord[]): Promise<void> {
        // leave records as they are without a build
        const symbolicator = this.#symbolicator;
        if (symbolicator === undefined) {
            return;
        }

        // resolve each stack trace, keeping a record's raw trace when its resolution fails
        for (const record of records) {
            const stack = record.attributes["exception.stacktrace"];
            if (typeof stack !== "string") {
                continue;
            }
            try {
                const frames = await symbolicator.frames(StackFrame.read(stack));
                Object.assign(record.attributes, { [FRAMES_ATTRIBUTE]: JSON.stringify(frames) });
            } catch (cause) {
                this.#report(cause instanceof Error ? cause : new Error(String(cause)));
            }
        }
    }

    /** Wait for the deliveries in flight. */
    async drain(): Promise<void> {
        await Promise.all(this.#pending);
    }
}
