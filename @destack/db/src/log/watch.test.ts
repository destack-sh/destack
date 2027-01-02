import { expect, onTestFinished, test, vi } from "@destack/test";
import {
    type Channel,
    type ChannelListener,
    Commit,
    DELIVERED,
    typedChannel,
} from "../channel/channel.ts";
import { present } from "@destack/schema";
import { CommitWatch } from "./watch.ts";
import { TelemetryScope } from "@destack/telemetry";
import { Telemetry } from "@destack/environment";
import { testHost } from "@destack/test/host";

test("announce unannounced tables", () => {
    // watch commits on a channel recording what the connection announces
    const announced: Commit[] = [];
    const channel: Channel<Commit> = {
        notify: (message) => announced.push(message),
        listen: () => () => undefined,
        delivery: () => DELIVERED,
        close: async () => {},
    };
    const scope = TelemetryScope.of(import.meta.destack.package, Telemetry.none(testHost().clock));
    const watch = new CommitWatch(channel, new Set(["cache_note"]), "writer", scope, "test");
    watch.declare(["log_note", "cache_note"], ["log_note"]);

    // commit a logged table with an unlogged one, then only the logged one, then both by a script
    watch.notify(new Set(["log_note", "cache_note"]), new Set());
    watch.notify(new Set(["log_note"]), new Set());
    watch.notify(new Set(["log_note", "cache_note"]), new Set(["log_note", "cache_note"]));
    expect(announced).toEqual([
        { kind: "commit", tables: ["cache_note"] },
        { kind: "commit", tables: ["log_note", "cache_note"] },
    ]);
});

test("drop own commit echoes", async () => {
    // watch commits on a channel whose delivery the test drives
    let listening: ChannelListener<Commit> | undefined;
    const channel: Channel<Commit> = {
        notify: () => undefined,
        listen: (given) => {
            listening = given;

            return () => undefined;
        },
        delivery: () => DELIVERED,
        close: async () => {},
    };
    const scope = TelemetryScope.of(import.meta.destack.package, Telemetry.none(testHost().clock));
    const watch = new CommitWatch(channel, new Set(), "writer", scope, "test");
    watch.declare(["log_note"], ["log_note"]);

    // commit before delivery resumes, then receive its echo and another writer's commit
    watch.listen();
    void watch.expect("own");
    const listener = present(listening, "the watch's listener");
    listener.resume?.();
    const resumed = watch.generation;
    listener.receive({ kind: "commit", tables: ["log_note"], token: "own" });
    const echoed = watch.generation;
    listener.receive({ kind: "commit", tables: ["log_note"] });

    // expect the echo to wake nobody, and the other writer's commit to wake once
    expect([echoed - resumed, watch.generation - echoed]).toEqual([0, 1]);
});

test("take an own commit's sequence once it follows every commit seen", () => {
    // watch commits on a channel whose delivery the test drives, from a head at sequence 4
    let listening: ChannelListener<Commit> | undefined;
    const channel: Channel<Commit> = {
        notify: () => undefined,
        listen: (given) => {
            listening = given;

            return () => undefined;
        },
        delivery: () => DELIVERED,
        close: async () => {},
    };
    const scope = TelemetryScope.of(import.meta.destack.package, Telemetry.none(testHost().clock));
    const watch = new CommitWatch(channel, new Set(), "writer", scope, "test");
    watch.declare(["log_note"], ["log_note"]);
    watch.listen();
    const listener = present(listening, "the watch's listener");
    listener.resume?.();
    watch.observe({ log: "log", epoch: "epoch", sequence: 4 }, undefined);
    const tables = new Set(["log_note"]);

    // commit 5 to 6 right after the head, then receive its echo
    void watch.expect("following");
    watch.notify(tables, new Set(), watch.follow(5, 6, "following"));
    const followed = watch.position;
    const generation = watch.generation;
    listener.receive({ kind: "commit", tables: ["log_note"], sequence: 6, token: "following" });
    const echoed = watch.generation - generation;

    // commit 8 while another writer's 7 is still undelivered, then receive both in commit order
    void watch.expect("gapped");
    watch.notify(tables, new Set(), watch.follow(8, 8, "gapped"));
    const gapped = watch.position;
    listener.receive({ kind: "commit", tables: ["log_note"], sequence: 7 });
    listener.receive({ kind: "commit", tables: ["log_note"], sequence: 8, token: "gapped" });

    // know 6 without the echo, which wakes nobody, and leave 8 to the head read after the gap
    expect({ followed, echoed, gapped, after: watch.position, sequence: watch.sequence }).toEqual({
        followed: { log: "log", epoch: "epoch", sequence: 6 },
        echoed: 0,
        gapped: undefined,
        after: undefined,
        sequence: 8,
    });
});

