import { expect, onTestFinished, test, vi } from "@destack/test";
import { BrowserEnvironment } from "./environment.ts";
import { BrowserSimulation } from "./simulation.ts";
import { testSimulation } from "@destack/test/world";

/** The simulations' start: 2026-10-24 at midnight UTC. */
const START = Date.UTC(2026, 9, 24);

test("read the link at each read", () => {
    // take the link of a page down after the environment's first read
    vi.stubGlobal("location", { origin: "http://localhost" });
    onTestFinished(() => void vi.unstubAllGlobals());
    let isOnline = true;
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => isOnline });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "onLine"));
    const { network } = BrowserEnvironment.system;
    const before = network.isOnline;
    isOnline = false;

    expect([before, network.isOnline]).toEqual([true, false]);
});

test("move through session history", async () => {
    // store a value in each area, remove one, and navigate, replace and traverse while listening
    const simulation = testSimulation({ seed: 1, start: START });
    const browsers = new BrowserSimulation(simulation, { url: "https://notes.test/" });
    const { storage, navigation } = browsers.environment("tab");
    storage.local.setItem("theme", "dark");
    storage.session.setItem("draft", "words");
    storage.session.setItem("scroll", "120");
    storage.session.removeItem("draft");
    const moves: string[] = [];
    using _subscription = navigation.on(({ entry }) => moves.push(entry.url));
    navigation.navigate("/inbox");
    navigation.navigate("/inbox?page=2", { history: "replace" });
    navigation.navigate("https://notes.test/settings", { state: { tab: "privacy" } });
    navigation.go(-1);
    navigation.go(-1);
    navigation.go(-1);
    navigation.go(5);
    navigation.assign("/blog/");

    expect({
        local: [storage.local.getItem("theme"), storage.local.getItem("scroll")],
        session: [storage.session.getItem("scroll"), storage.session.getItem("draft")],
        current: navigation.currentEntry,
        moves,
        loads: navigation.loads,
    }).toEqual({
        local: ["dark", null],
        session: ["120", null],
        current: {
            url: "https://notes.test/blog/",
            key: "4",
            index: 3,
            state: undefined,
            previous: { url: "https://notes.test/settings", state: { tab: "privacy" } },
        },
        moves: [
            "https://notes.test/inbox",
            "https://notes.test/inbox?page=2",
            "https://notes.test/settings",
            "https://notes.test/inbox?page=2",
            "https://notes.test/",
            "https://notes.test/settings",
            "https://notes.test/blog/",
        ],
        loads: ["https://notes.test/blog/"],
    });
});

test("show frames and idle periods", async () => {
    // wait for three frames and an idle period from a moment between frames
    const simulation = testSimulation({ seed: 1, start: START + 5 });
    const browsers = new BrowserSimulation(simulation, {
        media: { "(prefers-color-scheme: dark)": true },
    });
    const { display } = browsers.environment("tab");
    const frames: number[] = [];
    const shown = (async () => {
        for (let count = 0; count < 3; count += 1) {
            frames.push(await display.frame());
        }
        await display.idle(50);
    })();
    await simulation.wait(shown);

    expect({
        frames: frames.map((time) => time - START),
        after: simulation.clock.now() - START,
        media: [
            display.media("(prefers-color-scheme: dark)").matches,
            display.media("(max-width: 640px)").matches,
        ],
    }).toEqual({
        frames: [17, 34, 50],
        after: 50,
        media: [true, false],
    });
});

test("emulate media queries", async () => {
    // follow one query with two listeners
    const simulation = testSimulation({ seed: 1, start: START });
    const { display } = new BrowserSimulation(simulation).environment("tab");
    const received: string[] = [];
    for (const name of ["first", "second"]) {
        const list = display.media("(prefers-color-scheme: dark)");
        list.addEventListener("change", () => received.push(`${name} ${list.matches}`));
    }

    // turn dark on twice, then off, and leave another query alone
    display.emulate({ "(prefers-color-scheme: dark)": true });
    display.emulate({ "(prefers-color-scheme: dark)": true, "(max-width: 640px)": false });
    display.emulate({ "(prefers-color-scheme: dark)": false });

    expect([received, display.media("(prefers-color-scheme: dark)").matches]).toEqual([
        ["first true", "second true", "first false", "second false"],
        false,
    ]);
});

test("wait until a page is hidden or visible", async () => {
    // follow a visible page
    const { display } = new BrowserSimulation(testSimulation()).environment("tab");
    const seen: string[] = [display.visibility()];
    await display.until("visible");
    const hidden = display.until("hidden").then(() => seen.push(display.visibility()));

    // hide it, and give up waiting for it to be visible again
    display.turn("hidden");
    await hidden;
    const leaving = new AbortController();
    const shown = display.until("visible", leaving.signal);
    leaving.abort(new Error("left"));

    await expect(shown).rejects.toThrow("left");
    expect(seen).toEqual(["visible", "hidden"]);
});

test("follow a page leaving and returning", () => {
    // follow a page twice, then leave and return with one listener of each disposed
    const { display } = new BrowserSimulation(testSimulation()).environment("tab");
    const told: string[] = [];
    const first = [
        display.onLeave(() => told.push("first leaves")),
        display.onReturn(() => told.push("first returns")),
    ];
    display.onLeave(() => told.push("second leaves"));
    display.onReturn(() => told.push("second returns"));
    display.leave();
    display.return();
    first.forEach((each) => each[Symbol.dispose]());
    display.leave();
    display.return();

    expect(told).toEqual([
        "first leaves",
        "second leaves",
        "first returns",
        "second returns",
        "second leaves",
        "second returns",
    ]);
});

