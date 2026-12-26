import { compareJsonSchemas, schema, toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { fileURLToPath } from "node:url";
import { Frame, FrameFlag, FrameType, GoAwayCode, MAX_FRAME_BYTES } from "./frame.ts";
import { Head, RequestHead, ResponseHead } from "./head.ts";
import { TunnelMetadata } from "../client/client.ts";
import { PING_MESSAGE, PONG_MESSAGE, Renewal, SESSION_FORMAT } from "./protocol.ts";
import { MAX_STREAMS, SESSION_WINDOW_BYTES } from "./session.ts";
import { MAX_WINDOW_BYTES, WINDOW_BYTES } from "./stream.ts";
import { WebSocketOpcode } from "./websocket.ts";

/** The directory of the session of each release people still run. */
const RELEASES = new URL("../../tests/fixture/release/", import.meta.url);

/** A session as a release describes it. */
const SessionDescription = schema.object({
    /** The tag of the session's format. */
    format: schema.string(),
    /** The frames' types, flags and codes, the limits, the liveness texts and the opcodes. */
    frames: schema.jsonObject(),
    /** The schemas of the heads, the renewal and the relay's metadata, by name. */
    messages: schema.record(schema.string(), schema.jsonObject()),
});

test("talk to the relays and machines of earlier releases", async () => {
    // describe the frames with one encoded, the limits, the liveness texts and the messages
    const frame = new Frame(FrameType.data, FrameFlag.syn | FrameFlag.fin, 7, 9, Uint8Array.of(1));
    const session = SessionDescription.parse({
        format: SESSION_FORMAT.tag,
        frames: {
            types: FrameType,
            flags: FrameFlag,
            codes: GoAwayCode,
            encoded: frame.encode().toHex(),
            limits: [
                MAX_FRAME_BYTES,
                WINDOW_BYTES,
                MAX_WINDOW_BYTES,
                SESSION_WINDOW_BYTES,
                MAX_STREAMS,
            ],
            liveness: [PING_MESSAGE, PONG_MESSAGE],
            opcodes: WebSocketOpcode,
        },
        messages: {
            request: toJsonShape(RequestHead),
            response: toJsonShape(ResponseHead),
            renewal: toJsonShape(Renewal),
            metadata: toJsonShape(TunnelMetadata),
        },
    });

    // read each release's session
    const { files } = testHost();
    const entries = await files.readDirectory(fileURLToPath(RELEASES));
    const names = entries.map(({ name }) => name).filter((name) => name.endsWith(".json"));
    const releases = await Promise.all(
        names.map(async (name) => {
            const text = await files.readTextFile(fileURLToPath(new URL(name, RELEASES)));

            return SessionDescription.parse(JSON.parse(text));
        }),
    );

    // read the formats of those releases and no older one
    const numbers = releases.map(({ format }) => Number(format.split("/")[1]));
    expect(SESSION_FORMAT.oldest).toBe(Math.min(...numbers));

    // send the same frames, and messages either side reads without the fields it lacks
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
