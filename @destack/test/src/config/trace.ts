import { join } from "node:path";

/** The directory below the package a failed test's world writes its trace to. */
const TRACE_DIRECTORY = ".destack/test/trace";

/** Make a trace file's path below a package from a name, made safe for paths. */
export function tracePath(workingDirectory: string, name: string): string {
    const safe = name.toLowerCase().replaceAll(/[^a-z0-9.]+/gu, "-");

    return join(workingDirectory, TRACE_DIRECTORY, safe);
}
