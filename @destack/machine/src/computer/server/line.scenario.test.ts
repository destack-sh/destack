import { Uuid } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestComputer } from "../test/computer.ts";
import { COMMAND_PATH, type CommandLineEvent, type CommandLineRunner } from "./line.ts";

/** Echo standard input in capitals on a raw terminal, open a link, then exit with 3. */
const echo: CommandLineRunner = async (_words, _open, { process, opener }) => {
    process.stdin.setRawMode(true);
    const text = await new Response(process.stdin.readable).text();
    await process.stdout.write(text.toUpperCase());
    await opener.openUrl("https://example.test/");

    return 3;
};

test("stream a command line's events and take its input", async () => {
    // run the echo on a terminal, sending its input once it runs, then its end
    const { home } = await TestComputer.home({ execute: echo });
    const { loopback } = home.device;
    const id = Uuid.v4(home.environment.random);
    const terminal = { isInput: true, isOutput: true, isError: true, columns: 80, rows: 24 };
    const call = { id, words: [], directory: home.directory, variables: {}, terminal };
    const events = await loopback.command(call);
    await loopback.input(id, new TextEncoder().encode("hello"));
    await loopback.input(id, new Uint8Array());

    // stream the raw switch, the output, the link and the exit code in order
    const streamed: CommandLineEvent[] = await Array.fromAsync(events);
    expect(streamed).toEqual([
        { kind: "raw", isRaw: true },
        { kind: "output", stream: "stdout", text: "HELLO" },
        { kind: "open", url: "https://example.test/" },
        { kind: "exit", code: 3 },
    ]);
});

test("refuse a command line without the owner's credential", async () => {
    // send a command line to the machine with no credential
    const { home } = await TestComputer.home();
    const terminal = { isInput: false, isOutput: false, isError: false, columns: null, rows: null };
    const call = {
        id: Uuid.v4(home.environment.random),
        words: ["whoami"],
        directory: home.directory,
        variables: {},
        terminal,
    };
    const answer = await home.computer.fetch(
        new Request(`http://127.0.0.1${COMMAND_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(call),
        }),
    );

    // refuse it before it runs
    expect([answer.status, await answer.json()]).toEqual([
        401,
        {
            code: "UNAUTHORIZED",
            defined: true,
            domain: "@destack/machine",
            message: "authentication required: only the owner on this computer runs a command line",
            reason: "COMMAND_UNAUTHENTICATED",
            status: 401,
        },
    ]);
});
