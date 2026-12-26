import { join } from "node:path";
import { present } from "@destack/schema";
import { expect, refusal, test, vi } from "@destack/test";
import { testHost } from "@destack/test/host";
import machinePackage from "../../package.ts";
import { TestComputer } from "../test/computer.ts";
import { LOCK_FILE } from "./endpoint.ts";
import { MachineProcess, START_LOCK_FILE } from "./process.ts";

/** A machine program that publishes its endpoint and stays up. */
const READY = join(import.meta.dirname, "test/ready.ts");

/** A machine program that takes longer to serve than its first caller waits. */
const SLOW = join(import.meta.dirname, "test/slow.ts");

/** A machine program that exits before it serves. */
const EXIT = join(import.meta.dirname, "test/exit.ts");

/** How long a test machine may take to start, in milliseconds. */
const START_MILLISECONDS = 5000;

/** How often to look whether a machine migrates, in milliseconds. */
const POLL_MILLISECONDS = 20;

/** How long the stopping machine holds its lock, in milliseconds. */
const STOPPING_MILLISECONDS = 1000;

test("start on the ready socket", async () => {
    // start a machine that publishes its endpoint, and one that exits at once
    const environment = testHost();
    const { files, process } = environment;
    const started = await files.makeTemporaryDirectory("process-");
    const exited = await files.makeTemporaryDirectory("process-");
    const machine = new MachineProcess(started, environment);
    const signal = environment.clock.timeout(START_MILLISECONDS);
    await machine.start(signal, READY, process.executable, false);
    const refused = await refusal(
        new MachineProcess(exited, environment).start(signal, EXIT, process.executable, false),
    );

    // ask the started machine's readiness: down with its reason, then ready
    const deadline = environment.clock.now();
    const readiness = [
        await machine.loopback.probe(deadline),
        await machine.loopback.probe(deadline),
    ];

    // leave no ready socket behind, and report the exit with the machine's log
    expect({
        readiness,
        sockets: [
            await files.exists(join(started, "ready.sock")),
            await files.exists(join(exited, "ready.sock")),
        ],
        refused,
    }).toEqual({
        readiness: [
            { status: "down", reason: "space space-1 failed" },
            { status: "up", reason: "ok" },
        ],
        sockets: [false, false],
        refused: [
            "INTERNAL_SERVER_ERROR",
            "START_BROKEN",
            `machine exited while starting: its log '${join(exited, "machine.log")}' ends with ''`,
        ],
    });

    await files.remove(started, { recursive: true });
    await files.remove(exited, { recursive: true });
});

test("replace in a home made at start", async () => {
    // start a machine in a home that does not exist yet
    const environment = testHost();
    const { clock, files, process } = environment;
    const temporary = await files.makeTemporaryDirectory("process-");
    const directory = join(temporary, "home");
    const machine = new MachineProcess(directory, environment);
    let child: ReturnType<typeof process.spawn> | undefined;
    await machine.replace(clock.timeout(START_MILLISECONDS), undefined, async () => {
        child = process.spawn([process.executable, "run", READY], {
            isDetached: true,
            stdin: "ignore",
            variables: { DESTACK_DIRECTORY: directory },
        });

        return undefined;
    });

    // expect the machine to serve from the made home
    expect(await machine.loopback.probe(clock.now())).toEqual({
        status: "down",
        reason: "space space-1 failed",
    });

    child?.kill();
    await files.remove(temporary, { recursive: true });
});

test("join a machine that starts longer than its caller waits", async () => {
    // read the record of a machine of this version
    const opened = await TestComputer.open();
    const scope = opened.device.id;
    const [row] = await opened.connect(machinePackage).computer.findMany({ scope });
    const { version } = import.meta.destack.package;
    const record = { ...present(row, "the computer"), version };

    // start a slow machine, and stop waiting for it once it migrates
    const environment = testHost();
    const { clock, files, process } = environment;
    const directory = await files.makeTemporaryDirectory("process-");
    const machine = new MachineProcess(directory, environment);
    vi.spyOn(machine.loopback, "computer").mockImplementation(async () => {
        // answer as the fixture serves
        await machine.loopback.read();

        return record;
    });
    const start = (signal: AbortSignal) => machine.start(signal, SLOW, process.executable, false);
    const waiting = new AbortController();
    const refused = refusal(start(waiting.signal));
    const starts = join(directory, "started");
    while (!(await files.exists(starts))) {
        await clock.sleep(POLL_MILLISECONDS);
    }
    waiting.abort();
    const first = await refused;

    // start again, and read which processes started
    await start(clock.timeout(START_MILLISECONDS));
    const started = await files.readTextFile(starts);
    const { status } = await machine.loopback.probe(clock.now());

    // expect the second start to join the process of the first
    const dialog =
        environment.host.os === "darwin" ? ", or macOS asks for access to its keychain" : "";
    expect({ first, starts: started.trimEnd().split("\n").length, status }).toEqual({
        first: [
            "INTERNAL_SERVER_ERROR",
            "START_BROKEN",
            `machine is still starting${dialog}: its log '${machine.log}' ends with 'migrating'`,
        ],
        starts: 1,
        status: "up",
    });

    await files.remove(directory, { recursive: true });
});

test("start once a stopping machine lets its lock go", async () => {
    // hold the lock as a machine that left its endpoint and still stops
    const environment = testHost();
    const { clock, files, process } = environment;
    const directory = await files.makeTemporaryDirectory("process-");
    const stopping = await files.lock(join(directory, LOCK_FILE), "exclusive");

    // start a machine, then let the stopping one go
    const starting = refusal(
        new MachineProcess(directory, environment).start(
            clock.timeout(START_MILLISECONDS),
            READY,
            process.executable,
            false,
        ),
    );
    await clock.sleep(STOPPING_MILLISECONDS);
    await stopping.close();

    // expect the start to wait for the lock, so the machine takes it
    expect(await starting).toEqual("done");

    await files.remove(directory, { recursive: true });
});

test("replace once a launching client lets the startup lock go", async () => {
    // hold the startup lock as a client that launches a machine
    const environment = testHost();
    const { clock, files, process } = environment;
    const directory = await files.makeTemporaryDirectory("process-");
    const launching = await files.lock(join(directory, START_LOCK_FILE), "exclusive");

    // replace the machine with a spawned one, then let the client go
    const events: string[] = [];
    let child: ReturnType<typeof process.spawn> | undefined;
    const replacing = refusal(
        new MachineProcess(directory, environment).replace(
            clock.timeout(START_MILLISECONDS),
            undefined,
            async () => {
                events.push("spawned");
                child = process.spawn([process.executable, "run", READY], {
                    isDetached: true,
                    stdin: "ignore",
                    variables: { DESTACK_DIRECTORY: directory },
                });

                return undefined;
            },
        ),
    );
    await clock.sleep(STOPPING_MILLISECONDS);
    events.push("released");
    await launching.close();

    // expect the replace to spawn only once the client let the lock go
    expect({ replaced: await replacing, events }).toEqual({
        replaced: "done",
        events: ["released", "spawned"],
    });

    child?.kill();
    await files.remove(directory, { recursive: true });
});
