import { testHost } from "@destack/test/host";
import { expect, test } from "@destack/test";
import { ModuleRunner } from "./runner.ts";
import { Program } from "./program.ts";

/** An update event of a development server's stream. */
const EVENT = new TextEncoder().encode('data: {"type":"update"}\n\n');

test("follow updates across a closed stream", async () => {
    // answer a stream closed after one event, then a server starting, then a stream with one more event
    const following = new AbortController();
    let isSent = false;
    const opened: string[] = [];
    const answers = [
        () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    pull(controller) {
                        // send the event, then close the socket at the next read
                        if (isSent) {
                            controller.error(
                                Object.assign(new Error("socket closed"), { code: "ECONNRESET" }),
                            );
                        } else {
                            controller.enqueue(EVENT);
                            isSent = true;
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
            throw new Error(`request '${path}' is invalid: the server answers three`);
        }

        return answer();
    };

    // follow until three updates ran
    const host = testHost();
    const runner = new ModuleRunner(send, "view", Program.of({}, host.process.loader), "/");
    let updates = 0;
    await runner.follow(following.signal, async () => {
        updates += 1;
        if (updates === 3) {
            following.abort();
        }
    });

    // update at the first event, once after reconnecting, and at the second event
    expect({ updates, opened }).toEqual({
        updates: 3,
        opened: ["@events/view", "@events/view", "@events/view"],
    });
});
