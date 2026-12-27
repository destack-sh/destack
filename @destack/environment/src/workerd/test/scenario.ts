import { WorkerdEnvironment } from "../environment.ts";

/** The response the scenario reads, given by its address in the request's query. */
export default {
    /** Read the target's body decoded and as stored, answering each one's length and encoding. */
    async fetch(request: Request): Promise<Response> {
        // answer a socket's events where the request asks for one
        const { searchParams } = new URL(request.url);
        const { crypto, network } = WorkerdEnvironment.system;
        const address = searchParams.get("socket");
        if (address !== null) {
            return Response.json(await eventsOf(address));
        }

        // hash the request's body chunk by chunk where the request has one
        if (request.body !== null) {
            const digest = await crypto.digest("SHA-512", request.body);

            return Response.json(new Uint8Array(digest).toHex());
        }

        // read the target twice through the isolate's network
        const target = searchParams.get("target") ?? "";
        const decoded = await network.fetch(new Request(target));
        const stored = await network.fetch(new Request(target), { decompress: false });

        // answer each body's length beside the encoding its response names
        return Response.json({
            decoded: [
                (await decoded.arrayBuffer()).byteLength,
                decoded.headers.get("content-encoding"),
            ],
            stored: [
                (await stored.arrayBuffer()).byteLength,
                stored.headers.get("content-encoding"),
            ],
        });
    },
};

/** Forward an upgrade to an address, send one message and list the socket's events. */
async function eventsOf(address: string): Promise<string[]> {
    // open it with a subprotocol and a header of its own
    const { network } = WorkerdEnvironment.system;
    const headers = {
        upgrade: "websocket",
        "sec-websocket-protocol": "notes",
        forwarded: "host=notes.test",
    };
    const socket = network.forward(new Request("https://notes.test/", { headers }), address);

    // record its events until it closes
    const events: string[] = [];
    const closed = Promise.withResolvers<void>();
    socket.addEventListener("open", () => {
        events.push(`open ${socket.protocol}`);
        socket.send("hello");
    });
    socket.addEventListener("message", ({ data }) => void events.push(`message ${String(data)}`));
    socket.addEventListener("error", (event) => {
        events.push(`error ${event instanceof ErrorEvent ? event.message : ""}`);
    });
    socket.addEventListener("close", ({ code, reason }) => {
        events.push(`close ${String(code)} ${reason}`);
        closed.resolve();
    });
    await closed.promise;

    return events;
}
