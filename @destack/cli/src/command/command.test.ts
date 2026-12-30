import { PermissionReference } from "@destack/access";
import { space } from "@destack/account/object";
import { ObjectError } from "@destack/object/error";
import { expect, test } from "@destack/test";
import { CommandFailure } from "./failure.ts";
import { TestCli } from "../test/cli.ts";
import { CliError } from "../error/index.ts";
import { type Command, CommandOption, type CommandOptionValue, CommandTree } from "./command.ts";
import { Terminal } from "../terminal/index.ts";
import { testHost } from "@destack/test/host";

/** Split printed text into its lines. */
function lines(text: string): string[] {
    return text.split("\n").filter((line) => line !== "");
}

/** Print a command's help as lines. */
async function help(words: string[]): Promise<string[]> {
    return lines((await TestCli.run(words)).output);
}

test("print version and usage errors", async () => {
    const cases = [
        {
            arguments: ["--version", "--json"],
            code: 0,
            output: [JSON.stringify({ version: import.meta.destack.package.version })],
            error: [],
        },
        {
            arguments: ["--version"],
            code: 0,
            output: [import.meta.destack.package.version],
            error: [],
        },
        {
            arguments: ["whoami", "--version"],
            code: 2,
            output: [],
            error: ["error  usage is invalid: use --version without a command"],
        },
        {
            arguments: ["self", "update", "--check", "--stage", "--json"],
            code: 2,
            output: [],
            error: [
                JSON.stringify({
                    error: {
                        code: "BAD_REQUEST",
                        message:
                            "command 'destack self update' is invalid: does not support '--check'",
                        causes: [],
                    },
                }),
            ],
        },
        {
            arguments: ["whoami", "--archive", "/unused/archive", "--json"],
            code: 2,
            output: [],
            error: [
                JSON.stringify({
                    error: {
                        code: "BAD_REQUEST",
                        message:
                            "command 'destack whoami' is invalid: does not support '--archive'",
                        causes: [],
                    },
                }),
            ],
        },
        {
            arguments: ["uninstall"],
            code: 2,
            output: [],
            error: [
                "error  command 'destack uninstall' is invalid: missing 'app'",
                "next  destack installations",
            ],
        },
        {
            arguments: ["uninstall", "tasks", "--ye"],
            code: 2,
            output: [],
            error: [
                "error  command 'destack uninstall' is invalid: does not support '--ye', so use '--yes'",
            ],
        },
        {
            arguments: ["signup", "--mail", "ada@example.org"],
            code: 2,
            output: [],
            error: [
                "error  command 'destack signup' is invalid: does not support '--mail', so use '--email'",
            ],
        },
        {
            arguments: ["completion", "powershell"],
            code: 2,
            output: [],
            error: [
                "error  shell 'powershell' is invalid: missing completion, so use bash, zsh or fish",
            ],
        },
        {
            arguments: ["self", "--help", "--json"],
            code: 2,
            output: [],
            error: [
                JSON.stringify({
                    error: {
                        code: "BAD_REQUEST",
                        message:
                            "command 'destack self' is invalid: its help does not support '--json'",
                        causes: [],
                    },
                }),
            ],
        },
        {
            arguments: ["self", "updat"],
            code: 2,
            output: [],
            error: ["error  command 'destack self updat' not found", "next  destack self update"],
        },
        {
            arguments: ["self", "upgrade"],
            code: 2,
            output: [],
            error: ["error  command 'destack self upgrade' not found", "next  destack self --help"],
        },
        {
            arguments: ["self", "sx"],
            code: 2,
            output: [],
            error: ["error  command 'destack self sx' not found", "next  destack self --help"],
        },
    ];

    // run each command line, splitting what it printed into lines
    const outcomes = [];
    for (const scenario of cases) {
        const { code, output, error } = await TestCli.run(scenario.arguments);
        outcomes.push({
            arguments: scenario.arguments,
            code,
            output: lines(output),
            error: lines(error),
        });
    }

    expect(outcomes).toEqual(cases);
});

test("hide hidden commands", async () => {
    // list the distribution's commands and the uninstall's options
    expect({
        self: await help(["self", "--help"]),
        uninstall: await help(["self", "uninstall", "--help"]),
        activate: await help(["self", "activate", "--help"]),
    }).toEqual({
        self: [
            "     self   Manage Destack",
            "     start       Start Destack",
            "     stop        Stop Destack",
            "     install     Install Destack",
            "     deploy      Deploy a signed release to a Linux service",
            "     update      Update Destack",
            "     uninstall   Uninstall Destack",
        ],
        uninstall: ["     self uninstall   Uninstall Destack", "     --help   Show help"],
        activate: ["     self activate   Finish the update", "     --help   Show help"],
    });
});

