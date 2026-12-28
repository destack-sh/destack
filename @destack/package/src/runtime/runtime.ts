import { schema } from "@destack/schema";

/** The runtimes a package can target. */
export const RUNTIMES = ["browser", "bun"] as const;

/** The runtime selected by the compiler adapter. */
export const Runtime = schema.enum(RUNTIMES);
/** The runtime selected by the compiler adapter. */
export type Runtime = schema.Infer<typeof Runtime>;

/** The runtimes a computer runs builds on, Bun for its instances and browsers for its views. */
export const COMPUTER_RUNTIMES = ["bun", "browser"] as const satisfies readonly Runtime[];

/** The runtime the toolchain runs on: Bun, which evaluates declarations and loads npm units. */
export const HOST_RUNTIME = "bun" satisfies Runtime;

/** The runtimes whose program reads a package's whole source, in preference: the host's first. */
export const PRIMARY_RUNTIMES: readonly Runtime[] = [HOST_RUNTIME, "browser"];
