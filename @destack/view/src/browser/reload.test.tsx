import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { makePageLeave } from "../location/leave.ts";
import { PageUpdate, ReloadStream } from "./reload.ts";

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

/** A page as a person left it when its origin serves another build. */
interface Visit {
    /** Whether the page is hidden. */
    readonly isHidden?: boolean;
    /** Whether a reload brought the page here. */
    readonly isReloaded?: boolean;
    /** Whether another page of the origin is open until the person hides this one. */
    readonly isAccompanied?: boolean;
    /** Put something on the page, returning how to take it off. */
    readonly place?: () => () => void;
}

/** Put a focused element on the page, returning how to take it off. */
function append(name: "input" | "iframe"): () => void {
    const element = document.createElement(name);
    document.body.append(element);
    element.focus();

    return () => element.remove();
}

/** Put a frame of another origin on the page, returning how to take it off. */
function appendFrame(): () => void {
    // hide its document
    const remove = append("iframe");
    const [frame] = document.querySelectorAll("iframe");
    Object.defineProperty(frame, "contentDocument", { value: null });

    return remove;
}

/** Play a sound on the page, returning how to take it off. */
function play(): () => void {
    const audio = document.createElement("audio");
    Object.defineProperty(audio, "paused", { value: false });
    document.body.append(audio);

    return () => audio.remove();
}

/** Serve another build to a visited page, then clear it and hide it. */
async function outdate({
    isHidden = false,
    isReloaded = false,
    isAccompanied = false,
    place,
}: Visit) {
    // open the page as the person left it
    await using simulation = testSimulation();
    const browsers = new BrowserSimulation(simulation);
    const browser = browsers.environment("page");
    const { display, navigation } = browser;
    const entry = Object.assign(performance.mark("page"), { type: "reload" });
    const reading = vi.spyOn(performance, "getEntriesByType");
    reading.mockReturnValue(isReloaded ? [entry] : []);
    onTestFinished(() => reading.mockRestore());
    const remove = place?.();
    if (isHidden) {
        display.turn("hidden");
    }

    // open another page, which stays on its build
    const closing = new AbortController();
    if (isAccompanied) {
        const other = browsers.environment("other");
        void new PageUpdate(other).stand(closing.signal);
    }

    // serve another build
    const network = { ...browser.network, fetch: async () => new Response(CHANGE) };
    const update = new PageUpdate({ ...browser, network });
    const { signal } = new AbortController();
    void update.stand(signal);
    update.follow("https://app.test/reload", "build-1", "2026.12.1", signal);
    await simulation.wait(simulation.clock.sleep(1));
    const atOnce = navigation.loads.length;
    const isOffered = update.isOutdated();

    // clear the page, close the other one and hide it
    remove?.();
    closing.abort();
    display.turn("visible");
    await simulation.wait(simulation.clock.sleep(1));
    display.turn("hidden");
    await simulation.wait(simulation.clock.sleep(1));

    return { atOnce, isOffered, afterHiding: navigation.loads.length };
}

test("reload an outdated page once it is hidden", async () => {
    // reload a hidden page at once, and offer it in front until the person leaves
    const offered = { atOnce: 0, isOffered: true, afterHiding: 1 };
    expect({
        hidden: await outdate({ isHidden: true }),
        front: await outdate({}),
    }).toEqual({ hidden: { atOnce: 1, isOffered: false, afterHiding: 1 }, front: offered });

    // wait on a page with work, typing or a sound until it is clear
    expect({
        unsaved: await outdate({ isHidden: true, place: makePageLeave }),
        typing: await outdate({ isHidden: true, place: () => append("input") }),
        playing: await outdate({ isHidden: true, place: play }),
        framing: await outdate({ isHidden: true, place: appendFrame }),
    }).toEqual({ unsaved: offered, typing: offered, playing: offered, framing: offered });

    // wait for the person to leave a page a reload brought here
    expect(await outdate({ isHidden: true, isReloaded: true })).toEqual(offered);
});

test("offer the reload while another page of the origin is open", async () => {
    // reload once the other page closed and the person leaves
    expect(await outdate({ isHidden: true, isAccompanied: true })).toEqual({
        atOnce: 0,
        isOffered: true,
        afterHiding: 1,
    });
});

test("leave a page that stops while it looks for other pages", async () => {
    // stop a hidden page as it reads the locks
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("page");
    browser.display.turn("hidden");
    const stopping = new AbortController();
    const query = async () => {
        stopping.abort();

        return await browser.locks.query();
    };
    const network = { ...browser.network, fetch: async () => new Response(CHANGE) };
    const update = new PageUpdate({ ...browser, network, locks: { ...browser.locks, query } });
    update.follow("https://app.test/reload", "build-1", "2026.12.1", stopping.signal);
    await simulation.wait(simulation.clock.sleep(1));

    expect({
        isStopped: stopping.signal.aborted,
        loads: browser.navigation.loads,
        isOffered: update.isOutdated(),
    }).toEqual({ isStopped: true, loads: [], isOffered: false });
});

test("offer the reload for an app opened again", async () => {
    // follow an app's build until the person closes the app
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("page");
    const frames = [KEEPALIVE, CHANGE];
    const network = {
        ...browser.network,
        fetch: async () => new Response(frames.shift()),
    };
    const update = new PageUpdate({ ...browser, network });
    const closing = new AbortController();
    update.follow("https://app.test/reload", "build-1", "2026.12.1", closing.signal);
    await simulation.wait(simulation.clock.sleep(1));
    closing.abort();
    const isOfferedClosed = update.isOutdated();

    // open the same build again, which the origin replaced since
    const { signal } = new AbortController();
    update.follow("https://app.test/reload", "build-1", "2026.12.1", signal);
    await simulation.wait(simulation.clock.sleep(1));

    expect({ isOfferedClosed, isOffered: update.isOutdated() }).toEqual({
        isOfferedClosed: false,
        isOffered: true,
    });
});
