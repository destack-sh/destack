import { schema } from "@destack/schema";

/** The workerd compatibility date Destack's Workers and workloads run at. */
export const WORKERD_COMPATIBILITY_DATE = "2026-07-30";

/** The workerd flags they run with: Node's modules, and fetches of their zone as public ones. */
export const WORKERD_COMPATIBILITY_FLAGS = ["nodejs_compat", "global_fetch_strictly_public"];

/** The memory Cloudflare bills an active Durable Object at, in GB: 128 MB / 1 GB. */
export const DURABLE_OBJECT_GIGABYTES = 0.128;

/** The runtimes hosts execute workloads in. */
export const SERVER_RUNTIMES = ["bun", "workerd"] as const;

/** The runtime selected by the compiler adapter. */
export const Runtime = schema.enum(["browser", ...SERVER_RUNTIMES]);
/** The runtime selected by the compiler adapter. */
export type Runtime = schema.Infer<typeof Runtime>;

/** A runtime that hosts execute workloads in. */
export const ServerRuntime = schema.enum(SERVER_RUNTIMES);
/** A runtime that hosts execute workloads in. */
export type ServerRuntime = schema.Infer<typeof ServerRuntime>;

/** The runtimes a computer runs builds on, Bun for its instances and browsers for its views. */
export const COMPUTER_RUNTIMES = ["bun", "browser"] as const satisfies readonly Runtime[];

/** The runtimes a Cloudflare machine serves: its instances' workerd and its views' browser. */
export const CLOUD_RUNTIMES = ["workerd", "browser"] as const satisfies readonly Runtime[];

/** The runtime the toolchain runs on: Bun, which evaluates declarations and loads npm units. */
export const HOST_RUNTIME = "bun" satisfies Runtime;

/** The runtimes loading only the modules a deployment lists, which no computed import extends. */
export const LISTED_MODULE_RUNTIMES: ReadonlySet<Runtime> = new Set(["workerd"]);

/** The scheme of the modules workerd supplies itself, such as `cloudflare:sockets`. */
export const WORKERD_SCHEME = /^cloudflare:/u;

/** The runtimes whose program reads a package's whole source, in preference: the host's first. */
export const PRIMARY_RUNTIMES: readonly Runtime[] = [HOST_RUNTIME, "workerd", "browser"];
