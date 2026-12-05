import type { Loopback } from "@destack/machine/process";
import { MachineError } from "@destack/machine/error";
import { Uuid } from "@destack/schema";
import type { CommandEnvironment } from "./context.ts";

/** The variable giving the space command lines act in without --space. */
export const SPACE_VARIABLE = "DESTACK_SPACE";

/** The variables a command line reads, which its client sends the machine beside its words. */
const SENT_VARIABLES = [SPACE_VARIABLE, "NO_COLOR", "COLORTERM"];

/** A command line this terminal runs on the machine, as if it ran here. */
export const CommandLineClient = {
    /** Run words on the machine with this terminal's input, outputs and opener. */
    async run(
        words: readonly string[],
        loopback: Pick<Loopback, "command" | "input">,
        environment: Pick<CommandEnvironment, "process" | "opener" | "clock" | "random">,
    ): Promise<number> {
        // send the words with this terminal's directory, the variables a command reads, and its terminal
        const { process } = environment;
        const id = Uuid.v7(environment);
        const variables = Object.fromEntries(
            SENT_VARIABLES.flatMap((name) => {
                const value = process.variables[name];

                return value === undefined ? [] : [[name, value]];
            }),
        );
        const events = await loopback.command({
            id,
            words: [...words],
            directory: process.workingDirectory,
            variables,
            terminal: {
                isInput: process.stdin.isTerminal,
                isOutput: process.stdout.isTerminal,
                isError: process.stderr.isTerminal,
                columns: process.stdout.columns ?? null,
                rows: process.stdout.rows ?? null,
            },
        });

        // forward the input once the machine runs the command, then its end
        const reader = process.stdin.readable.getReader();
        let isExited = false;
        const forwarding = (async () => {
            for (let read = await reader.read(); !read.done; read = await reader.read()) {
                // skip empty chunks, as an empty input ends it
                if (read.value.byteLength > 0) {
                    await loopback.input(id, new Uint8Array(read.value));
                }
            }
            await loopback.input(id, new Uint8Array());
        })().catch((error: unknown) => {
            // drop input sent after the command exited, which nothing reads
            if (!(isExited && MachineError.is(error, "COMMAND_NOT_FOUND"))) {
                throw error;
            }
        });

        // write each output, switch the terminal's mode and open URLs here, until the exit
        try {
            for await (const event of events) {
                if (event.kind === "output") {
                    await process[event.stream].write(event.text);
                } else if (event.kind === "raw") {
                    process.stdin.setRawMode(event.isRaw);
                } else if (event.kind === "open") {
                    await environment.opener.openUrl(event.url);
                } else {
                    isExited = true;

                    return event.code;
                }
            }
        }
        // stop reading the input once the command ended
        finally {
            await reader.cancel();
            await forwarding;
        }

        // refuse events that end without the exit, which the loopback already refuses
        throw MachineError.of("COMMAND_BROKEN", "command line is broken: ended without its exit");
    },
};
