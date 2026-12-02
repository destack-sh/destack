import { join } from "node:path";
import { expect, test } from "@destack/test";
import type { FileEvent } from "./file.ts";
import { Simulation } from "../simulation/index.ts";
import { BunFileSystem } from "./bun.ts";
import { testSimulationOptions } from "@destack/test/world";

/** How often the host watch test writes its warm-up file until the watcher reports it. */
const WARM_MILLISECONDS = 250;

/** The simulations' start: 2026-10-24 at midnight UTC. */
const START = Date.UTC(2026, 9, 24);

test("watch a host directory", async () => {
    // watch a temporary directory of the host's files
    const files = new BunFileSystem();
    const directory = await files.makeTemporaryDirectory("watch-");
    const stopping = new AbortController();
    const events = (await files.watch(directory, { signal: stopping.signal }))[
        Symbol.asyncIterator
    ]();
    const next = async (): Promise<FileEvent | undefined> => {
        // read the note's next event, past any late one of the warm-up file
        for (let read = await events.next(); read.done !== true; read = await events.next()) {
            if (read.value.path === "note.txt") {
                return read.value;
            }
        }

        return undefined;
    };

    // write a warm-up file until the watcher reports it, as a host's watcher may miss writes just after it starts
    const warm = join(directory, "warm.txt");
    const first = events.next();
    for (let isReported = false; !isReported;) {
        await files.writeTextFile(warm, "warm");
        isReported = await Promise.race([
            first.then(() => true),
            Bun.sleep(WARM_MILLISECONDS).then(() => false),
        ]);
    }

    // create, write and remove one file, reading each event as it arrives
    const path = join(directory, "note.txt");
    await files.writeTextFile(path, "draft");
    const created = await next();
    await files.writeTextFile(path, "final", { append: true });
    const modified = await next();
    await files.remove(path);
    const removed = await next();

    // end the watch once aborted
    stopping.abort();
    const ended = await next();
    await files.remove(directory, { recursive: true });

    expect([created, modified, removed, ended]).toEqual([
        { kind: "create", path: "note.txt" },
        { kind: "modify", path: "note.txt" },
        { kind: "remove", path: "note.txt" },
        undefined,
    ]);
});

test("watch a world directory", async () => {
    // watch a temporary directory of the world's host files
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("watch-");
    const stopping = new AbortController();
    const events = (await files.watch(directory, { signal: stopping.signal }))[
        Symbol.asyncIterator
    ]();
    const next = async (): Promise<FileEvent | undefined> => {
        const read = await simulation.wait(events.next());

        return read.done === true ? undefined : read.value;
    };

    // create, write and remove one file through the world, the first before any read
    const path = join(directory, "note.txt");
    await files.writeTextFile(path, "draft");
    const created = await next();
    await files.writeTextFile(path, "final", { append: true });
    const modified = await next();
    await files.remove(path);
    const removed = await next();

    // end the watch once aborted
    stopping.abort();
    const ended = await next();

    expect([created, modified, removed, ended]).toEqual([
        { kind: "create", path: "note.txt" },
        { kind: "modify", path: "note.txt" },
        { kind: "remove", path: "note.txt" },
        undefined,
    ]);
});

test("prune a dead owner's directories from several processes at once", async () => {
    // take the pid of a process that ended
    const ended = Bun.spawn(["true"]);
    await ended.exited;
    const files = new BunFileSystem();
    const directory = await files.makeTemporaryDirectory("prune-");
    const prefix = "pruned-";

    // fill a dead owner's directories with nested files, beside a live owner's
    for (const index of [0, 1, 2, 3]) {
        for (const branch of [0, 1, 2, 3, 4, 5, 6, 7]) {
            const nested = join(directory, `${prefix}${ended.pid}-${index}`, `${branch}`, "b");
            await files.mkdir(nested, { recursive: true });
            await Promise.all(
                Array.from({ length: 32 }, (_, file) =>
                    files.writeTextFile(join(nested, `${file}.txt`), "x"),
                ),
            );
        }
    }
    await files.mkdir(join(directory, `${prefix}${process.pid}-live`));

    // start eight pruners together once each reported ready, each exiting cleanly
    const module = join(import.meta.dirname, "bun.ts");
    const control = await files.makeTemporaryDirectory("prune-control-");
    const start = join(control, "start");
    const script = `
        const { BunFileSystem } = await import(${JSON.stringify(module)});
        await Bun.write(${JSON.stringify(control)} + "/ready-" + process.pid, "");
        while (!(await Bun.file(${JSON.stringify(start)}).exists())) await Bun.sleep(1);
        BunFileSystem.prune(${JSON.stringify(prefix)}, ${JSON.stringify(directory)});
    `;
    const pruners = Array.from({ length: 8 }, () =>
        Bun.spawn(["bun", "-e", script], { stdout: "ignore", stderr: "pipe" }),
    );
    while ((await files.readDirectory(control)).length < pruners.length) {
        await Bun.sleep(1);
    }
    await files.writeTextFile(start, "");
    const exits = await Promise.all(pruners.map((pruner) => pruner.exited));

    // keep only the live owner's directory
    const left = (await files.readDirectory(directory)).map((entry) => entry.name);
    expect({ exits, left }).toEqual({
        exits: [0, 0, 0, 0, 0, 0, 0, 0],
        left: [`${prefix}${process.pid}-live`],
    });
    await files.remove(control, { recursive: true });
    await files.remove(directory, { recursive: true });
});
