import { TerminalSize } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { expect, refusal, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import type { Prompt } from "./prompt.ts";
import { Terminal } from "./terminal.ts";

/** Ask on a terminal whose person presses keys, or on a pipe. */
function open(stdin: string | ReadableStream<Uint8Array>, isTerminal: boolean): Prompt {
    const input = isTerminal ? { terminal: TerminalSize.VT100, stdin } : { stdin };
    const running = TestCli.process({ NO_COLOR: "1" }, testHost(), input);

    return new Terminal(running, { timeZone: "UTC", locale: "en-US" }).prompt;
}

/** The spaces a question offers. */
const SPACES = ["Home", "Studio", "Launch"].map((title) => ({ value: title, title }));

/** The question about a deletion, whose yes is for good. */
const DELETION = { title: "Delete?", action: "Delete", isFinal: true };

test("read piped answers", async () => {
    // pipe one answer on an input that stays open, as a fifo or an idle terminal does
    const cancelled = Promise.withResolvers<unknown>();
    const readable = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new TextEncoder().encode("238231\n")),
        cancel: (reason) => cancelled.resolve(reason),
    });
    const prompt = open(readable, false);

    // answer the code, then release the input as a command line's end does
    const answer = await prompt.ask("Code");
    await prompt[Symbol.asyncDispose]();

    // answer the piped line, and cancel the input, which lets the process end
    expect({ answer, cancelled: await cancelled.promise }).toEqual({
        answer: "238231",
        cancelled: undefined,
    });
});

test("mark a question", async () => {
    // type an answer on a terminal
    const input = { terminal: TerminalSize.VT100, stdin: "Ada\n" };
    const running = TestCli.process({ NO_COLOR: "1" }, testHost(), input);
    const { prompt } = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const name = await prompt.ask("Name");
    const asked = running.stderr.chunks.map((chunk) => new TextDecoder().decode(chunk));

    expect({ name, asked }).toEqual({ name: "Ada", asked: ["  ?  Name   "] });
});

test("cancel on dispose", async () => {
    // ask on an input that never sends a line
    const readable = new ReadableStream<Uint8Array>();
    const prompt = open(readable, false);
    const asking = refusal(() => prompt.ask("Code"));

    // release the input while the question waits
    await prompt[Symbol.asyncDispose]();

    // refuse the question as input that ended
    expect(await asking).toEqual([
        "BAD_REQUEST",
        "USAGE_INVALID",
        "standard input is invalid: ended before the answer to 'Code'",
    ]);
});

test("confirm piped answers", async () => {
    // pipe a yes and a maybe, then end the input
    const readable = new ReadableStream<Uint8Array>({
        start: (controller) => {
            controller.enqueue(new TextEncoder().encode("YES\nmaybe\n"));
            controller.close();
        },
    });
    const prompt = open(readable, false);

    expect([
        await prompt.confirm(DELETION),
        await prompt.confirm(DELETION),
        await prompt.confirm(DELETION),
    ]).toEqual(["yes", "no", "unanswered"]);
});

test("confirm by a key", async () => {
    // press y, n, and Enter, which takes the safe answer of a deletion
    const allowance = { title: "Allow it?", action: "Allow", isFinal: false };
    expect([
        await open("y", true).confirm(DELETION),
        await open("n", true).confirm(DELETION),
        await open("\r", true).confirm(DELETION),
        await open("\r", true).confirm(allowance),
        await open("\x1b[B\r", true).confirm(allowance),
        await open("\x1b", true).confirm(DELETION),
        await refusal(() => open("\x03", true).confirm(DELETION)),
    ]).toEqual([
        "yes",
        "no",
        "no",
        "yes",
        "no",
        "no",
        ["CLIENT_CLOSED_REQUEST", "COMMAND_CANCELLED", "command was cancelled"],
    ]);
});

test("choose by arrows, letters, numbers and typing", async () => {
    // move in a short choice, and filter a long one
    const question = { title: "Switch space", choices: SPACES };
    const days = Array.from({ length: 31 }, (_, index) => `Day ${index + 1}`);
    const long = { title: "Day", choices: days.map((title) => ({ value: title, title })) };
    expect([
        await open("\r", true).choose(question),
        await open("\x1b[B\r", true).choose(question),
        await open("jj\r", true).choose(question),
        await open("k\r", true).choose(question),
        await open("2", true).choose(question),
        await open("day 2\x1b[B\r", true).choose(long),
        await open("day 9x\x7f\r", true).choose(long),
    ]).toEqual(["Home", "Studio", "Launch", "Launch", "Studio", "Day 20", "Day 9"]);
});
