import { fileURLToPath } from "node:url";

/** The checkout the release tooling runs in, four directories above each source module. */
export const CHECKOUT = fileURLToPath(new URL("../../../..", import.meta.url));
