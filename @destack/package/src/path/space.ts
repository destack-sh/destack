import { OriginPath } from "./origin.ts";

/** The root of the paths a space's host answers itself. */
const ROOT = `${OriginPath.root}/space` as const;

/** The paths a space's host answers itself, beside its installations' mounts. */
export const SpacePath = {
    /** Call through one of the person's connections, each below by its identifier. */
    connection: `${ROOT}/connection`,
} as const;
