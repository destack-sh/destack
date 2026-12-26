import { BunEnvironment } from "@destack/environment/bun";
import { schema } from "@destack/schema";
import { join } from "node:path";
import { MachineProcess } from "../process.ts";

/** How long the fixture hangs, past its test. */
const LIFETIME_MILLISECONDS = 5000;

/** The host the fixture runs on. */
const environment = BunEnvironment.system;

/** The machine's directory, which the launch passes. */
const directory = schema.string().parse(environment.process.variables["DESTACK_DIRECTORY"]);

/** The endpoint's removal once the fixture ends. */
await using cleanup = new AsyncDisposableStack();

// take the directory as a machine does
await new MachineProcess(directory, environment).claim(cleanup);

// hear no end, as a machine waiting on the system's keychain dialog
environment.process.on("SIGTERM", () => {});

// record the start, then hang without serving
await environment.files.writeTextFile(join(directory, "started"), "");
await environment.clock.sleep(LIFETIME_MILLISECONDS);
