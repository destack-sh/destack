import type { Environment } from "@destack/environment";
import { AwsSigner, type AwsSession } from "@destack/identity/aws";
import { TelemetryScope } from "@destack/telemetry";

/** CloudWatch namespace permitted by the server IAM policy. */
const METRICS_NAMESPACE = "Destack";

/** Interval between CloudWatch metric publications in milliseconds (60 s). */
const METRICS_INTERVAL_MILLISECONDS = 60_000;

/** One CloudWatch metric datum to publish under the `Destack` namespace. */
export interface MetricSample {
    /** Metric name matching the Terraform alarm (`MemoryUsedPercent`, `DiskUsedPercent`, etc.). */
    readonly name: string;
    /** Numeric value to record. */
    readonly value: number;
    /** CloudWatch unit (`Percent` or `Seconds`). */
    readonly unit: "Percent" | "Seconds";
}

/** Options for publishing periodic host and copy health metrics to CloudWatch. */
export interface CloudWatchReporterOptions {
    /** AWS region hosting the CloudWatch endpoint (e.g. `eu-central-1`). */
    readonly awsRegion: string;
    /** Value for the `Region` dimension (`eu`, `us`, or `universe`). */
    readonly dimensionRegion: string;
    /** Local data directory measured for `DiskUsedPercent`. */
    readonly dataDirectory: string;
    /** Credential provider signing PutMetricData requests via SigV4. */
    readonly credentials: Pick<AwsSession, "resolve">;
    /** Host environment providing clock, crypto, files, network, telemetry and processes. */
    readonly environment: Environment<"files" | "process">;
    /** Optional reader for `OldestArchiveAgeSeconds` on regional servers. */
    readonly oldestArchiveAgeSeconds?: () => number | Promise<number>;
}

/** Publishes host memory, disk, and copy-age metrics to CloudWatch after server readiness. */
export class CloudWatchReporter {
    /** Metrics reporter options. */
    readonly #options: CloudWatchReporterOptions;
    /** Telemetry scope logging measurement and delivery failures. */
    readonly #scope: TelemetryScope;
    /** Abort controller stopping the periodic publisher on shutdown. */
    #stopping: AbortController | undefined;

    /** Create a CloudWatch metrics reporter bound to one server's role and data directory. */
    constructor(options: CloudWatchReporterOptions) {
        this.#options = options;
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
    }

