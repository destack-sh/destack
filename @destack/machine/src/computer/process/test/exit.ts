import { BunEnvironment } from "@destack/environment/bun";

/** The host the fixture runs on. */
const environment = BunEnvironment.system;

// record the runtime directory, then exit before serving
await environment.files.writeTextFile("started", await environment.files.runtimeDirectory());
environment.process.exitCode = 1;
