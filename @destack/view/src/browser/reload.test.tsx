import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import { Digest, nth, schema } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BUILD_PARAMETER } from "../declare/context.ts";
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

/** The event that ends a stream, as the origin sends it. */
const ENDED = "event: change\ndata: \n\n";

/** The address a page follows its build at. */
const RELOAD_URL = "https://app.test/.destack/reload";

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

/** An origin that serves one build, and streams to its open pages until it serves another. */
class TestOrigin {
    /** The build the origin serves. */
    #served: string = LINK;
    /** The open streams, each with how to end it. */
    readonly #streams = new Map<string, () => void>();
    /** The pages whose stream opened, in order. */
    readonly opened: string[] = [];

    /** The pages with an open stream. */
    get streaming(): string[] {
        return [...this.#streams.keys()];
    }

    /** Serve another build, ending each stream with a change. */
    serve(link: string): void {
        this.#served = link;
        for (const end of this.#streams.values()) {
            end();
        }
    }

    /** Answer a page's request: a comparison with a build, or a stream without one. */
    fetch(page: string, request: Request): Response {
        // compare the page's build
        const link = new URL(request.url).searchParams.get(BUILD_PARAMETER);
        if (link !== null) {
            return link === this.#served
                ? new Response(null, { status: 204 })
                : new Response(CHANGE);
        }

        // stream until the next change, or until the page leaves
        this.opened.push(page);
        const body = new ReadableStream<Uint8Array>({
            start: (controller) => {
                this.#streams.set(page, () => {
                    this.#streams.delete(page);
                    controller.enqueue(new TextEncoder().encode(ENDED));
                    controller.close();
                });
                request.signal.addEventListener("abort", () => {
                    if (this.#streams.delete(page)) {
                        controller.error(request.signal.reason);
                    }
                });
            },
        });

        return new Response(body);
    }
}

test("compare again while the origin is unavailable", async () => {
    // lose the origin, then find it unavailable, then find another build
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("page");
    const answers = [
        () => Promise.reject(new TypeError("fetch failed")),
        () => Promise.resolve(new Response(null, { status: 503 })),
        () => Promise.resolve(new Response(CHANGE)),
    ];
    const compared: string[] = [];
    const network = {
        ...browser.network,
        fetch: async (request: Request) => {
            // leave the stream open
            if (!request.url.includes("?")) {
                return new Response(new ReadableStream());
            }
            compared.push(request.url);

            return await nth(answers, compared.length - 1)();
        },
    };

    // follow the build of a page
    const stream = new ReloadStream(RELOAD_URL, LINK, { ...browser, network });
    const start = simulation.clock.now();
    const end = await simulation.wait(stream.follow(new AbortController().signal));
    const waited = simulation.clock.now() - start;

    // expect three comparisons 3 s apart and no reload
    const url = `${RELOAD_URL}?${BUILD_PARAMETER}=${LINK}`;
    expect({ compared, waited, end, loads: browser.navigation.loads }).toEqual({
        compared: [url, url, url],
        waited: 6_000,
        end: CHANGED,
        loads: [],
    });
});

test("read one stream among an origin's pages", async () => {
    // follow three builds of two apps in five tabs, as their paths and builds differ
    await using simulation = testSimulation();
    const browsers = new BrowserSimulation(simulation);
    const origin = new TestOrigin();
    const pass = async () => await simulation.wait(simulation.clock.sleep(1));
    const follow = (tab: string, link: string, path: string, signal: AbortSignal) => {
        const browser = browsers.environment(tab);
        const fetch = async (request: Request) => origin.fetch(tab, request);
        const environment = { ...browser, network: { ...browser.network, fetch } };

        return new ReloadStream(`https://app.test${path}`, link, environment).follow(signal);
    };
    const closing = new AbortController();
    const open = new AbortController();
    const stale = follow("stale", "0".repeat(64), "/.destack/reload", open.signal);
    const home = follow("home", LINK, "/.destack/reload", closing.signal);
    const tasks = follow("tasks", LINK, "/tasks/.destack/reload", open.signal);
    const canvas = follow("canvas", LINK, "/canvas/.destack/reload", open.signal);
    const waiting = new AbortController();
    const mail = follow("mail", LINK, "/mail/.destack/reload", waiting.signal);
    await pass();

    // announce the change to a tab on an older build at once, and leave one stream among the others
    expect(await simulation.wait(stale)).toEqual(CHANGED);
    expect(origin.streaming).toEqual(["home"]);

    // stop a tab that waits, then close the one that reads, which hands the stream on
    waiting.abort();
    expect(await simulation.wait(mail)).toEqual({ kind: "stop" });
    closing.abort();
    expect(await simulation.wait(home)).toEqual({ kind: "stop" });
    await pass();
    expect(origin.streaming).toEqual(["tasks"]);

    // announce another build to every open tab over the one stream
    origin.serve("2".repeat(64));
    expect(await simulation.wait(Promise.all([tasks, canvas]))).toEqual([CHANGED, CHANGED]);
    await pass();
    expect({ streaming: origin.streaming, opened: origin.opened }).toEqual({
        streaming: [],
        opened: ["stale", "home", "tasks", "tasks"],
    });
});

test("keep the stream after another app's change", async () => {
    // change an installation the page does not show
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("page");
    const origin = new TestOrigin();
    const fetch = async (request: Request) => origin.fetch("page", request);
    const stopping = new AbortController();
    const environment = { ...browser, network: { ...browser.network, fetch } };
    const following = new ReloadStream(RELOAD_URL, LINK, environment).follow(stopping.signal);
    await simulation.wait(simulation.clock.sleep(1));
    origin.serve(LINK);
    await simulation.wait(simulation.clock.sleep(1));
    const { opened, streaming } = origin;

    // expect another stream at once, and no end
    stopping.abort();
    expect({ opened, streaming, end: await simulation.wait(following) }).toEqual({
        opened: ["page", "page"],
        streaming: ["page"],
        end: { kind: "stop" },
    });
});

test("compare while the stream is refused", async () => {
    // refuse the stream, and serve another build than the page's
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation).environment("page");
    const reported = vi.spyOn(globalThis, "reportError").mockReturnValue(undefined);
    onTestFinished(() => reported.mockRestore());
    const fetch = async (request: Request) => {
        // answer the comparison after the refusal
        if (!request.url.includes("?")) {
            return new Response(null, { status: 403 });
        }
        await simulation.clock.sleep(1000);

        return new Response(CHANGE);
    };
    const environment = { ...browser, network: { ...browser.network, fetch } };
    const following = new ReloadStream(RELOAD_URL, LINK, environment).follow(
        new AbortController().signal,
    );

    // expect the change, and the refusal reported once
    const end = await simulation.wait(following);
    const reasons = reported.mock.calls.map(([error]) => Failure.of(error).message);
    expect({ end, reasons }).toEqual({
        end: CHANGED,
        reasons: ["reload stream is invalid: its origin returned '403'"],
    });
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
    const origin = new TestOrigin();
    const network = {
        ...browser.network,
        fetch: async (request: Request) => origin.fetch("page", request),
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
    origin.serve("2".repeat(64));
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
