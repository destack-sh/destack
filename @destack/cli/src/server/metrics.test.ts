import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { CloudWatchReporter } from "./metrics.ts";

test("publish host and archive metrics", async () => {
    // supply a synthetic Linux /proc/meminfo and capture the SigV4-signed PutMetricData request
    const base = testHost();
    let capturedUrl = "";
    let capturedAuthPrefix = "";
    let capturedBody = "";
    const environment = {
        ...base,
        files: {
            ...base.files,
            readTextFile: async (path: string) =>
                path === "/proc/meminfo"
                    ? "MemTotal:       2000000 kB\nMemAvailable:    500000 kB\n"
                    : await base.files.readTextFile(path),
        },
        network: {
            ...base.network,
            fetch: async (request: Request) => {
                capturedUrl = request.url;
                capturedAuthPrefix = (request.headers.get("authorization") ?? "").slice(0, 39);
                capturedBody = await request.text();

                return new Response("<PutMetricDataResponse/>", { status: 200 });
            },
        },
    };
    const metrics = new CloudWatchReporter({
        awsRegion: "eu-central-1",
        dimensionRegion: "eu",
        dataDirectory: "/",
        credentials: {
            resolve: async () => ({
                accessKeyId: "AKIATEST",
                secretAccessKey: "test-secret",
            }),
        },
        environment,
        oldestArchiveAgeSeconds: () => 12.5,
    });

    const samples = await metrics.publishOnce();
    const form = new URLSearchParams(capturedBody);

    expect({
        capturedUrl,
        capturedAuthPrefix,
        action: form.get("Action"),
        namespace: form.get("Namespace"),
        metric1: form.get("MetricData.member.1.MetricName"),
        metric1Value: form.get("MetricData.member.1.Value"),
        metric2: form.get("MetricData.member.2.MetricName"),
        metric3: form.get("MetricData.member.3.MetricName"),
        metric3Value: form.get("MetricData.member.3.Value"),
        regionDimension: form.get("MetricData.member.1.Dimensions.member.1.Value"),
        sampleCount: samples.length,
    }).toEqual({
        capturedUrl: "https://monitoring.eu-central-1.amazonaws.com/",
        capturedAuthPrefix: "AWS4-HMAC-SHA256 Credential=AKIATEST/20",
        action: "PutMetricData",
        namespace: "Destack",
        metric1: "MemoryUsedPercent",
        metric1Value: "75",
        metric2: "DiskUsedPercent",
        metric3: "OldestArchiveAgeSeconds",
        metric3Value: "12.5",
        regionDimension: "eu",
        sampleCount: 3,
    });
});

test("omit failed memory and disk metrics", async () => {
    // fail /proc/meminfo and df -kP on a nonexistent directory
    const base = testHost();
    let capturedBody = "";
    const environment = {
        ...base,
        files: {
            ...base.files,
            readTextFile: async () => {
                throw new Error("no /proc/meminfo");
            },
        },
        network: {
            ...base.network,
            fetch: async (request: Request) => {
                capturedBody = await request.text();

                return new Response("<PutMetricDataResponse/>", { status: 200 });
            },
        },
    };
    const metrics = new CloudWatchReporter({
        awsRegion: "eu-central-1",
        dimensionRegion: "eu",
        dataDirectory: "/nonexistent-destack-volume",
        credentials: {
            resolve: async () => ({
                accessKeyId: "AKIATEST",
                secretAccessKey: "test-secret",
            }),
        },
        environment,
        oldestArchiveAgeSeconds: () => 42,
    });

    const samples = await metrics.publishOnce();
    const form = new URLSearchParams(capturedBody);

    expect({
        names: samples.map((sample) => sample.name),
        metric1: form.get("MetricData.member.1.MetricName"),
        metric1Value: form.get("MetricData.member.1.Value"),
        metric2: form.get("MetricData.member.2.MetricName"),
    }).toEqual({
        names: ["OldestArchiveAgeSeconds"],
        metric1: "OldestArchiveAgeSeconds",
        metric1Value: "42",
        metric2: null,
    });
});

test("omit missing memory and archive age", async () => {
    // /proc/meminfo without MemAvailable and a throwing copy-age callback must still publish DiskUsedPercent
    const base = testHost();
    let capturedBody = "";
    const environment = {
        ...base,
        files: {
            ...base.files,
            readTextFile: async (path: string) =>
                path === "/proc/meminfo"
                    ? "MemTotal:       2000000 kB\n"
                    : await base.files.readTextFile(path),
        },
        network: {
            ...base.network,
            fetch: async (request: Request) => {
                capturedBody = await request.text();

                return new Response("<PutMetricDataResponse/>", { status: 200 });
            },
        },
    };
    const metrics = new CloudWatchReporter({
        awsRegion: "eu-central-1",
        dimensionRegion: "eu",
        dataDirectory: "/",
        credentials: {
            resolve: async () => ({
                accessKeyId: "AKIATEST",
                secretAccessKey: "test-secret",
            }),
        },
        environment,
        oldestArchiveAgeSeconds: () => {
            throw new Error("archive age unavailable");
        },
    });

    const samples = await metrics.publishOnce();
    const form = new URLSearchParams(capturedBody);

    expect({
        names: samples.map((sample) => sample.name),
        metric1: form.get("MetricData.member.1.MetricName"),
        metric2: form.get("MetricData.member.2.MetricName"),
    }).toEqual({
        names: ["DiskUsedPercent"],
        metric1: "DiskUsedPercent",
        metric2: null,
    });
});
