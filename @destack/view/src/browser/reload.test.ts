import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { ReloadStream } from "./reload.ts";

/** A reload stream's idle frame, as the origin sends it. */
const KEEPALIVE = ":\n\n";

/** A reload stream's change frame, as the origin sends it. */
const CHANGE = "event: change\ndata:\n\n";

test("reload once the stream sends a change, reopening it when lost", async () => {
    // answer a stream lost while idle, then a lost origin, then a stream sending a change
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("page");
    const answers = [
        () => Promise.resolve(new Response(KEEPALIVE)),
        () => Promise.reject(new TypeError("fetch failed")),
        () => Promise.resolve(new Response(`${KEEPALIVE}${CHANGE}`)),
    ];
    const requested: string[] = [];
    const network = {
        ...browser.network,
        fetch: (request: Request) => {
            requested.push(request.url);
            const answer = answers.shift();
            if (answer === undefined) {
                throw new TypeError("the stream opened more often than answered");
            }

            return answer();
        },
    };

    // follow the stream of a page's build
    const stream = new ReloadStream("https://app.test/.destack/reload", "build-1", {
        ...browser,
        network,
    });
    const start = simulation.clock.now();
    await simulation.wait(stream.follow(new AbortController().signal));
    const waited = simulation.clock.now() - start;

    // open it three times, 3 s apart, and reload once, after the change alone
    expect({ requested, waited, loads: browser.navigation.loads }).toEqual({
        requested: [stream.url, stream.url, stream.url],
        waited: 6_000,
        loads: [browser.navigation.currentEntry.url],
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
