import { type Environment, SpanPath } from "@destack/environment";
import { type Attributes, TelemetryScope } from "@destack/telemetry";

/** The span total counting the statements run inside a span, as the database adds them. */
const STATEMENTS = "db.client.operation.count";

/** Trace one end's RPC calls over a system: a span and a duration each, a stream's until closed. */
export function traceCalls(
    kind: "client" | "server",
    system: string,
    environment: Environment,
): <Result>(
    path: readonly string[],
    next: () => Promise<Result>,
    call?: { readonly labels?: Attributes; readonly signal?: AbortSignal | undefined },
) => Promise<Result> {
    // declare the statements per call, by method, as the procedure tree bounds the methods
    const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const statements = scope.metric.histogram("destack.call.statements", {
        unit: "{statement}",
        attributes: { "rpc.method": "bounded" },
    });

    return <Result>(
        path: readonly string[],
        next: () => Promise<Result>,
        call: { readonly labels?: Attributes; readonly signal?: AbortSignal | undefined } = {},
    ): Promise<Result> => {
        // run the call in a span named by its method, its labels on the span alone
        const method = path.join("/");
        const bounded = { "rpc.system.name": system, "rpc.method": method };
        const duration = { name: `rpc.${kind}.call.duration`, attributes: bounded };

        return scope.span(
            method,
            { ...bounded, ...call.labels },
            async () => {
                // answer the call, then record the statements it ran on the server
                const result = await next();
                const ran = SpanPath.totals(environment.telemetry.context.active())[STATEMENTS];
                if (kind === "server" && typeof ran === "number") {
                    statements.record(ran, { "rpc.method": method });
                }

                return result;
            },
            {
                kind,
                duration,
                isDetached: true,
                ...(call.signal === undefined ? {} : { signal: call.signal }),
            },
        );
    };
}
