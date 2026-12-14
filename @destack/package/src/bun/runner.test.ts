import { Failure } from "@destack/error";
import { testHost } from "@destack/test/host";
import { expect, test } from "@destack/test";
import { ModuleRunner } from "./runner.ts";
import { Program } from "./program.ts";

/** An update event of a development server's stream. */
const EVENT = new TextEncoder().encode('data: {"type":"update"}\n\n');

test("load at each open and change of the update stream", async () => {
    // answer a server starting, a socket close, a stream reset, the server starting, then a stream with one event
    const following = new AbortController();
    let isSocketSent = false;
    let isStreamSent = false;
    const opened: string[] = [];
    const answers = [
        () => new Response(null, { status: 503 }),
        () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    pull(controller) {
                        // send the event, then close the socket at the next read
                        if (isSocketSent) {
                            controller.error(
                                Object.assign(new Error("socket closed"), { code: "ECONNRESET" }),
                            );
                        } else {
                            controller.enqueue(EVENT);
                            isSocketSent = true;
                        }
                    },
                }),
            ),
        () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    pull(controller) {
                        // send the event, then reset the tunnel stream at the next read
                        if (isStreamSent) {
                            controller.error(
                                Failure.error({
                                    code: "SERVICE_UNAVAILABLE",
                                    reason: "STREAM_UNAVAILABLE",
                                    domain: "@destack/tunnel",
                                    message: "stream '2' is unavailable: reset by the peer",
                                }),
                            );
                        } else {
                            controller.enqueue(EVENT);
                            isStreamSent = true;
                        }
                    },
                }),
            ),
        () => new Response(null, { status: 503 }),
        () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(EVENT);
                        following.signal.addEventListener("abort", () => controller.close());
                    },
                }),
            ),
    ];
    const send = async (path: string) => {
        opened.push(path);
        const answer = answers[opened.length - 1];
        if (answer === undefined) {
            throw new Error(`request '${path}' is invalid: the server answers five`);
        }

        return answer();
    };

    // follow until seven updates ran
    const host = testHost();
    const runner = new ModuleRunner(send, "view", Program.of({}, host.process.loader), "/");
    const updates: number[] = [];
    await runner.follow(following.signal, async () => {
        updates.push(opened.length);
        if (updates.length === 7) {
            following.abort();
        }
    });

    // load at the refused first open, at each open, and at each event, skipping the later refusal
    expect({ updates, opened }).toEqual({
        updates: [1, 2, 2, 3, 3, 5, 5],
        opened: ["@events/view", "@events/view", "@events/view", "@events/view", "@events/view"],
    });
});
