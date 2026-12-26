import { BunEnvironment } from "@destack/environment/bun";
import { schema } from "@destack/schema";
import { join } from "node:path";
import { ENDPOINT_FORMAT, LOCK_FILE } from "../endpoint.ts";
import { MachineProcess } from "../process.ts";

/** How long the fixture migrates before it serves, past its first caller's wait. */
const MIGRATION_MILLISECONDS = 1500;

/** How long the fixture stays up after it published its endpoint, past its test. */
const LIFETIME_MILLISECONDS = 5000;

/** The host the fixture runs on. */
const environment = BunEnvironment.system;

/** The machine's directory, which the launch passes. */
const directory = schema.string().parse(environment.process.variables["DESTACK_DIRECTORY"]);

/** The endpoint's removal once the fixture ends. */
await using cleanup = new AsyncDisposableStack();

/** The directory's lock, which the fixture takes as a machine does. */
const lock = await environment.files.tryLock(join(directory, LOCK_FILE), "exclusive");
// fail while another machine holds it
if (lock === undefined) {
    throw new Error("cannot start the machine: already running");
}
cleanup.defer(() => lock.close());

// log and record the start, then migrate for a while
environment.process.stderr.writeSync("migrating\n");
await environment.files.writeTextFile(join(directory, "started"), `${environment.process.id}\n`, {
    append: true,
});
await environment.clock.sleep(MIGRATION_MILLISECONDS);

/** The fixture's loopback server, always ready. */
const server = environment.server.http({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("ok\n"),
});
cleanup.defer(() => server.stop(true));

// publish an endpoint in the directory, then stay up a while
await new MachineProcess(directory, environment).publish(cleanup, {
    format: ENDPOINT_FORMAT.tag,
    port: Number(server.url.port),
    token: "0".repeat(64),
    machine: schema.identifier("machine").parse("machine-01996ab0-0000-7000-8000-000000000001"),
    device: schema.identifier("device").parse("device-01996ab0-0000-7000-8000-000000000001"),
});
await environment.clock.sleep(LIFETIME_MILLISECONDS);
