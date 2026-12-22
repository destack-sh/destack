import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { ReloadStream } from "./reload.ts";

/** A reload stream's idle frame, as the origin sends it. */
const KEEPALIVE = ":\n\n";

/** A reload stream's change frame, as the origin sends it. */
const CHANGE = "event: change\ndata:\n\n";

test("end once the stream sends a change, reopening it when lost or unavailable", async () => {
    // end, lose, then find the origin unavailable
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("page");
    const responses = [
        () => Promise.resolve(new Response(KEEPALIVE)),
        () => Promise.reject(new TypeError("fetch failed")),
        () => Promise.resolve(new Response(null, { status: 503 })),
        () => Promise.resolve(new Response(`${KEEPALIVE}${CHANGE}`)),
    ];
    const requested: string[] = [];
    const network = {
        ...browser.network,
        fetch: (request: Request) => {
            requested.push(request.url);
            const response = responses.shift();
            if (response === undefined) {
                throw new TypeError("the stream opened more often than the test responds");
            }

            return response();
        },
    };

    // follow the stream of a page's build
    const stream = new ReloadStream("https://app.test/.destack/reload", "build-1", {
        ...browser,
        network,
    });
    const start = simulation.clock.now();
    const end = await simulation.wait(stream.follow(new AbortController().signal));
    const waited = simulation.clock.now() - start;

    // expect four opens 3 s apart and no reload
    expect({ requested, waited, end, loads: browser.navigation.loads }).toEqual({
        requested: [stream.url, stream.url, stream.url, stream.url],
        waited: 9_000,
        end: "change",
        loads: [],
    });
});

test("read one stream among a browser's tabs", async () => {
    // open a stream that stays open until it sends a change or its page stops
    await using simulation = testSimulation();
    const browsers = new BrowserSimulation(simulation);
    const opened: string[] = [];
    const changing = new AbortController();
    const follow = (tab: string, signal: AbortSignal) => {
        const browser = browsers.environment(tab);
        const fetch = async () => {
            opened.push(tab);
            const body = new ReadableStream<Uint8Array>({
                start: (controller) => {
                    // send the change, at once when the build is another already
                    const send = () => {
                        controller.enqueue(new TextEncoder().encode(CHANGE));
                        controller.close();
                    };
                    if (changing.signal.aborted) {
                        send();
                    }
                    // else wait for the change, or lose the stream as its page stops
                    else {
                        const lose = () => controller.error(signal.reason);
                        changing.signal.addEventListener("abort", send, { once: true, signal });
                        signal.addEventListener("abort", lose, { once: true });
                    }
                },
            });

            return new Response(body);
        };
        const environment = { ...browser, network: { ...browser.network, fetch } };

        return new ReloadStream("https://app.test/.destack/reload", "build-1", environment).follow(
            signal,
        );
    };

    // follow the build in three tabs, of which one stops while it waits
    const [firstStop, secondStop] = [new AbortController(), new AbortController()];
    const first = follow("first", firstStop.signal);
    const second = follow("second", secondStop.signal);
    const third = follow("third", new AbortController().signal);
    await simulation.wait(simulation.clock.sleep(1));
    secondStop.abort();
    expect([[...opened], await simulation.wait(second)]).toEqual([["first"], "stop"]);

    // hand the stream to the next tab once the first closes
    const fourth = follow("fourth", new AbortController().signal);
    firstStop.abort();
    expect(await simulation.wait(first)).toBe("stop");
    await simulation.wait(simulation.clock.sleep(1));
    expect(opened).toEqual(["first", "third"]);

    // tell each tab of the change, the waiting one from a stream of its own
    changing.abort();
    expect(await simulation.wait(Promise.all([third, fourth]))).toEqual(["change", "change"]);
    expect(opened).toEqual(["first", "third", "fourth"]);
});

test("read a change among a stream's frames", () => {
    expect([
        ReloadStream.isChanged(""),
        ReloadStream.isChanged(KEEPALIVE),
        ReloadStream.isChanged(`${KEEPALIVE}${KEEPALIVE}`),
        ReloadStream.isChanged(`${KEEPALIVE}${CHANGE}`),
    ]).toEqual([false, false, false, true]);
});
