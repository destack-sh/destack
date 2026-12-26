import { BunEnvironment } from "@destack/environment/bun";

/** The host the fixture runs on. */
const environment = BunEnvironment.system;

// record the start in the working directory, then exit as a machine failing before it serves does
await environment.files.writeTextFile("started", "");
environment.process.exitCode = 1;
