import { expect, test } from "@destack/test";
import { type Channel, type ChannelListener, type Commit, DELIVERED } from "../channel/channel.ts";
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