test("drop a stale head read after a commit", () => {
    // watch commits on a channel whose head was cleared by resume
    let listening: ChannelListener<Commit> | undefined;
    const channel: Channel<Commit> = {
        notify: () => undefined,
        listen: (given) => {
            listening = given;

            return () => undefined;
        },
        delivery: () => DELIVERED,
        close: async () => {},
    };
    const scope = TelemetryScope.of(import.meta.destack.package, Telemetry.none(testHost().clock));
    const watch = new CommitWatch(channel, new Set(), "writer", scope, "test");
    watch.declare(["log_note"], ["log_note"]);
    watch.listen();
    present(listening, "the watch's listener").resume?.();

    // start a head read at 3, commit 6 while it is in flight, then finish observing 3
    const tables = new Set(["log_note"]);
    watch.notify(tables, new Set(), 3);
    const revision = watch.revision;
    watch.notify(tables, new Set(), 6);
    watch.observe({ log: "log", epoch: "epoch", sequence: 3 }, undefined, revision);

    // keep 6 and leave the head unset instead of rewinding to 3
    expect({ sequence: watch.sequence, position: watch.position }).toEqual({
        sequence: 6,
        position: undefined,
    });
});

test("trim cached tail entries past the byte bound", () => {
    // watch commits without a channel and record 20 large 40 KiB entries (800 KiB > 512 KiB bound)
    const scope = TelemetryScope.of(import.meta.destack.package, Telemetry.none(testHost().clock));
    const watch = new CommitWatch(undefined, new Set(), "writer", scope, "test");
    const payload = "x".repeat(20_000);
    for (let sequence = 1; sequence <= 20; sequence += 1) {
        watch.recordTail("epoch", sequence - 1, sequence, [
            {
                kind: "change",
                sequence,
                transaction: null,
                table: "replica_subscription",
                scope: "space-1",
                key: ["durable"],
                operation: "update",
                row: { subscription: payload },
                previous: null,
                changedAt: sequence,
            },
        ]);
    }

    // drop the oldest entries past 512 KiB while keeping the newest entries readable
    expect({
        fromStart: watch.tail("epoch", 0, 20),
        newest: watch.tail("epoch", 15, 20)?.map((entry) => entry.sequence),
    }).toEqual({
        fromStart: undefined,
        newest: [16, 17, 18, 19, 20],
    });
});

test("wake every reader after an unreadable message", async () => {
    // wait for a commit on a channel whose delivery the test drives
    const report = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
    onTestFinished(() => report.mockRestore());
    let listening: ChannelListener<unknown> | undefined;
    const channel: Channel<unknown> = {
        notify: () => undefined,
        listen: (given) => {
            listening = given;

            return () => undefined;
        },
        delivery: () => DELIVERED,
        close: async () => {},
    };
    const scope = TelemetryScope.of(import.meta.destack.package, Telemetry.none(testHost().clock));
    const watch = new CommitWatch(
        typedChannel(channel, Commit),
        new Set(),
        "writer",
        scope,
        "test",
    );
    watch.declare(["log_note"], ["log_note"]);
    const checked: string[][] = [];
    const waiting = watch.waitUntil(async (tables) => {
        checked.push([...tables]);

        return checked.length === 2;
    }, new AbortController().signal);
    const listener = present(listening, "the watch's listener");
    listener.resume?.();
    await expect.poll(() => checked.length).toBe(1);

    // check every table again, and trust delivery from there
    listener.receive({ kind: "unknown" });
    await waiting;
    expect({ woken: checked[1], isComplete: watch.isComplete }).toEqual({
        woken: ["log_note"],
        isComplete: true,
    });
    expect(report).toHaveBeenCalledTimes(1);
});
