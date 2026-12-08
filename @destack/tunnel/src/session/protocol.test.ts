import { toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Frame, FrameFlag, FrameType, GoAwayCode, MAX_FRAME_BYTES } from "./frame.ts";
import { RequestHead, ResponseHead } from "./head.ts";
import { PING_MESSAGE, PONG_MESSAGE, Renewal, SESSION_FORMAT } from "./protocol.ts";
import { MAX_STREAMS, SESSION_WINDOW_BYTES } from "./session.ts";
import { MAX_WINDOW_BYTES, WINDOW_BYTES } from "./stream.ts";
import { WebSocketOpcode } from "./websocket.ts";

test("digest the tunnel protocol beside its format", async () => {
    // describe the frames with one encoded, the limits, the liveness texts, the heads and the renewal
    const { crypto } = testSimulation().environment("test");
    const frame = new Frame(FrameType.data, FrameFlag.syn | FrameFlag.fin, 7, 9, Uint8Array.of(1));
    const described = {
        frame: {
            types: FrameType,
            flags: FrameFlag,
            codes: GoAwayCode,
            encoded: frame.encode().toHex(),
        },
        limits: [
            MAX_FRAME_BYTES,
            WINDOW_BYTES,
            MAX_WINDOW_BYTES,
            SESSION_WINDOW_BYTES,
            MAX_STREAMS,
        ],
        liveness: [PING_MESSAGE, PONG_MESSAGE],
        heads: [toJsonShape(RequestHead), toJsonShape(ResponseHead)],
        opcodes: WebSocketOpcode,
        renewal: toJsonShape(Renewal),
    };

    // compare the digest beside the tag: a changed protocol takes a raised number and a new digest
    expect(await SESSION_FORMAT.describe(described, crypto)).toEqual({
        format: "destack.tunnel.session/1",
        oldest: 1,
        digest: "a58bf10612da0c548cfd2d401d531fa5b0a75fe52dc27e9eb6ba19059bc50252",
    });
});
