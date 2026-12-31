import { expect, single, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { CloudWatchReporter } from "./metrics.ts";

/** Publish the metrics of a host once, returning the samples and the request they went in. */
async function publish(
    meminfo: () => string,
    dataDirectory: string,
    oldestArchiveAgeSeconds: () => number,
) {
    // answer the memory's file, and capture the signed request
    const base = testHost();
    const requests: { url: string; authorization: string; form: URLSearchParams }[] = [];
    const environment = {
        ...base,
        files: {
            ...base.files,
            readTextFile: async (path: string) =>
                path === "/proc/meminfo" ? meminfo() : await base.files.readTextFile(path),
        },
        network: {
            ...base.network,
            fetch: async (request: Request) => {
                requests.push({
                    url: request.url,
                    authorization: (request.headers.get("authorization") ?? "").slice(0, 39),
                    form: new URLSearchParams(await request.text()),
                });

                return new Response("<PutMetricDataResponse/>", { status: 200 });
            },
        },
    };
    const samples = await new CloudWatchReporter({
        awsRegion: "eu-central-1",
        dimensionRegion: "eu",
        dataDirectory,
        credentials: {
            resolve: async () => ({ accessKeyId: "AKIATEST", secretAccessKey: "test-secret" }),
        },
        environment,
        oldestArchiveAgeSeconds,
    }).publishOnce();
    const { url, authorization, form } = single(requests);

    // read each metric the request names
    const metrics = [1, 2, 3].map((index) => form.get(`MetricData.member.${index}.MetricName`));

    return { samples: samples.map(({ name }) => name), url, authorization, form, metrics };
}

test("publish host and archive metrics", async () => {
    // use three quarters of the memory
    const { samples, url, authorization, form, metrics } = await publish(
        () => "MemTotal:       2000000 kB\nMemAvailable:    500000 kB\n",
        "/",
        () => 12.5,
    );

    const names = ["MemoryUsedPercent", "DiskUsedPercent", "OldestArchiveAgeSeconds"];
    expect({
        samples,
        url,
        authorization,
        action: form.get("Action"),
        namespace: form.get("Namespace"),
        metrics,
        memory: form.get("MetricData.member.1.Value"),
        archive: form.get("MetricData.member.3.Value"),
        region: form.get("MetricData.member.1.Dimensions.member.1.Value"),
    }).toEqual({
        samples: names,
        url: "https://monitoring.eu-central-1.amazonaws.com/",
        authorization: "AWS4-HMAC-SHA256 Credential=AKIATEST/20",
        action: "PutMetricData",
        namespace: "Destack",
        metrics: names,
        memory: "75",
        archive: "12.5",
        region: "eu",
    });
});

test("omit metrics that fail", async () => {
    // fail the memory and the disk, then lack the available memory and the archive's age
    const outcomes = [
        await publish(
            () => {
                throw new Error("no /proc/meminfo");
            },
            "/nonexistent-destack-volume",
            () => 42,
        ),
        await publish(
            () => "MemTotal:       2000000 kB\n",
            "/",
            () => {
                throw new Error("archive age unavailable");
            },
        ),
    ];

    expect(outcomes.map(({ samples, metrics }) => ({ samples, metrics }))).toEqual([
        { samples: ["OldestArchiveAgeSeconds"], metrics: ["OldestArchiveAgeSeconds", null, null] },
        { samples: ["DiskUsedPercent"], metrics: ["DiskUsedPercent", null, null] },
    ]);
});
