import { type Authentication, Caller, CALLER_HEADER } from "@destack/access";
import { schema } from "@destack/schema";
import { CONNECTION_PING } from "./connection.ts";

/** A call frame's head in oRPC's peer format: its identifier, type and headers. */
const CallFrameHead = schema.looseObject({
    ["i"]: schema.string(),
    ["t"]: schema.number().exactOptional(),
    ["p"]: schema.looseObject({
        ["h"]: schema.record(schema.string(), schema.string()).exactOptional(),
    }),
});

/** A connection's text frames as its peers send them: calls, their streams' events and aborts. */
export const CallFrame = {
    /** Read a call frame's call as a request below a socket's URL, absent for any other frame. */
    request(frame: string, url: string): Request | undefined {
        const head = callHead(frame);

        return head === undefined
            ? undefined
            : new Request(url, { headers: new Headers(head["p"]["h"]) });
    },

    /** Rewrite a call frame's headers by its call below a socket's URL. */
    async rewrite(
        frame: string,
        url: string,
        edit: (headers: Headers, call: Request) => Promise<void>,
    ): Promise<string> {
        // leave any frame but a call
        const head = callHead(frame);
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

/** Rewrite a call frame's headers, leaving a liveness probe and any other frame as it is. */
function rewriteCall(frame: string, edit: (headers: Headers) => void): string {
    // leave any frame but a call
    const head = callHead(frame);
    if (head === undefined) {
        return frame;
    }

    // edit the call's headers
    const payload = head["p"];
    const headers = new Headers(payload["h"]);
    edit(headers);

    return JSON.stringify({ ...head, ["p"]: { ...payload, ["h"]: Object.fromEntries(headers) } });
}

/** Read a call frame's head, absent for a liveness probe and any frame but a call. */
function callHead(frame: string): schema.Infer<typeof CallFrameHead> | undefined {
    const head = frame === CONNECTION_PING ? undefined : CallFrameHead.safeParse(JSON.parse(frame));

    return head?.success === true && head.data["t"] === undefined ? head.data : undefined;
}
