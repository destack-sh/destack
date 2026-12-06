import { fileURLToPath } from "node:url";

/** The checkout the release tooling runs in. */
export const CHECKOUT = fileURLToPath(new URL("../../../..", import.meta.url));
