import { expect, test } from "@destack/test";
import { BrowserSimulation } from "./simulation.ts";
import { testSimulation } from "@destack/test/world";

/** The simulations' start: 2026-10-24 at midnight UTC. */
const START = Date.UTC(2026, 9, 24);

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
