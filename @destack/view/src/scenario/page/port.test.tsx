import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { MemoryPort } from "./port.ts";

test("report a framed page's failure to the framing page", async () => {
    // host the page's frames, collecting their failures
    const failures: string[] = [];
    const { promise: failed, resolve } = Promise.withResolvers<void>();
    MemoryPort.host(globalThis.window, () => ({
        globals: {},
        channel: "framing",
        socket: () => {
            throw new TypeError("the test opens no sockets");
        },
        find: async () => await Promise.resolve(undefined),
        fail: (message) => {
            failures.push(message);
            resolve();
        },
    }));

    // greet it as a framed page, and take the port it welcomes the frame with
    const frame = new MessageChannel();
    const { promise: welcomed, resolve: welcome } = Promise.withResolvers<MessagePort>();
    frame.port2.addEventListener("message", (event) =>
        welcome(present(event.ports[0], "the port")),
    );
    frame.port2.start();
    const greeting = new MessageEvent("message", {
        data: MemoryPort.greeting,
        source: frame.port1,
    });
    globalThis.window.dispatchEvent(greeting);
    const port = new MemoryPort(await welcomed, {}, null);

    // fail on the framed side
    port.fail(new TypeError("'a scenario of view 'command'' is missing"));
    await failed;

    expect(failures).toEqual(["TypeError: 'a scenario of view 'command'' is missing"]);
});
