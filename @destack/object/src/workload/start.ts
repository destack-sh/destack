import { DeclarationName } from "@destack/package";
import { InstallationName } from "../installation/name.ts";
import { ResourceBinding } from "@destack/resource";
import { schema } from "@destack/schema";

/** The header a machine marks a request it routed by hostname with, naming the route. */
export const ROUTE_HEADER = "Destack-Route";

/** The header that gives the partition of an installation a call goes to. */
export const PARTITION_HEADER = "Destack-Partition";

/** The query parameter giving a WebSocket's partition, as a socket's opening sends no header. */
export const PARTITION_PARAMETER = "partition";

/** The header carrying the head of the client's request a front door hands on. */
export const CLIENT_HEAD_HEADER = "Destack-Client-Head";

/** The paths at which a runner takes its host's requests to run hooks and render views. */
export const HOST_PATHS = { hook: "/.destack/hook", view: "/.destack/view" } as const;

/** How a workload samples and batches its telemetry, as its machine resolves it. */
export const WorkloadTelemetry = schema.object({
    /** The share of traces sampled beside every failed or slow one, from 0 to 1. */
    sampling: schema.number().min(0).max(1),
    /** How long spans and records batch before an export, in milliseconds. */
    delay: schema.number().int().positive(),
});
/** How a workload samples and batches its telemetry. */
export type WorkloadTelemetry = schema.Infer<typeof WorkloadTelemetry>;

/** The first line a host writes to a runner's input, starting one workload of an installation. */
export const WorkloadStart = schema.object({
    /** The instance, the holder name of its leases. */
    instance: schema.identifier("instance"),
    /** The installation's partition scope: its space, machine, device or the universe. */
    scope: schema.string().min(1),
    /** The installation the workload runs. */
    installation: schema.identifier("installation"),
    /** The installation's name in its scope. */
    name: InstallationName,
    /** The one partition of the installation's database the instance serves. */
    partition: schema.string().min(1).exactOptional(),
    /** The resources the installation binds, by the package's resource name. */
    bindings: schema.record(DeclarationName, ResourceBinding),
    /** The installation's resolved value of each setting its package declares. */
    settings: schema.record(schema.string().min(1), schema.json()),
    /** The package's capabilities the installation runs with, by name. */
    capabilities: schema.array(schema.string().min(1)),
    /** The secret the host and the runner prove each other's requests with. */
    secret: schema.string().min(1),
    /** The host's egress, below which the workload calls addresses as its installation. */
    egress: schema.url(),
    /** The URL callers call the installation at, its packages mounted below. */
    url: schema.url(),
    /** The origin of the universe the installation lives in, such as `https://destack.app`. */
    universe: schema.url(),
    /** How the workload samples and batches its telemetry. */
    telemetry: WorkloadTelemetry,
    /** The installation's root as 32 hexadecimal bytes, derived from its space's identity. */
    root: schema.sensitive(schema.string().regex(/^[0-9a-f]{64}$/u)),
    /** The development entrypoint the workload loads live, null to run its build. */
    development: schema
        .object({
            /** The environment serving the workload's modules, named by its runtime. */
            environment: schema.string().min(1),
            /** The workload's entrypoint in its output. */
            entrypoint: schema.string().min(1),
            /** The directory other packages resolve from: the build's own, in the image's tree. */
            directory: schema.string().min(1),
        })
        .nullable(),
});
/** The first line a host writes to a runner's input. */
export type WorkloadStart = schema.Infer<typeof WorkloadStart>;

/** The first line a runner writes to its output once it serves on its socket. */
export const WorkloadReady = schema.object({});
/** The first line a runner writes to its output. */
export type WorkloadReady = schema.Infer<typeof WorkloadReady>;

/** The head of a client's request a front door hands on beside its own headers, as a header. */
const clientHead = schema.object({
    /** The client's method. */
    method: schema.string().min(1),
    /** The URL the client asked for. */
    url: schema.url(),
    /** The client's headers in order. */
    headers: schema.array(schema.tuple([schema.string(), schema.string()])),
});

/** The head of a client's request a front door hands on, its body handed as it is. */
export const ClientHead = Object.assign(clientHead, {
    /** Write a client's request head, at the URL it asked for, as the header's value. */
    write(client: Request, url = client.url): string {
        return JSON.stringify({ method: client.method, url, headers: [...client.headers] });
    },

    /** Rebuild the client's request a front door handed on, absent without its head. */
    restore(handed: Request): Request | undefined {
        // read the client's head, leaving every header the front door and the host added
        const header = handed.headers.get(CLIENT_HEAD_HEADER);
        if (header === null) {
            return undefined;
        }
        const head = clientHead.parse(JSON.parse(header));

        // ask as the client did, with the handed body
        return new Request(head.url, {
            method: head.method,
            headers: head.headers,
            body: handed.body,
            ...(handed.body === null ? {} : { duplex: "half" }),
            signal: handed.signal,
        });
    },
});
/** The head of a client's request a front door hands on. */
export type ClientHead = schema.Infer<typeof clientHead>;