    /** Start publishing metrics immediately and every 60 s until `stop()` is called. */
    start(): void {
        if (this.#stopping !== undefined) {
            return;
        }
        const controller = new AbortController();
        this.#stopping = controller;
        this.#loop(controller.signal).catch((error: unknown) => {
            this.#scope.captureException(error, { isEscaped: true });
        });
    }

    /** Stop the periodic publishing loop. */
    stop(): void {
        this.#stopping?.abort();
        this.#stopping = undefined;
    }

    /** Sample host memory, disk usage, and optional copy age, omitting failed measurements. */
    async publishOnce(): Promise<readonly MetricSample[]> {
        // omit any failed host measurement instead of reporting 0% so missing-data alarms trigger
        const samples: MetricSample[] = [];
        try {
            const memoryUsedPercent = await memoryUsagePercent(this.#options.environment);
            samples.push({
                name: "MemoryUsedPercent",
                value: roundTwo(memoryUsedPercent),
                unit: "Percent",
            });
        } catch (error) {
            this.#scope.log.warn("destack.metrics.memory.failed", {
                "error.message": error instanceof Error ? error.message : String(error),
            });
        }
        try {
            const diskUsedPercent = await diskUsagePercent(
                this.#options.dataDirectory,
                this.#options.environment,
            );
            samples.push({
                name: "DiskUsedPercent",
                value: roundTwo(diskUsedPercent),
                unit: "Percent",
            });
        } catch (error) {
            this.#scope.log.warn("destack.metrics.disk.failed", {
                "error.message": error instanceof Error ? error.message : String(error),
            });
        }
        if (this.#options.oldestArchiveAgeSeconds !== undefined) {
            try {
                const age = await this.#options.oldestArchiveAgeSeconds();
                samples.push({
                    name: "OldestArchiveAgeSeconds",
                    value: roundTwo(Math.max(0, age)),
                    unit: "Seconds",
                });
            } catch (error) {
                this.#scope.log.warn("destack.metrics.archive.failed", {
                    "error.message": error instanceof Error ? error.message : String(error),
                });
            }
        }

        // send the collected batch to CloudWatch PutMetricData using AWS SigV4
        if (samples.length > 0) {
            await this.send(samples);
        }

        return samples;
    }

    /** Sign and send one CloudWatch `PutMetricData` query request. */
    async send(samples: readonly MetricSample[]): Promise<void> {
        // encode the CloudWatch Query API form payload
        const { awsRegion, dimensionRegion, credentials: provider, environment } = this.#options;
        const parameters = new URLSearchParams({
            Action: "PutMetricData",
            Version: "2010-08-01",
            Namespace: METRICS_NAMESPACE,
        });
        for (const [index, sample] of samples.entries()) {
            const prefix = `MetricData.member.${index + 1}`;
            parameters.set(`${prefix}.MetricName`, sample.name);
            parameters.set(`${prefix}.Value`, String(sample.value));
            parameters.set(`${prefix}.Unit`, sample.unit);
            parameters.set(`${prefix}.Dimensions.member.1.Name`, "Region");
            parameters.set(`${prefix}.Dimensions.member.1.Value`, dimensionRegion);
        }
        const body = parameters.toString();

        // sign with SigV4 for the `monitoring` service using AwsSigner.authorize
        const credentials = await provider.resolve();
        const url = new URL(`https://monitoring.${awsRegion}.amazonaws.com/`);
        const now = new Date(environment.clock.now());
        const payloadHash = await AwsSigner.payloadHash(body, environment.crypto);
        const signer = new AwsSigner({
            region: awsRegion,
            service: "monitoring",
            credentials,
            crypto: environment.crypto,
        });
        const headers = await signer.authorize(
            {
                method: "POST",
                path: "/",
                query: [],
                headers: {
                    host: url.host,
                    "content-type": "application/x-www-form-urlencoded; charset=utf-8",
                },
                payloadHash,
            },
            now,
        );
        const response = await environment.network.fetch(
            new Request(url.href, { method: "POST", headers, body }),
        );
        if (!response.ok) {
            throw new Error(`CloudWatch PutMetricData failed with HTTP ${response.status}`);
        }
    }

    /** Publish metrics every 60 s, logging errors to telemetry without stopping the server. */
    async #loop(signal: AbortSignal): Promise<void> {
        const { clock } = this.#options.environment;
        while (!signal.aborted) {
            try {
                await this.publishOnce();
            } catch (error) {
                if (signal.aborted) {
                    return;
                }
                this.#scope.log.warn("destack.metrics.publish.failed", {
                    "error.message": error instanceof Error ? error.message : String(error),
                });
            }
            try {
                await clock.sleep(METRICS_INTERVAL_MILLISECONDS, signal);
            } catch {
                return;
            }
        }
    }
}

/** Measure host memory utilization percentage from `/proc/meminfo` on Linux. */
async function memoryUsagePercent(environment: Environment<"files" | "process">): Promise<number> {
    // parse Linux /proc/meminfo MemTotal and MemAvailable fields
    const text = await environment.files.readTextFile("/proc/meminfo");
    const totalMatch = /^MemTotal:\s+(\d+)/mu.exec(text);
    const availableMatch = /^MemAvailable:\s+(\d+)/mu.exec(text);
    if (totalMatch === null || availableMatch === null) {
        throw new Error("/proc/meminfo is missing MemTotal or MemAvailable");
    }
    const total = Number(totalMatch[1]);
    const available = Number(availableMatch[1]);
    if (total <= 0) {
        throw new Error("/proc/meminfo reported invalid MemTotal");
    }

    return (Math.max(0, total - available) / total) * 100;
}

/** Measure filesystem disk usage percentage at `directory` via POSIX `df -kP`. */
async function diskUsagePercent(
    directory: string,
    environment: Environment<"files" | "process">,
): Promise<number> {
    // run POSIX df -kP and compute used / (used + available)
    const command = environment.process.spawn(["df", "-kP", directory], {
        stdout: "pipe",
        stderr: "pipe",
    });
    const output = await command.output();
    if (output.code !== 0) {
        throw new Error(`df -kP failed with exit code ${output.code}`);
    }
    const lines = new TextDecoder().decode(output.stdout).trim().split("\n");
    const fields = (lines[1] ?? "").trim().split(/\s+/u);
    const usedText = fields[2];
    const availableText = fields[3];
    if (
        usedText === undefined ||
        availableText === undefined ||
        !/^\d+$/u.test(usedText) ||
        !/^\d+$/u.test(availableText)
    ) {
        throw new Error("df -kP is missing used or available block counts");
    }
    const used = Number(usedText);
    const available = Number(availableText);
    const total = used + available;
    if (total <= 0) {
        throw new Error("df -kP reported zero total blocks");
    }

    return (used / total) * 100;
}

/** Round a metric percentage or duration to two decimal places. */
function roundTwo(value: number): number {
    return Math.round(value * 100) / 100;
}
