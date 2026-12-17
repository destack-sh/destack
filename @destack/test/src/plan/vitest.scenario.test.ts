import { expect, test } from "vitest";
import { testHost } from "../host/index.ts";

/** The configuration module, which Vitest loads before any transform of ours. */
const CONFIGURATION = new URL("vitest.ts", import.meta.url).pathname;

test("load the configuration in plain Node", async () => {
    // import the configuration in a Node process without our transform
    const command = [
        "node",
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(CONFIGURATION)})`,
    ];
    const output = await testHost()
        .process.spawn(command, { stdout: "pipe", stderr: "pipe" })
        .output();
    const stderr = new TextDecoder().decode(output.stderr);

    // load it whole, since a transformed module in its imports throws there
    expect([output.code, stderr]).toEqual([0, ""]);
});
