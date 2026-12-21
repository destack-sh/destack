import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { ReloadStream } from "./reload.ts";

/** A reload stream's idle frame, as the origin sends it. */
const KEEPALIVE = ":\n\n";

/** A reload stream's change frame, as the origin sends it. */
const CHANGE = "event: change\ndata:\n\n";

test("end once the stream sends a change, reopening it when lost or unavailable", async () => {
    // end a stream while idle, lose the origin, find it unavailable, then send a change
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

test("read a change among a stream's frames", () => {
    expect([
        ReloadStream.isChanged(""),
        ReloadStream.isChanged(KEEPALIVE),
        ReloadStream.isChanged(`${KEEPALIVE}${KEEPALIVE}`),
        ReloadStream.isChanged(`${KEEPALIVE}${CHANGE}`),
    ]).toEqual([false, false, false, true]);
});