test("read negatable options", () => {
    // declare a command whose parent option negates
    const command: Command = {
        description: "Place an installation",
        options: {
            parent: {
                type: "string",
                description: "The parent",
                example: "name",
                isNegatable: true,
            },
        },
        run: async () => {},
    };
    const parse = (words: readonly string[]) => {
        try {
            return CommandTree.parse(command, words, ["place"]).options;
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    };

    // expect a value, false for its negation, absent without either, and a refusal for both
    expect([
        parse(["--parent", "work"]),
        parse(["--no-parent"]),
        parse([]),
        parse(["--parent", "work", "--no-parent"]),
    ]).toEqual([
        { parent: "work" },
        { parent: false },
        {},
        "option '--no-parent' is invalid: '--parent' gives the option a value",
    ]);
});

test("report internal failures", async () => {
    // report a broken service's failure as JSON on a terminal of its own
    const running = TestCli.process({}, testHost());
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const code = await new CommandFailure(new TypeError("the title index is corrupt")).report(
        true,
        terminal,
    );
    const written = running.stderr.chunks.map((chunk) => new TextDecoder().decode(chunk));

    // keep the message for the person running the command line, as servers mask theirs before
    expect({ code, written }).toEqual({
        code: 1,
        written: [
            `${JSON.stringify({ error: { code: "INTERNAL_SERVER_ERROR", message: "the title index is corrupt", causes: [] } })}\n`,
        ],
    });
});

test("report causes outermost first", async () => {
    // report a failure wrapping two causes, as text and as JSON
    const running = TestCli.process({}, testHost());
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const failure = new CommandFailure(
        new Error("activation did not finish", {
            cause: new Error("cannot replace the application", {
                cause: new Error("the volume is read-only"),
            }),
        }),
    );
    await failure.report(false, terminal);
    await failure.report(true, terminal);
    const written = running.stderr.chunks.map((chunk) => new TextDecoder().decode(chunk));

    // expect the message, then each cause on its own line, and the same chain in JSON
    expect(written).toEqual([
        "error  activation did not finish\ncause  cannot replace the application\ncause  the volume is read-only\n",
        `${JSON.stringify({
            error: {
                code: "INTERNAL_SERVER_ERROR",
                message: "activation did not finish",
                causes: ["cannot replace the application", "the volume is read-only"],
            },
        })}\n`,
    ]);
});

test("report how to ask for access", async () => {
    // report a refusal to read an object and one to change it
    const running = TestCli.process({}, testHost());
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const target = space.reference("universe", "space-01996ab0-0000-7000-8000-000000000001");
    for (const name of ["read", "write"] as const) {
        const data = PermissionReference.denial(space.permission(name), target);
        const refused = ObjectError.of(
            "PERMISSION_DENIED",
            `space '${target.id}' is forbidden: you cannot '${name}'`,
            { data },
        );
        await new CommandFailure(refused).report(false, terminal);
    }
    const written = running.stderr.chunks.map((chunk) => new TextDecoder().decode(chunk));

    // expect the command asking for the unreadable one alone
    expect(written).toEqual([
        `error  space '${target.id}' is forbidden: you cannot 'read'\nreason  @destack/object PERMISSION_DENIED\nnext  destack access-request new --object ${target.id}\n`,
        `error  space '${target.id}' is forbidden: you cannot 'write'\nreason  @destack/object PERMISSION_DENIED\n`,
    ]);
});

test("exit on interrupt", async () => {
    // report an interrupt and a usage error on a terminal of its own
    const running = TestCli.process({}, testHost());
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const codes = [
        await new CommandFailure(CliError.of("COMMAND_CANCELLED", "command was cancelled")).report(
            false,
            terminal,
        ),
        await new CommandFailure(
            CliError.of("USAGE_INVALID", "answer is invalid: must be yes"),
        ).report(false, terminal),
    ];
    const written = running.stderr.chunks.map((chunk) => new TextDecoder().decode(chunk));
    expect({ codes, written }).toEqual({
        codes: [130, 2],
        written: ["error  answer is invalid: must be yes\n"],
    });
});

test("parse single, array, and NDJSON inputs", async () => {
    // prepare a terminal and host environment for inline and stdin reads
    const host = testHost();
    const read = async (value: CommandOptionValue, stdin?: string) => {
        const running = TestCli.process({}, host, stdin === undefined ? {} : { stdin });
        const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });

        return await CommandOption.jsonInput(value, "input", host, terminal);
    };

    // parse omitted, single object, JSON array, NDJSON stream, and empty stream
    expect({
        omitted: await read(undefined),
        single: await read('{"title":"One"}'),
        array: await read('[{"title":"One"},{"title":"Two"}]'),
        ndjson: await read("-", '{"title":"One"}\n\n{"title":"Two"}\n'),
        empty: await read("-", "  \n"),
    }).toEqual({
        omitted: { kind: "single", item: {} },
        single: { kind: "single", item: { title: "One" } },
        array: { kind: "array", items: [{ title: "One" }, { title: "Two" }] },
        ndjson: { kind: "stream", items: [{ title: "One" }, { title: "Two" }] },
        empty: { kind: "stream", items: [] },
    });

    // refuse non-object array elements and invalid NDJSON lines
    await expect(read('[{"title":"One"}, 42]')).rejects.toThrow(
        "option '--input' item 1 is invalid: must be a JSON object",
    );
    await expect(read("-", '{"title":"One"}\n"bad"\n')).rejects.toThrow(
        "option '--input' line 2 is invalid: must be a JSON object",
    );
    await expect(read("-", '{"title":"One"}\n{broken\n')).rejects.toThrow(
        "option '--input' line 2 is invalid: must be a JSON object",
    );
});
