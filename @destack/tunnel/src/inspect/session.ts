import { schema, toJsonShape } from "@destack/schema";
import { TunnelMetadata } from "../client/client.ts";
import { Frame, FrameFlag, FrameType, GoAwayCode, MAX_FRAME_BYTES } from "../session/frame.ts";
import { RequestHead, ResponseHead } from "../session/head.ts";
import { PING_MESSAGE, PONG_MESSAGE, Renewal, SESSION_FORMAT } from "../session/protocol.ts";
import { MAX_STREAMS, SESSION_WINDOW_BYTES } from "../session/session.ts";
import { MAX_WINDOW_BYTES, WINDOW_BYTES } from "../session/stream.ts";
import { WebSocketOpcode } from "../session/websocket.ts";

/** The session between a machine and a relay. */
export const SessionDescription = schema.object({
    /** The tag of the session's format. */
    format: schema.string(),
    /** The frames' types, flags and codes, the limits, the liveness texts and the opcodes. */
    frames: schema.jsonObject(),
    /** The schemas of the heads, the renewal and the relay's metadata, by name. */
    messages: schema.record(schema.string(), schema.jsonObject()),
});
/** The session between a machine and a relay. */
export type SessionDescription = schema.Infer<typeof SessionDescription>;

/** Describe the session that this engine serves and opens. */
export function describeSession(): SessionDescription {
    // encode one frame
    const frame = new Frame(FrameType.data, FrameFlag.syn | FrameFlag.fin, 7, 9, Uint8Array.of(1));

    return SessionDescription.parse({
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
}
