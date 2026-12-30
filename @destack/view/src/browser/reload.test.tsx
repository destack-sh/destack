import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { t } from "@destack/locale";
import { Digest, schema } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { makePageLeave } from "../location/leave.ts";
import { Reload, ReloadStream } from "./reload.ts";

/** The schema of an installation's identifier. */
const installationId = schema.identifier("installation");

/** A reload stream's idle frame, as the origin sends it. */
const KEEPALIVE = ":\n\n";

/** A reload stream's change frame, as the origin sends it. */
const CHANGE = 'event: change\ndata: {"version":"2026.12.2","destack":"2026.12.3"}\n\n';

/** How the stream ends once the origin sends the change. */
const CHANGED = {
    kind: "change",
    versions: { version: "2026.12.2", destack: "2026.12.3" },
} as const;

/** The link of the page's build. */
const LINK = Digest.parse("1".repeat(64));

/** The installation the page shows. */
const CANVAS = {
    id: installationId.parse("installation-01a2c87c-cfe3-70f0-a87e-d1bdcc1527b8"),
    name: "canvas",
};

/** The release the page runs. */
const CURRENT = {
    package: {
        title: t.context("title")`Canvas`,
        icon: "palette",
        color: "purple",
    },
    version: "2026.12.1",
} as const;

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
        end: CHANGED,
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
    expect([[...opened], await simulation.wait(second)]).toEqual([["first"], { kind: "stop" }]);

    // hand the stream to the next tab once the first closes
    const fourth = follow("fourth", new AbortController().signal);
    firstStop.abort();
    expect(await simulation.wait(first)).toEqual({ kind: "stop" });
    await simulation.wait(simulation.clock.sleep(1));
    expect(opened).toEqual(["first", "third"]);

    // tell each tab of the change, the waiting one from a stream of its own
    changing.abort();
    expect(await simulation.wait(Promise.all([third, fourth]))).toEqual([CHANGED, CHANGED]);
    expect(opened).toEqual(["first", "third", "fourth"]);
});

test("read a change among a stream's frames", () => {
    expect([
        ReloadStream.versions(""),
        ReloadStream.versions(KEEPALIVE),
        ReloadStream.versions(`${KEEPALIVE}${KEEPALIVE}`),
        ReloadStream.versions(`${KEEPALIVE}event: change\ndata:\n\n`),
        ReloadStream.versions(`${KEEPALIVE}${CHANGE}`),
    ]).toEqual([undefined, undefined, undefined, null, CHANGED.versions]);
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
        void new Reload(other).stand(closing.signal);
    }

    // serve another build
    const network = { ...browser.network, fetch: async () => new Response(CHANGE) };
    const reload = new Reload({ ...browser, network });
    const { signal } = new AbortController();
    void reload.stand(signal);
    reload.follow("https://app.test/reload", { link: LINK, installation: CANVAS }, CURRENT, signal);
    await simulation.wait(simulation.clock.sleep(1));
    const atOnce = navigation.loads.length;
    const isOffered = reload.releases().length > 0;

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
    const reload = new Reload({ ...browser, network, locks: { ...browser.locks, query } });
    reload.follow(
        "https://app.test/reload",
        { link: LINK, installation: CANVAS },
        CURRENT,
        stopping.signal,
    );
    await simulation.wait(simulation.clock.sleep(1));

    expect({
        isStopped: stopping.signal.aborted,
        loads: browser.navigation.loads,
        isOffered: reload.releases().length > 0,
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
    const reload = new Reload({ ...browser, network });
    const closing = new AbortController();
    reload.follow(
        "https://app.test/reload",
        { link: LINK, installation: CANVAS },
        CURRENT,
        closing.signal,
    );
    await simulation.wait(simulation.clock.sleep(1));
    closing.abort();
    const isOfferedClosed = reload.releases().length > 0;

    // open the same build again, which the origin replaced since
    const { signal } = new AbortController();
    reload.follow("https://app.test/reload", { link: LINK, installation: CANVAS }, CURRENT, signal);
    await simulation.wait(simulation.clock.sleep(1));

    expect({ isOfferedClosed, isOffered: reload.releases().length > 0 }).toEqual({
        isOfferedClosed: false,
        isOffered: true,
    });
});

test("read which release replaced a page's", async () => {
    // follow a page's build at an origin that sends an event, to its first release
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("page");
    const replace = async (name: string, data: string) => {
        const text = `event: change\ndata: ${data}\n\n`;
        const network = { ...browser.network, fetch: async () => new Response(text) };
        const reload = new Reload({ ...browser, network });
        const view = { link: LINK, installation: { ...CANVAS, name } };
        reload.follow("https://app.test/reload", view, CURRENT, new AbortController().signal);
        await simulation.wait(simulation.clock.sleep(1));

        return reload.releases();
    };
    const later = '{"version":"2026.12.2","destack":"2026.12.3"}';
    const same = '{"version":"2026.12.1","destack":"2026.12.3"}';

    // read an app's release, Destack's for Home or the same app, and one without versions
    expect([
        await replace("canvas", later),
        await replace("canvas", same),
        await replace("home", later),
        await replace("home", same),
        await replace("canvas", ""),
    ]).toEqual([
        [{ package: CURRENT.package, version: "2026.12.2" }],
        [{ package: null, version: "2026.12.3" }],
        [{ package: null, version: "2026.12.2" }],
        [{ package: null, version: "2026.12.3" }],
        [{ package: CURRENT.package, version: null }],
    ]);
});
