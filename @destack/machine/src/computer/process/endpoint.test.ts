import { toJsonShape } from "@destack/schema";
import { testSimulation } from "@destack/test/world";
import { join } from "node:path";
import { Bookmark } from "@destack/object";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { ENDPOINT_FILE, ENDPOINT_FORMAT, Loopback, LoopbackEndpoint } from "./endpoint.ts";

test("refuse an endpoint file in a later format", async () => {
    // publish an endpoint as a later release writes it
    const environment = testHost();
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("endpoint-");
    const later = `destack.machine.endpoint/${ENDPOINT_FORMAT.current + 1}`;
    const endpoint = {
        format: later,
        port: 4100,
        token: "0".repeat(64),
        machine: "machine-019a0000-0000-7000-8000-000000000001",
        device: "device-019a0000-0000-7000-8000-000000000002",
    };
    await files.writeTextFile(join(directory, ENDPOINT_FILE), JSON.stringify(endpoint));

    // read it, and expect the format's refusal
    const refused = await refusal(new Loopback(directory, environment, new Bookmark()).read());
    await files.remove(directory, { recursive: true });
    expect(refused.slice(1)).toEqual([
        "ENDPOINT_INVALID",
        `the local machine endpoint is invalid: format '${later}' is not supported: this reads 'destack.machine.endpoint/${ENDPOINT_FORMAT.oldest}' to '${ENDPOINT_FORMAT.tag}'`,
    ]);
});

test("read an endpoint file with later fields", async () => {
    // publish an endpoint with a field beside its own
    const environment = testHost();
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("endpoint-");
    const endpoint = {
        format: ENDPOINT_FORMAT.tag,
        port: 4100,
        token: "0".repeat(64),
        machine: "machine-019a0000-0000-7000-8000-000000000001",
        device: "device-019a0000-0000-7000-8000-000000000002",
    };
    const text = JSON.stringify({ ...endpoint, later: 1 });
    await files.writeTextFile(join(directory, ENDPOINT_FILE), text);

    // read it without that field
    const read = await new Loopback(directory, environment, new Bookmark()).read();
    await files.remove(directory, { recursive: true });
    expect<unknown>(read).toEqual(endpoint);
});

test("digest the loopback endpoint beside its format", async () => {
    // compare the digest beside the tag: a changed shape takes a raised number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await ENDPOINT_FORMAT.describe(toJsonShape(LoopbackEndpoint), crypto)).toEqual({
        format: "destack.machine.endpoint/1",
        oldest: 1,
        digest: "7839ff3fd159c4c2f12b2ee8baaf09841ac721d20075ddee928781fcf7fab8cd",
    });
});
