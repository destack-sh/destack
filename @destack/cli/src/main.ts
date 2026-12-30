import { Environment, Once } from "@destack/environment";
import { BunEnvironment } from "@destack/environment/bun";
import { LineExporter, LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { Release, type ReleaseProcess } from "@destack/update/release";
import { TelemetryScope } from "@destack/telemetry";
import { DaemonClient } from "./device/forward.ts";
import type { ComputerDevice, LoopbackCredential } from "@destack/machine/device";

/** The modules of the processes this program runs besides its command line, by their package. */
const PROCESSES: Readonly<
    Record<
        ReleaseProcess,
        () => Promise<{ readonly main: (words: readonly string[]) => Promise<void> }>
    >
> = {
    machine: async () => {
        // run headless Computer from DESTACK_CONFIG_FILE without importing desktop modules
        if (BunEnvironment.system.process.variables["DESTACK_CONFIG_FILE"] !== undefined) {
            const { MachineServer } = await import("./server/server.ts");

            return { main: () => MachineServer.run(BunEnvironment.system) };
        }
        const [{ main }, { DaemonServer }, { MachineHome }] = await Promise.all([
            import("@destack/desktop/machine"),
            import("./device/serve.ts"),
            import("@destack/machine/home"),
        ]);

        // run the commands forwarded to the machine
        const commands = new DaemonServer(
            async () => MachineHome.current(BunEnvironment.system).directory,
            BunEnvironment.system,
        );

        return {
            main: () =>
                main(async (directory, toolchain, files) => {
                    const { configurePackage } = await import("@destack/check");
                    await configurePackage(directory, toolchain, files);
                }, commands),
        };
    },
    universe: async () => {
        const { UniverseServer } = await import("./server/universe.ts");

        return { main: (arguments_) => UniverseServer.run(BunEnvironment.system, arguments_) };
    },
    build: () => import("@destack/build/main"),
    sandbox: () => import("@destack/sandbox/main"),
    desktop: () => import("@destack/desktop/main"),
};

/** The milliseconds in a second. */
const MILLISECONDS_PER_SECOND = 1000;

/** The status of a program that SIGPIPE ended: 128 with the signal's number, 13. */
const CLOSED_PIPE_STATUS = 141;

/** The name the program's command line records its load under, beside its other processes'. */
const COMMAND_LINE = "command";

/** The system's environment, whose variables decide whether the program prints its telemetry. */
const system = BunEnvironment.system;

/** The environment the program runs on, printing its signals as lines when a level is set. */
const environment =
    system.process.variables[LOG_LEVEL_VARIABLE] === undefined ? system : printing(system);

/** The process the program starts as, absent for its command line. */
const selected = Release.process(environment.process.arguments);

// record how long the process took to load its modules, on the clock counting from its start
TelemetryScope.of(import.meta.destack.package, environment.telemetry)
    .metric.histogram("destack.process.load.duration", {
        unit: "s",
        attributes: { "destack.process.name": [COMMAND_LINE, ...Object.keys(PROCESSES)] },
    })
    .record(environment.telemetry.monotonic.now() / MILLISECONDS_PER_SECOND, {
        "destack.process.name": selected ?? COMMAND_LINE,
    });

// run the selected process with the words after its option
if (selected !== undefined) {
    const module = await PROCESSES[selected]();
    await module.main(environment.process.arguments.slice(1));
}
// run the command line on this computer's device
else {
    const { stdout, stderr } = environment.process;

    // exit once the reader of the output left
    for (const output of [stdout, stderr]) {
        output.onFailure((error) => {
            if (!("code" in error && error.code === "EPIPE")) {
                throw error;
            }
            environment.process.exit(CLOSED_PIPE_STATUS);
        });
    }

    // forward the command to the machine
    const forwarded = await DaemonClient.run(environment.process.arguments, environment);
    // accept the exit code when forwarded through an already-running local machine
    if (forwarded !== undefined) {
        environment.process.exitCode = forwarded;
    }
    // fall back to in-process execution when the daemon is unavailable or bypassed
    else {
        const { CommandLine } = await import("./command/line.ts");
        const device = new Once<ComputerDevice<LoopbackCredential>>();
        const open = async () => {
            // load the machine's modules only once a command needs the device, and start the machine
            const [
                { ComputerDevice },
                { MachineProcess, START_TIMEOUT_MILLISECONDS },
                { MachineHome },
            ] = await Promise.all([
                import("@destack/machine/device"),
                import("@destack/machine/process"),
                import("@destack/machine/home"),
            ]);
            const deadline = environment.clock.timeout(START_TIMEOUT_MILLISECONDS);
            const started = MachineProcess.current(environment).start(deadline);
            const { directory } = MachineHome.current(environment);

            // overlap opening device.db with the machine version check when the database already exists
            if (await environment.files.exists(`${directory}/device.db`)) {
                const [, opened] = await Promise.all([
                    started,
                    ComputerDevice.current(environment, started),
                ]);

                return opened;
            }
            await started;

            return await ComputerDevice.current(environment, started);
        };
        const home = async () => {
            // read the device's home without opening the device
            const { MachineHome } = await import("@destack/machine/home");

            return MachineHome.current(environment).directory;
        };
        environment.process.exitCode = await CommandLine.run(
            environment.process.arguments,
            () => device.get(open),
            home,
            environment,
        );

        // close the device if a command opened it
        await (await device.current())?.[Symbol.asyncDispose]();
    }
}

/** Instrument an environment to print its log records and spans as lines on standard error. */
function printing(source: typeof BunEnvironment.system): typeof BunEnvironment.system {
    const exporter = new LineExporter(
        (line) => source.process.stderr.writeSync(line),
        LineExporter.options(source.process.variables),
    );

    return Environment.instrument(
        source,
        exporter.telemetry(source.clock, source.telemetry.context),
    );
}
