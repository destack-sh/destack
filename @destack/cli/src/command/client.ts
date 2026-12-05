import type { Loopback } from "@destack/machine/process";
import { MachineError } from "@destack/machine/error";
import type { CommandLineAnswer } from "@destack/machine/computer";
import { CallError, reportError } from "@destack/object/error";
import { Uuid } from "@destack/schema";
import type { CommandEnvironment } from "./context.ts";
import { CommandFailure } from "./failure.ts";
import { LocalClientFiles } from "./files.ts";

/** The variable giving the space command lines act in without --space. */
export const SPACE_VARIABLE = "DESTACK_SPACE";

/** The variables a command line reads, which its client sends the machine beside its words. */
const SENT_VARIABLES = [SPACE_VARIABLE, "NO_COLOR", "COLORTERM"];

/** A command line this terminal runs on the machine, as if it ran here. */
export const CommandLineClient = {
    /** Run words on the machine with this terminal's input, outputs and opener. */
    async run(
        words: readonly string[],
        loopback: Pick<Loopback, "command" | "input" | "answer">,
        environment: Pick<
            CommandEnvironment,
            "process" | "opener" | "files" | "clock" | "random" | "telemetry"
        >,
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

        // answer each question about the files here once its work settles, beside the events,
        //  failing with the whole error and its causes, as the machine runs the same person's command
        const files = new LocalClientFiles(environment.files);
        const saving = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
        const answering: Promise<void>[] = [];
        const answer = (request: number, work: () => Promise<CommandLineAnswer>) => {
            const answered = work()
                .catch((error: unknown) => {
                    // send the coded failure and the messages below it, as the terminal prints them
                    const failure = new CommandFailure(error);
                    const coded =
                        CallError.of(failure.cause) ?? reportError(error, environment.telemetry);

                    return {
                        kind: "failed" as const,
                        error: coded.toJSON(),
                        causes: failure.causes,
                    };
                })
                .then((settled) => loopback.answer(id, request, settled));
            answering.push(answered);
        };

        // handle each event here until the exit
        try {
            for await (const event of events) {
                // write an output
                if (event.kind === "output") {
                    await process[event.stream].write(event.text);
                }
                // switch the terminal's mode
                else if (event.kind === "raw") {
                    process.stdin.setRawMode(event.isRaw);
                }
                // open a URL
                else if (event.kind === "open") {
                    await environment.opener.openUrl(event.url);
                }
                // read a path's status or a file's bytes
                else if (event.kind === "stat") {
                    answer(event.request, async () => ({
                        kind: "stat",
                        status: (await files.stat(event.path)) ?? null,
                    }));
                } else if (event.kind === "read") {
                    answer(event.request, async () => ({
                        kind: "read",
                        bytes: (await files.read(event.path, event.start, event.end)).toBase64(),
                    }));
                }
                // save a file from its chunks as they arrive
                else if (event.kind === "save") {
                    const body = new ReadableStream<Uint8Array>({
                        start: (controller) => void saving.set(event.request, controller),
                        cancel: () => void saving.delete(event.request),
                    });
                    answer(event.request, async () => {
                        await files.save(event.path, body, event.isNew);

                        return { kind: "saved" };
                    });
                }
                // add to the saved bytes, dropping those of a cancelled save
                else if (event.kind === "chunk") {
                    const saved = saving.get(event.request);

                    // end the bytes on an empty chunk
                    if (saved !== undefined && event.bytes.length === 0) {
                        saved.close();
                        saving.delete(event.request);
                    }
                    // add the bytes
                    else if (saved !== undefined) {
                        saved.enqueue(Uint8Array.fromBase64(event.bytes));
                    }
                }
                // end with the exit code
                else {
                    isExited = true;

                    return event.code;
                }
            }
        }
        // stop reading the input once the command ended, and finish the answers
        finally {
            await reader.cancel();
            await Promise.all([forwarding, ...answering]);
        }

        // refuse events that end without the exit, which the loopback already refuses
        throw MachineError.of("COMMAND_BROKEN", "command line is broken: ended without its exit");
    },
};
