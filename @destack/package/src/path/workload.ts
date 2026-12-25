import { OriginPath } from "./origin.ts";

/** The root of the paths a host and a workload's runner call each other at. */
const ROOT = `${OriginPath.root}/workload` as const;

/** The paths a host and a workload's runner call each other at. */
export const WorkloadPath = {
    /** Start the workload in its runner. */
    start: `${ROOT}/start`,
    /** Drain the workload and forget its start. */
    stop: `${ROOT}/stop`,
    /** Ring an instance's alarm. */
    alarm: `${ROOT}/alarm`,

    /** Run a handler in the runner. */
    handler: `${ROOT}/handler`,
    /** Render a view in the runner. */
    view: `${ROOT}/view`,
    /** Exchange a hibernated socket's messages and closes, each socket below by its identifier. */
    socket: `${ROOT}/socket`,

    /** Read the build's files through the host, each below by its path. */
    build: `${ROOT}/build`,
    /** Call an address through the host as the installation, each below by its address. */
    egress: `${ROOT}/egress`,
    /** Call an import of a run from its export. */
    import: `${ROOT}/import`,
} as const;