test("grant locks across tabs", async () => {
    // hold an exclusive lock on one tab while the others ask for it
    const simulation = testSimulation({ seed: 1, start: START });
    const browsers = new BrowserSimulation(simulation);
    const first = browsers.environment("first").locks;
    const second = browsers.environment("second").locks;
    const third = browsers.environment("third").locks;
    const order: string[] = [];
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const lifetime = new AbortController();
    const holding = first.request("leader", { signal: lifetime.signal }, async (lock) => {
        order.push(`first ${lock?.mode}`);
        await released;
    });
    const waiting = [
        second.request("leader", { mode: "shared" }, async () => void order.push("second shared")),
        third.request("leader", { mode: "shared" }, async () => void order.push("third shared")),
    ];
    const skipped = await second.request("leader", { ifAvailable: true }, async (lock) => lock);
    const { held } = await second.query();

    // give up one waiting request, abort the holder's lifetime after its grant, then release
    const controller = new AbortController();
    const aborted = third.request("leader", { signal: controller.signal }, async () => "taken");
    controller.abort(new Error("gave up"));
    lifetime.abort(new Error("tab closed"));
    release();
    await Promise.all([holding, ...waiting]);

    expect({
        order,
        skipped,
        held,
        aborted: await aborted.catch((error: Error) => error.message),
    }).toEqual({
        order: ["first exclusive", "second shared", "third shared"],
        skipped: null,
        held: [{ name: "leader", mode: "exclusive" }],
        aborted: "gave up",
    });
});

test("release a crashed tab's locks", async () => {
    // hold one lock on the crashing tab, and wait there for a lock the other tab holds
    const simulation = testSimulation({ seed: 1, start: START });
    const browsers = new BrowserSimulation(simulation);
    const crashing = simulation.node("crashing");
    await crashing.start(async () => undefined);
    const crashed = browsers.environment("crashing");
    const other = browsers.environment("other");
    const order: string[] = [];
    const { promise: gateOpen, resolve: openGate } = Promise.withResolvers<void>();
    const gate = other.locks.request("gate", {}, async () => await gateOpen);
    void crashed.locks.request("leader", {}, async () => {
        order.push("crashing");
        await Promise.withResolvers<void>().promise;
    });
    const waiting = crashed.locks.request("gate", {}, async () => "granted");
    const blocked = other.locks.request("leader", {}, async () => void order.push("other"));
    const port = crashed.broadcast.open("destack:space");

    // crash the tab, take the lock it held, and send from its closed port
    crashing.crash();
    await blocked;
    openGate();
    await gate;
    const send = (() => {
        try {
            port.send("late");

            return "sent";
        } catch (error) {
            return error instanceof DOMException ? error.name : "other";
        }
    })();

    expect({
        order,
        waiting: await waiting.catch((error: Error) => error.message),
        send,
    }).toEqual({
        order: ["crashing", "other"],
        waiting: "node 'crashing' crashed",
        send: "InvalidStateError",
    });
});

test("broadcast and persist storage", async () => {
    // open two tabs' ports of one channel and one of another
    const simulation = testSimulation({ seed: 1, start: START });
    const browsers = new BrowserSimulation(simulation);
    const sender = browsers.environment("sender");
    const receiver = browsers.environment("receiver");
    const received: unknown[] = [];
    const sending = sender.broadcast.open("destack:space");
    const receiving = receiver.broadcast.open("destack:space");
    const other = receiver.broadcast.open("destack:other");
    using _sent = sending.on((message) => received.push(["sender", message]));
    using _received = receiving.on((message) => received.push(["receiver", message]));
    using _other = other.on((message) => received.push(["other", message]));

    // send a message and change it after sending, then close the receiver before a delivery
    const message = { commit: 1 };
    sending.send(message);
    message.commit = 2;
    await Promise.resolve();
    sending.send({ commit: 3 });
    receiving.close();
    await Promise.resolve();

    expect({
        received,
        persisted: await sender.storage.persist(),
        isPersisted: sender.storage.isPersisted,
    }).toEqual({ received: [["receiver", { commit: 1 }]], persisted: true, isPersisted: true });
});

test("deliver past a throwing listener and fail the world", async () => {
    // listen on two ports, the first listener throwing
    const simulation = testSimulation({ seed: 1, start: START });
    const browsers = new BrowserSimulation(simulation);
    const sending = browsers.environment("sender").broadcast.open("destack:space");
    const failing = browsers.environment("failing").broadcast.open("destack:space");
    const listening = browsers.environment("listening").broadcast.open("destack:space");
    const received: unknown[] = [];
    using _failing = failing.on(() => {
        throw new Error("listener broke");
    });
    using _listening = listening.on((message) => received.push(message));

    // send once, then let the world run the delivery
    sending.send("commit");
    const failed = await simulation.until(() => false).catch((error: unknown) => error);

    // deliver to the other listener, and fail the world with its error
    expect({ received, failed }).toEqual({
        received: ["commit"],
        failed: new Error("listener broke"),
    });
});
