import { compareJsonSchemas } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { Head, type RequestHead, type ResponseHead } from "./head.ts";
import { TunnelMetadata } from "../client/client.ts";
import { describeSession, SessionDescription } from "../inspect/session.ts";
import { Renewal, SESSION_FORMAT } from "./protocol.ts";

/** The directory of the session of each release people still run. */
const RELEASES = new URL("../../tests/fixture/release/", import.meta.url);

test("talk to the relays and machines of earlier releases", async () => {
    // read each release's session
    const { files } = testHost();
    const entries = await files.readDirectory(fileURLToPath(RELEASES));
    const names = entries.map(({ name }) => name).filter((name) => name.endsWith(".json.gz"));
    const releases = await Promise.all(
        names.map(async (name) => {
            const bytes = await files.readFile(fileURLToPath(new URL(name, RELEASES)));

            return SessionDescription.parse(
                JSON.parse(new TextDecoder().decode(gunzipSync(bytes))),
            );
        }),
    );

    // read the formats of those releases and no older one
    const numbers = releases.map(({ format }) => Number(format.split("/")[1]));
    expect(SESSION_FORMAT.oldest).toBe(Math.min(...numbers));

    // send the same frames, and messages either side reads without the fields it lacks
    const session = describeSession();
    for (const { frames, messages } of releases) {
        const changed = Object.entries(messages).filter(
            ([name, before]) =>
                compareJsonSchemas(before, session.messages[name] ?? {}, { unknown: "ignore" }) !==
                "same",
        );
        expect(changed.map(([name]) => name)).toEqual([]);
        expect(frames).toEqual(session.frames);
    }
});

test("read messages with later fields", () => {
    // write each message with a field beside its own
    const request: RequestHead = { method: "GET", url: "https://laptop.test/", headers: [] };
    const response: ResponseHead = { status: 200, headers: [] };
    const renewal: Renewal = { name: "laptop.test", lapsesAt: 1 };
    const metadata: TunnelMetadata = { resource: "urn:relay" };
    const later = { later: 1 };

    // read each without that field
    expect({
        request: Head.decodeRequest(Head.encode({ ...request, ...later })),
        response: Head.decodeResponse(Head.encode({ ...response, ...later })),
        renewal: Renewal.parse({ ...renewal, ...later }),
        metadata: TunnelMetadata.parse({ ...metadata, ...later }),
    }).toEqual({ request, response, renewal, metadata });
});
