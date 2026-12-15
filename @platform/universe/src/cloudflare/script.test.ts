import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Deployment } from "../deployment/index.ts";
import { LocalPorts } from "../local/ports.ts";
import { REGIONS } from "../platform/index.ts";
import { WorkerScript } from "./script.ts";

test("ask a starting script in one span carrying its trace", async () => {
    // serve a database Worker workers.dev routes from the second request on
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 0, 1) });
    const parents: (string | null)[] = [];
    simulation.environment("worker").server.http({
        hostname: "database.test",
        port: 443,
        fetch: (request) => {
            parents.push(request.headers.get("traceparent"));

            return new Response(null, { status: parents.length === 1 ? 404 : 204 });
        },
    });

    // ask it from the deployment
    const host = simulation.environment("deployment");
    const script = new WorkerScript(Deployment.local(LocalPorts.at(4100), host), {
        kind: "database",
    });
    const response = await simulation.wait(
        script.ask("https://database.test/", { method: "POST" }),
    );

    // answer the routed request in one span left unset, the Worker serving each attempt in its trace
    const spans = simulation.telemetry.spans.map((span) => ({
        name: span.name,
        status: span.status.code,
    }));
    const asked = simulation.telemetry.spans.find((span) => span.name === "platform.script.ask");
    const traceId = asked?.spanContext().traceId;
    expect({
        status: response.status,
        spans,
        traces: parents.map((parent) => parent?.split("-")[1]),
    }).toEqual({
        status: 204,
        spans: [
            { name: "POST", status: 0 },
            { name: "POST", status: 0 },
            { name: "platform.script.ask", status: 0 },
        ],
        traces: [traceId, traceId],
    });
});

test("create a machine and its tail without bindings", () => {
    // configure the first region's machine and tail in production
    const host = testSimulation().environment("deployment");
    const deployment = Deployment.cloudflare("production", host);
    const [region] = REGIONS;
    if (region === undefined) {
        throw new Error("the platform has no region");
    }
    const outputs = {
        account: "account",
        bucket: "bucket",
        host: "machine.test",
        envelope: { kind: "local" },
        access: { accessKeyId: "id", secretAccessKey: "secret" },
    } as const;
    const machine = new WorkerScript(deployment, { kind: "machine", region });
    const tail = new WorkerScript(deployment, { kind: "tail", region });

    // drop the services, tails and objects, keeping the machine's migrations
    const dropped = [machine.machine(outputs, region, "releases"), tail.tail(region)].map(
        (configuration) => {
            const unbound = WorkerScript.unbound(configuration);

            return {
                dropped: Object.keys(configuration).filter((key) => !(key in unbound)),
                isMigrated: "migrations" in unbound,
            };
        },
    );
    expect(dropped).toEqual([
        { dropped: ["durable_objects", "tail_consumers", "services"], isMigrated: true },
        { dropped: ["durable_objects"], isMigrated: false },
    ]);
});
