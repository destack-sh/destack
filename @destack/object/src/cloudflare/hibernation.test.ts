import { expect, test } from "@destack/test";
import { present } from "@destack/schema";
import type { HostSocket } from "../workload/socket.ts";
import { DurableObjectHibernation, type HibernatingSocket } from "./hibernation.ts";

test("answer hibernated closes", () => {
    // keep one hibernated socket under a tag, as a Durable Object woken by its close
    const events: unknown[] = [];
    const socket: HibernatingSocket = {
        readyState: WebSocket.OPEN,
        send: () => undefined,
        accept: () => undefined,
        close: (code, reason) => events.push(["answered", code, reason]),
        serializeAttachment: () => undefined,
        deserializeAttachment: () => ({
            instance: "instance-a",
            acceptance: { id: "socket-a", attachment: null },
            isVouched: false,
        }),
    };
    const hibernation = new DurableObjectHibernation(
        { acceptWebSocket: () => undefined, getTags: () => ["store"] },
        "store",
    );

    // hand its close to a host recording what it is told
    hibernation.close(
        {
            websocket: {
                open: (kept) => events.push(["opened", kept.attachment.acceptance.id]),
                message: () => undefined,
                close: (kept, code, reason) =>
                    events.push(["closed", kept.attachment.acceptance.id, code, reason]),
            },
        },
        socket,
        4000,
        "bye",
    );
    hibernation.close({ websocket: { message: () => undefined } }, socket, 1006, "");

    // expect the host to learn of the socket and its close, then each close answered
    expect(events).toEqual([
        ["opened", "socket-a"],
        ["closed", "socket-a", 4000, "bye"],
        ["answered", 4000, "bye"],
        ["answered", 1001, ""],
    ]);
});

test("discard sends once a hibernated socket closes", async () => {
    // keep one hibernated socket whose state the test sets, recording what it sends
    const sent: unknown[] = [];
    const state: { readyState: number } = { readyState: WebSocket.OPEN };
    const socket: HibernatingSocket = {
        get readyState() {
            return state.readyState;
        },
        send: (message) => sent.push(message),
        accept: () => undefined,
        close: () => undefined,
        serializeAttachment: () => undefined,
        deserializeAttachment: () => ({
            instance: "instance-a",
            acceptance: { id: "socket-a", attachment: null },
            isVouched: false,
        }),
    };
    const hibernation = new DurableObjectHibernation(
        { acceptWebSocket: () => undefined, getTags: () => ["store"] },
        "store",
    );

    // send through the host's socket while open, then once closing and closed
    const kept: HostSocket[] = [];
    hibernation.message({ websocket: { message: (each) => kept.push(each) } }, socket, "in");
    const host = present(kept[0], "the kept socket");
    await host.send("open");
    state.readyState = WebSocket.CLOSING;
    await host.send("closing");
    state.readyState = WebSocket.CLOSED;
    await host.send("closed");

    // expect only the open socket's message sent, as a WebSocket discards later ones
    expect(sent).toEqual(["open"]);
});
