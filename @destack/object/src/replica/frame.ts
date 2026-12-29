import { type Authentication, Caller, CALLER_HEADER } from "@destack/access";
import { present, schema } from "@destack/schema";
import { encodeResponseMessage, MessageType } from "@orpc/standard-server-peer";
import type { CallError } from "../error/call.ts";
import { CONNECTION_PING } from "./connection.ts";

/** Non-call oRPC control frame types: stream events (3) and aborts (4). */
const CONTROL_FRAME_TYPES = new Set([3, 4]);

/** Header entries in a call frame: a string map or an array of `[name, value]` pairs. */
const CallFrameHeaders = schema.union([
    schema.record(schema.string(), schema.string()),
    schema.array(schema.tuple([schema.string(), schema.string()])),
]);

/** A call frame's head in oRPC's peer format: its identifier, type and headers. */
const CallFrameHead = schema.looseObject({
    ["i"]: schema.string(),
    ["t"]: schema.number().exactOptional(),
    ["p"]: schema.looseObject({
        ["h"]: CallFrameHeaders.exactOptional(),
    }),
});

/** A control frame's head in oRPC's peer format: stream event or abort. */
const ControlFrameHead = schema.looseObject({
    ["i"]: schema.string(),
    ["t"]: schema.number(),
});

/** A connection's text frames as its peers send them: calls, their streams' events and aborts. */
export const CallFrame = {
    /** Read a call frame as a request below a socket's URL, absent for pings and control frames. */
    request(frame: string, url: string): Request | undefined {
        const head = parseFrame(frame);

        return head === undefined
            ? undefined
            : new Request(url, { headers: new Headers(head["p"]["h"]) });
    },

    /** Answer a call frame with a failure, as a server answers a failed call. */
    async refuse(frame: string, refused: CallError<string, unknown>): Promise<string> {
        // answer under the call's identifier
        const { i: id } = present(parseFrame(frame), "the refused call's frame");
        const encoded = await encodeResponseMessage(id, MessageType.RESPONSE, {
            status: refused.status,
            headers: {},
            body: { json: refused.toJSON() },
        });

        return typeof encoded === "string" ? encoded : new TextDecoder().decode(encoded);
    },

    /** Rewrite a call frame's headers by its call below a socket's URL. */
    async rewrite(
        frame: string,
        url: string,
        edit: (headers: Headers, call: Request) => Promise<void>,
    ): Promise<string> {
        // leave pings and valid control frames untouched, failing closed on any other frame
        const head = parseFrame(frame);
        if (head === undefined) {
            return frame;
        }

        // edit the call's headers
        const payload = head["p"];
        const headers = new Headers(payload["h"]);
        await edit(headers, new Request(url, { headers: new Headers(headers) }));

        return JSON.stringify({
            ...head,
            ["p"]: { ...payload, ["h"]: Object.fromEntries(headers) },
        });
    },

    /** Forward a call frame's caller a host vouched for, absent for an anonymous one. */
    forward(frame: string, authentication: Authentication | undefined): string {
        return rewriteCall(frame, (headers) => {
            // replace the call's own credentials with the vouched caller
            headers.delete("authorization");
            headers.delete(CALLER_HEADER);
            if (authentication !== undefined) {
                Caller.forward(authentication, headers);
            }
        });
    },
};

/** Rewrite a call frame's headers, leaving pings and valid control frames untouched. */
function rewriteCall(frame: string, edit: (headers: Headers) => void): string {
    // leave pings and valid control frames untouched, failing closed on any other frame
    const head = parseFrame(frame);
    if (head === undefined) {
        return frame;
    }

    // edit the call's headers
    const payload = head["p"];
    const headers = new Headers(payload["h"]);
    edit(headers);

    return JSON.stringify({ ...head, ["p"]: { ...payload, ["h"]: Object.fromEntries(headers) } });
}

/** Parse a call frame's head, returning undefined only for pings and valid control frames. */
function parseFrame(frame: string): schema.Infer<typeof CallFrameHead> | undefined {
    // pass liveness probes through untouched
    if (frame === CONNECTION_PING) {
        return undefined;
    }

    // parse JSON and accept either a call frame (no `t`) or an oRPC control frame (`t` in {3, 4})
    const parsed: unknown = JSON.parse(frame);
    const call = CallFrameHead.safeParse(parsed);
    if (call.success && call.data["t"] === undefined) {
        return call.data;
    }
    // accept oRPC control frames (`t` in {3, 4}) without rewriting
    const control = ControlFrameHead.safeParse(parsed);
    if (control.success && CONTROL_FRAME_TYPES.has(control.data["t"])) {
        return undefined;
    }

    // fail closed on any unrecognized frame
    throw new TypeError("connection frame is invalid: expected a call, control, or ping frame");
}
