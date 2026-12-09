import { join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { toJsonShape } from "@destack/schema";
import { testSimulation } from "@destack/test/world";
import { DEVICE_FORMAT, ComputerDevice, DeviceIdentity } from "./device.ts";

test("refuse a device identity in a later format", async () => {
    // write an identity as a later release writes it
    const environment = testHost();
    const { files } = environment;
    const home = await files.makeTemporaryDirectory("device-");
    const later = `destack.machine.device/${DEVICE_FORMAT.current + 1}`;
    const id = "device-01996ab0-0000-7000-8000-000000000001";
    await files.writeTextFile(join(home, "device.json"), JSON.stringify({ format: later, id }));

    // open the device, and expect the format's refusal
    const refused = await refusal(
        ComputerDevice.open({ home, environment, universe: "https://example.test" }),
    );
    await files.remove(home, { recursive: true });
    expect(refused.slice(1)).toEqual([
        "DEVICE_INVALID",
        `device identity is invalid: format '${later}' is not supported: this reads 'destack.machine.device/${DEVICE_FORMAT.oldest}' to '${DEVICE_FORMAT.tag}'`,
    ]);
});

test("digest the device identity beside its format", async () => {
    // compare the digest beside the tag: a changed shape takes a raised number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await DEVICE_FORMAT.describe(toJsonShape(DeviceIdentity), crypto)).toEqual({
        format: "destack.machine.device/1",
        oldest: 1,
        digest: "9b0e5d5771bb08285f6cf14ab4728b0c23d499c59a3992ab313dd1bccbb8039e",
    });
});
