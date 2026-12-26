import { join } from "node:path";
import { DEVICE_FORMAT } from "@destack/machine/device";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { seedPlatform } from "./command.ts";

test("open the released machine's device for a seed", async () => {
    // create the device of a local machine alone
    const environment = testSimulation().environment("operator");
    const directory = join(environment.host.home, ".destack-local");
    const id = "device-01996ab0-0000-7000-8000-000000000001";
    await environment.files.mkdir(directory, { recursive: true });
    await environment.files.writeTextFile(
        join(directory, "device.json"),
        JSON.stringify({ format: DEVICE_FORMAT.tag, id }),
    );

    // look for the released machine's device
    const refused = await refusal(seedPlatform(environment, ["production"]));
    expect(refused.slice(1)).toEqual([
        "MACHINE_UNAVAILABLE",
        "the Destack machine is unavailable: has not started on this computer",
    ]);
});
