import { type Environment, FileSystemError } from "@destack/environment";
import { parseArgs } from "node:util";
import { type JsonObject, nth, schema } from "@destack/schema";

import type { Terminal } from "../terminal/index.ts";
import type { CommandContext } from "./context.ts";
import { CliError } from "../error/index.ts";

/** The options every command line reads before its command's. */
export const GLOBAL_OPTIONS = {
    help: { flag: "--help", short: "-h", description: "Show help" },
    json: { flag: "--json", description: "Print JSON" },
    space: { flag: "--space", description: "Act in a space, DESTACK_SPACE by default" },
    version: { flag: "--version", short: "-V", description: "Print the installed version" },
} as const satisfies Readonly<Record<string, GlobalOption>>;

/** The value reading a JSON option from standard input. */
export const STDIN_VALUE = "-";

/** The prefix reading a JSON option from a file. */
export const FILE_PREFIX = "@";

/** The separator after which every word is a positional argument, as POSIX's utility syntax. */
export const SEPARATOR = "--";

/** The prefix negating an option that declares itself negatable, as in `--no-parent`. */
const NEGATION = "no-";

/** An option as Node's `parseArgs` takes it. */
type ParsedOption = { readonly type: "boolean" | "string"; readonly multiple?: boolean };

/** The most edits between a mistyped word and a command it suggests, as git's bound. */
const SUGGESTION_DISTANCE = 2;

/** The widest line help writes, in characters: the width terminals open at. */
const HELP_WIDTH = 80;

/** The characters a journey's line puts around its word: two before and two after. */
const JOURNEY_INDENT = 4;

/** The least width a help line pads its options to, in characters. */
const OPTION_WIDTH = 24;

/** The spaces between the widest option and its description, in characters. */
const OPTION_GAP = 2;

/** The most width a help line pads its options to: half the help width. */
const OPTION_MAX_WIDTH = HELP_WIDTH / 2;

/** An option every command line takes: its flag, its short flag and its line in help. */
interface GlobalOption {
    /** The long flag, such as --json. */
    readonly flag: string;
    /** The short flag, such as -h, absent for none. */
    readonly short?: string;
    /** The option's line in help. */
    readonly description: string;
}

/** A command of the command line: its subcommands, arguments, options and run, as cobra's. */
export interface Command {
    /** One line shown in help. */
    readonly description: string;
    /** The positional arguments in order, the optional ones last. */
    readonly arguments?: readonly CommandArgument[];
    /** The argument taking every word after the positional ones, such as test files. */
    readonly rest?: Pick<CommandArgument, "name" | "usage">;
    /** The command's options, by name. */
    readonly options?: Readonly<Record<string, CommandOption>>;
    /** Whether the command prints JSON with --json. */
    readonly isJson?: boolean;
    /** Run with the arguments and options the command line gives, help when absent. */
    readonly run?: (call: CommandCall, context: CommandContext) => Promise<void>;
    /** The named subcommands, in help order. */
    readonly commands?: Readonly<Record<string, Command>>;
    /** Load the subcommand of a word outside `commands`, such as a noun's. */
    readonly resolve?: (word: string, context: CommandContext) => Promise<Command | undefined>;
    /** List the words outside `commands` that `resolve` loads, for help and completion. */
    readonly names?: (context: CommandContext) => Promise<readonly string[]>;
    /** Explain why `resolve` loads no subcommand now, or refuse the command line. */
    readonly unavailable?: (context: CommandContext) => Promise<string | undefined>;
    /** The value leading to a subcommand of any value, such as an object's id. */
    readonly target?: CommandTarget;
    /** The journeys help lists the subcommands under, a line each, then the groups. */
    readonly journeys?: readonly CommandJourney[];
    /** The word help groups the command under, such as its app, absent to leave it out. */
    readonly group?: string;
    /** Whether help and completion leave the command out. */
    readonly isHidden?: boolean;
    /** Load the command when it runs, importing its module through the context. */
    readonly load?: (context: CommandContext) => Promise<CommandBody>;
}

/** A command without its description, which its parent declares. */
export type CommandBody = Omit<Command, "description">;

/** A journey of a command's help: its word and the subcommands a person takes on it. */
export interface CommandJourney {
    /** The journey's one word, such as build. */
    readonly title: string;
    /** The words of its subcommands, in the order a person takes them. */
    readonly commands: readonly string[];
}

/** The value leading to a subcommand of any value, such as an object's id. */
export interface CommandTarget {
    /** The value's name in help, such as id. */
    readonly name: string;
    /** Build the subcommand of a value. */
    readonly command: (value: string) => Command;
    /** Report whether a word is a value. */
    readonly isValue?: (word: string) => boolean;
    /** List the values completion offers. */
    readonly complete?: (context: CommandContext) => Promise<readonly string[]>;
}

/** A positional argument of a command. */
export interface CommandArgument {
    /** The argument's name in the call, and in help without a usage. */
    readonly name: string;
    /** The argument's placeholder in help, such as link|id. */
    readonly usage?: string;
    /** The value of an omitted argument, absent for a required one. */
    readonly default?: string;
    /** List the values completion offers. */
    readonly complete?: (context: CommandContext) => Promise<readonly string[]>;
    /** Whether the argument is a directory the shell completes. */
    readonly isDirectory?: boolean;
}

/** An option's parsed value: a flag, a string, the strings of a repeated option, or absent. */
export type CommandOptionValue = string | boolean | readonly string[] | undefined;

/** One named option of a command. */
export interface CommandOption {
    /** The option's value type: a flag, a string, or a string given any number of times. */
    readonly type: "boolean" | "string" | "strings";
    /** The option's line in help. */
    readonly description: string;
    /** The value's name in help. */
    readonly argument?: string;
    /** Whether help and completion leave the option out. */
    readonly isHidden?: boolean;
    /** The values completion offers. */
    readonly choices?: readonly string[];
    /** Whether `--no-<name>` sets the option to false, as git and commander negate options. */
    readonly isNegatable?: boolean;
}

/** A command's run: its arguments, its options and whether it prints JSON. */
export interface CommandCall {
    /** The positional arguments by name, an omitted optional one absent. */
    readonly arguments: Readonly<Record<string, string | undefined>>;
    /** The words after the positional arguments, for a command with a rest argument. */
    readonly rest: readonly string[];
    /** The options given, by name. */
    readonly options: Readonly<Record<string, CommandOptionValue>>;
    /** Whether the command prints JSON. */
    readonly isJson: boolean;
}

/** The command tree below the program's name: its root and the words leading to its commands. */
export class CommandTree {
    /** The root command. */
    readonly root: Command;
    /** The context the commands run in. */
    readonly context: CommandContext;

    /** Read command lines through a root, in a context. */
    constructor(root: Command, context: CommandContext) {
        this.root = root;
        this.context = context;
    }

    /** Find a command's unloaded subcommand of a word: a named one, else a resolved one. */
    async find(command: Command, word: string): Promise<Command | undefined> {
        const named = command.commands ?? {};

        return Object.hasOwn(named, word)
            ? named[word]
            : await command.resolve?.(word, this.context);
    }

    /** Suggest the commands an unknown word may mean: a journey's, else the nearest words. */
    async suggestion(
        command: Command,
        path: readonly string[],
        word: string,
    ): Promise<string | undefined> {
        // list a journey's commands for its title
        const journey = command.journeys?.find(({ title }) => title === word);
        if (journey !== undefined) {
            const commands = journey.commands.map((each) => [...path, each].join(" "));

            return `${word}: ${commands.join(", ")}`;
        }

        // find the words within the edit bound
        const words = [
            ...Object.keys(command.commands ?? {}),
            ...((await command.names?.(this.context)) ?? []),
        ];
        const bound = Math.min(SUGGESTION_DISTANCE, Math.floor(word.length / 2));
        const measured = words.map((each) => ({ each, edits: distance(each, word) }));
        const near = measured.filter(({ edits }) => edits <= bound);

        // suggest the nearest words only
        const least = Math.min(...near.map(({ edits }) => edits));
        const nearest = near.filter(({ edits }) => edits === least);

        return nearest.length === 0
            ? undefined
            : `did you mean ${nearest.map(({ each }) => [...path, each].join(" ")).join(", ")}?`;
    }

    /** Find and load a command's subcommand of a word: a named or resolved one, or its target's. */
    async child(command: Command, word: string): Promise<Command | undefined> {
        // take a named subcommand, then a resolved one, then a value
        const found = await this.find(command, word);
        const target = command.target;
        if (found === undefined) {
            return target?.isValue?.(word) === false ? undefined : target?.command(word);
        } else if (found.load === undefined) {
            return found;
        }

        // load a lazy subcommand, keeping its parent's description
        const loaded = await found.load(this.context);

        return {
            ...loaded,
            description: found.description,
            ...(found.isHidden === undefined ? {} : { isHidden: found.isHidden }),
        };
    }

    /** List a command's shown subcommands unloaded in help order, the resolved ones last. */
    async children(command: Command): Promise<[string, Command][]> {
        // describe each resolved word by its command, which help lists without loading
        const loaded: [string, Command][] = [];
        for (const word of (await command.names?.(this.context)) ?? []) {
            const child = await this.find(command, word);
            if (child !== undefined) {
                loaded.push([word, child]);
            }
        }

        return [...Object.entries(command.commands ?? {}), ...loaded].filter(
            ([, child]) => child.isHidden !== true,
        );
    }

    /** List the lines of a command's target in help: its value alone, then with each subcommand. */
    lines(command: Command): [string, Command][] {
        // describe nothing for a command without a target
        const { target } = command;
        if (target === undefined) {
            return [];
        }

        // list the placeholder's own command and each of its subcommands
        const placeholder = `<${target.name}>`;
        const child = target.command(placeholder);
        const own: [string, Command][] = child.run === undefined ? [] : [[placeholder, child]];
        const subcommands = Object.entries(child.commands ?? {})
            .filter(([, subcommand]) => subcommand.isHidden !== true)
            .map(([word, subcommand]): [string, Command] => [`${placeholder} ${word}`, subcommand]);

        return [...own, ...subcommands];
    }

    /** Parse a command line below the program's name, then show help or run its command. */
    async execute(words: readonly string[], isJson: boolean): Promise<void> {
        // read help from a leading help word or a help flag before the separator
        const { help } = GLOBAL_OPTIONS;
        const isHelpFlag = (word: string) => word === help.flag || word === help.short;
        const given = words[0] === "help" ? words.slice(1) : words;
        const separator = given.indexOf(SEPARATOR);
        const flags = separator < 0 ? given : given.slice(0, separator);
        const isHelp = words[0] === "help" || flags.some(isHelpFlag);
        const named = [...flags.filter((word) => !isHelpFlag(word)), ...given.slice(flags.length)];

        // walk the words of subcommands to the command they lead to
        const path = ["destack"];
        let command = this.root;
        let index = 0;
        while (CommandTree.hasSubcommands(command) && index < named.length) {
            const name = nth(named, index);
            if (name.startsWith("-")) {
                break;
            }
            // take a word no subcommand matches as an argument of a command that takes one
            const child = await this.child(command, name);
            const hasArguments =
                command.run !== undefined &&
                ((command.arguments?.length ?? 0) > 0 || command.rest !== undefined);
            if (child === undefined && hasArguments) {
                break;
            }
            // refuse it otherwise, with a reason or a suggestion
            else if (child === undefined) {
                const unknown = `unknown command ${[...path, name].join(" ")}`;
                const reason =
                    (await command.unavailable?.(this.context)) ??
                    (await this.suggestion(command, path, name));
                throw CliError.of(
                    "USAGE_INVALID",
                    reason === undefined ? unknown : `${unknown}: ${reason}`,
                );
            }
            path.push(name);
            command = child;
            index++;
        }

        // show help for a command that runs nothing
        const rest = named.slice(index);
        const { run } = command;
        const isShown = isHelp || run === undefined;

        // refuse help as JSON
        if (isShown && isJson) {
            throw CliError.of(
                "USAGE_INVALID",
                `command '${path.join(" ")}' is invalid: its help does not support '--json'`,
            );
        }
        // refuse an unknown subcommand
        else if (
            isShown &&
            CommandTree.hasSubcommands(command) &&
            rest.some((word) => !word.startsWith("-"))
        ) {
            throw CliError.of(
                "USAGE_INVALID",
                `command '${[...path, rest[0]].join(" ")}' is invalid: unknown`,
            );
        }
        // show help without running anything
        else if (isShown) {
            await this.context.terminal.print(await this.help(command, path));
        }
        // refuse JSON from a command that prints none
        else if (isJson && command.isJson !== true) {
            throw CliError.of(
                "USAGE_INVALID",
                `command '${path.join(" ")}' is invalid: does not support '--json'`,
            );
        }
        // run the command with its arguments and options
        else {
            await run({ ...CommandTree.parse(command, rest, path), isJson }, this.context);
        }
    }

    /** Report whether a command has subcommands: named ones, loaded ones or its target's. */
    static hasSubcommands(command: Command): boolean {
        return (
            command.target !== undefined ||
            command.resolve !== undefined ||
            command.commands !== undefined
        );
    }

    /** Read a command's arguments and options, refusing others. */
    static parse(
        command: Command,
        words: readonly string[],
        path: readonly string[],
    ): Omit<CommandCall, "isJson"> {
        // parse the options the command declares, passing on positional arguments
        const declaredOptions: Record<string, ParsedOption> = Object.fromEntries(
            Object.entries(command.options ?? {}).flatMap(
                ([name, option]): [string, ParsedOption][] => [
                    [
                        name,
                        option.type === "strings"
                            ? { type: "string", multiple: true }
                            : { type: option.type },
                    ],
                    ...(option.isNegatable === true
                        ? [
                              [`${NEGATION}${name}`, { type: "boolean" }] satisfies [
                                  string,
                                  ParsedOption,
                              ],
                          ]
                        : []),
                ],
            ),
        );
        CommandTree.requireOptions(declaredOptions, words, path);
        let parsed: {
            readonly values: Readonly<
                Record<string, string | boolean | (string | boolean)[] | undefined>
            >;
            readonly positionals: readonly string[];
        };
        try {
            parsed = parseArgs({
                args: [...words],
                allowPositionals: true,
                strict: true,
                options: declaredOptions,
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw CliError.of(
                "USAGE_INVALID",
                `command '${path.join(" ")}' is invalid: ${message}`,
            );
        }

        // read each positional argument, refusing extra words without a rest argument, and missing ones
        const declared = command.arguments ?? [];
        if (parsed.positionals.length > declared.length && command.rest === undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `usage is invalid: use '${path.join(" ") + CommandTree.usage(command)}'`,
            );
        }
        const values: Record<string, string | undefined> = {};
        for (const [position, argument] of declared.entries()) {
            const value = parsed.positionals[position] ?? argument.default;
            if (value === undefined) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `usage is invalid: use '${path.join(" ") + CommandTree.usage(command)}'`,
                );
            }
            values[argument.name] = value;
        }

        return {
            arguments: values,
            rest: parsed.positionals.slice(declared.length),
            options: CommandTree.#negated(command, CommandTree.#repeated(parsed.values)),
        };
    }

    /** Read each repeated option as its strings, which only string options repeat. */
    static #repeated(
        values: Readonly<Record<string, string | boolean | (string | boolean)[] | undefined>>,
    ): CommandCall["options"] {
        const read: Record<string, CommandOptionValue> = {};
        for (const [name, value] of Object.entries(values)) {
            // keep a single value, and the strings of a repeated one
            read[name] = Array.isArray(value)
                ? value.filter((each): each is string => typeof each === "string")
                : value;
        }

        return read;
    }

    /** Read each negated option as false, refusing one also given a value. */
    static #negated(command: Command, values: CommandCall["options"]): CommandCall["options"] {
        const read: Record<string, CommandOptionValue> = { ...values };
        for (const [name, option] of Object.entries(command.options ?? {})) {
            // take `--no-<name>` as the option's false, once the option has no value besides
            const negated = `${NEGATION}${name}`;
            if (option.isNegatable === true && read[negated] === true) {
                if (read[name] !== undefined) {
                    throw CliError.of(
                        "USAGE_INVALID",
                        `option '--${negated}' is invalid: '--${name}' gives the option a value`,
                    );
                }
                read[name] = false;
            }
            delete read[negated];
        }

        return read;
    }

    /** Refuse an option the command lacks, and a string option whose value starts with a dash. */
    static requireOptions(
        declared: Readonly<Record<string, { readonly type: CommandOption["type"] }>>,
        words: readonly string[],
        path: readonly string[],
    ): void {
        // read the options before the positional separator
        const separator = words.indexOf(SEPARATOR);
        const flags = separator < 0 ? words : words.slice(0, separator);
        const options = [...flags.entries()].filter(
            ([, word]) =>
                word.startsWith("-") && word !== STDIN_VALUE && Number.isNaN(Number(word)),
        );
        for (const [index, word] of options) {
            // refuse an option the command lacks
            const name = word.startsWith("--") ? word.slice(2).split("=")[0] : undefined;
            if (name === undefined || !Object.hasOwn(declared, name)) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `command '${path.join(" ")}' is invalid: does not support '${word.split("=")[0]}'`,
                );
            }
            // refuse a string option whose next word starts with a dash, standard input aside
            else if (
                declared[name]?.type === "string" &&
                !word.includes("=") &&
                flags[index + 1]?.startsWith("-") === true &&
                flags[index + 1] !== STDIN_VALUE
            ) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `option '${word}' is invalid: takes a value, so write '${word}=<value>' when the value starts with a dash`,
                );
            }
        }
    }

    /** Render a command's help: its description, usage, subcommands and options. */
    async help(command: Command, path: readonly string[]): Promise<string> {
        // render the description and usage line
        const { terminal } = this.context;
        const isRun = command.run !== undefined;
        const suffix = CommandTree.hasSubcommands(command)
            ? ` <command>${isRun ? ` | ${path.join(" ")}${CommandTree.usage(command)}` : ""}`
            : CommandTree.usage(command);
        const lines = [command.description, "", `Usage: ${path.join(" ")}${suffix}`, ""];

        // list subcommands in help order, reporting why loaded ones are missing, as help must work offline
        if (CommandTree.hasSubcommands(command)) {
            let children: [string, Command][];
            let missing: string | undefined;
            try {
                children = await this.children(command);
            } catch (error) {
                // list the named ones alone while the machine is stopped, nobody signed in or no space set
                const { MachineError } = await this.context.module(
                    () => import("@destack/machine/error"),
                );
                const isOffline =
                    MachineError.is(error, "MACHINE_UNAVAILABLE") ||
                    CliError.is(error, "SIGN_IN_UNAUTHENTICATED") ||
                    CliError.is(error, "SPACE_REQUIRED");
                if (!isOffline) {
                    throw error;
                }
                children = Object.entries(command.commands ?? {}).filter(
                    ([, child]) => child.isHidden !== true,
                );
                missing = error instanceof Error ? error.message : String(error);
            }
            // list a group with journeys by them, a line each, the names of no journey last
            if (command.journeys === undefined) {
                children.push(...this.lines(command));
                const width = Math.max(0, ...children.map(([name]) => name.length));
                for (const [name, child] of children) {
                    lines.push(`  ${name.padEnd(width + 2)}${child.description}`);
                }
            } else {
                const names = new Set(children.map(([name]) => name));
                const taken = new Set(command.journeys.flatMap((journey) => journey.commands));

                // group the other words by app
                const others = children.filter(([name]) => !taken.has(name));
                const grouped = Map.groupBy(
                    others.flatMap(([name, child]) =>
                        child.group === undefined ? [] : [{ name, group: child.group }],
                    ),
                    ({ group }) => group,
                );

                // sort the groups by title
                const groups = [...grouped].toSorted(([one], [other]) => one.localeCompare(other));
                const journeys = [
                    ...command.journeys,
                    ...groups.map(([title, members]) => ({
                        title,
                        commands: members.map(({ name }) => name),
                    })),
                ];
                const width = Math.max(...journeys.map(({ title }) => title.length));
                for (const { title, commands } of journeys) {
                    // wrap a journey's names under its first, within the help's width
                    const shown = commands.filter((name) => names.has(name));
                    const rows = wrap(shown, HELP_WIDTH - width - JOURNEY_INDENT);
                    for (const [index, row] of rows.entries()) {
                        const head = index === 0 ? title : "";
                        lines.push(`  ${terminal.style("dim", head.padEnd(width))}  ${row}`);
                    }
                }
            }
            if (missing !== undefined) {
                lines.push("", `  More commands load once the machine answers: ${missing}`);
            }
            lines.push("");
        }

        // list the options of the command that runs, padded to the widest beside the least width
        const shown = Object.entries(command.options ?? {})
            .filter(([, option]) => option.isHidden !== true)
            .map(([name, option]): [string, string] => {
                // write a valued option's argument, a repeated one's with an ellipsis
                const argument = `<${option.argument ?? "value"}>`;
                const value =
                    option.type === "string"
                        ? ` ${argument}`
                        : option.type === "strings"
                          ? ` ${argument}...`
                          : "";
                const negation = option.isNegatable === true ? "[no-]" : "";

                return [`    --${negation}${name}${value}`, option.description];
            });
        const { help, json } = GLOBAL_OPTIONS;
        const globals: GlobalOption[] = [help, ...(command.isJson === true ? [json] : [])];
        const options: [string, string][] = [
            ...globals.map((option): [string, string] => [
                "short" in option ? `${option.short}, ${option.flag}` : `    ${option.flag}`,
                option.description,
            ]),
            ...shown,
        ];
        const width = Math.min(
            OPTION_MAX_WIDTH,
            Math.max(OPTION_WIDTH, ...options.map(([label]) => label.length + OPTION_GAP)),
        );
        for (const [label, description] of options) {
            // put a label wider than the column on its own line, its description below at the column
            if (label.length + OPTION_GAP > width) {
                lines.push(`  ${label}`, `  ${" ".repeat(width)}${description}`);
            }
            // put a label beside its description
            else {
                lines.push(`  ${label.padEnd(width)}${description}`);
            }
        }

        return lines.join("\n");
    }

    /** Render a command's positional arguments, bracketing optional ones. */
    static usage(command: Command): string {
        // name each positional argument, then the rest
        const positional = (command.arguments ?? []).map((argument) => {
            const placeholder = argument.usage ?? argument.name;

            return argument.default === undefined ? ` <${placeholder}>` : ` [${placeholder}]`;
        });
        const rest =
            command.rest === undefined ? "" : ` [${command.rest.usage ?? command.rest.name}...]`;

        return positional.join("") + rest;
    }
}

/** Join names with two spaces into lines no wider than a width, a longer name on a line alone. */
function wrap(names: readonly string[], width: number): string[] {
    const rows: string[] = [];
    for (const name of names) {
        // start a line with a name that does not fit the last
        const last = rows.at(-1);
        if (last === undefined || last.length + name.length + 2 > width) {
            rows.push(name);
        } else {
            rows[rows.length - 1] = `${last}  ${name}`;
        }
    }

    return rows;
}

/** JSON input read from `--input`: one object, a JSON array, or NDJSON lines. */
export type JsonInput =
    | { readonly kind: "single"; readonly item: JsonObject }
    | { readonly kind: "array"; readonly items: readonly JsonObject[] }
    | { readonly kind: "stream"; readonly items: readonly JsonObject[] };

/** Read the raw text of an option from stdin, a file, or the option value itself. */
async function readOptionText(
    given: string,
    option: string,
    environment: Environment<"files">,
    terminal: Terminal,
): Promise<string> {
    // read standard input, or the file after the prefix
    const isFile = given.startsWith(FILE_PREFIX);
    if (isFile || given === STDIN_VALUE) {
        const path = isFile ? given.slice(FILE_PREFIX.length) : given;

        return await CommandOption.file(path, option, environment, terminal);
    }

    return given;
}

/** Require a parsed JSON value to be a plain JSON object. */
function requireJsonObject(value: unknown, option: string, position?: string): JsonObject {
    const fields = schema.jsonObject().safeParse(value);
    if (!fields.success) {
        const message =
            position === undefined
                ? `option '--${option}' is invalid: must be a JSON object`
                : `option '--${option}' ${position} is invalid: must be a JSON object`;
        throw CliError.of("USAGE_INVALID", message);
    }

    return fields.data;
}

/** The values of command options, read by their option. */
export const CommandOption = {
    /** Read an option's JSON object inline, from stdin or from a file, none when absent. */
    async json(
        value: CommandOptionValue,
        option: string,
        environment: Environment<"files">,
        terminal: Terminal,
    ): Promise<JsonObject> {
        // read an absent option as no fields
        const given = CommandOption.string(value, option);
        if (given === undefined) {
            return {};
        }

        return CommandOption.object(
            await readOptionText(given, option, environment, terminal),
            option,
        );
    },

    /** Parse an option's text as one JSON object. */
    object(text: string, option: string): JsonObject {
        // refuse text that is no JSON
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw CliError.of(
                "USAGE_INVALID",
                `option '--${option}' is invalid: must be a JSON object ('${reason}')`,
            );
        }

        return requireJsonObject(parsed, option);
    },

    /** Read one JSON object, a JSON array of objects, or NDJSON lines from an option. */
    async jsonInput(
        value: CommandOptionValue,
        option: string,
        environment: Environment<"files">,
        terminal: Terminal,
    ): Promise<JsonInput> {
        // read an absent option as one empty object
        const given = CommandOption.string(value, option);
        if (given === undefined) {
            return { kind: "single", item: {} };
        }
        const text = (await readOptionText(given, option, environment, terminal)).trim();
        if (text === "") {
            return { kind: "stream", items: [] };
        }

        // parse as one JSON object or a JSON array of objects first
        let parsed: unknown;
        let parseError: unknown;
        let isParsed = false;
        try {
            parsed = JSON.parse(text);
            isParsed = true;
        } catch (error) {
            parseError = error;
        }
        if (isParsed) {
            if (Array.isArray(parsed)) {
                const items = parsed.map((entry, index) =>
                    requireJsonObject(entry, option, `item ${index}`),
                );

                return { kind: "array", items };
            }

            return {
                kind: "single",
                item: requireJsonObject(parsed, option),
            };
        }

        // fall back to newline-delimited JSON when multiple lines were supplied
        const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
        if (lines.length <= 1) {
            const reason = parseError instanceof Error ? parseError.message : String(parseError);
            throw CliError.of(
                "USAGE_INVALID",
                `option '--${option}' is invalid: must be a JSON object ('${reason}')`,
            );
        }
        const items = lines.map((line, index) => {
            // parse each NDJSON line as a JSON object
            let lineValue: unknown;
            try {
                lineValue = JSON.parse(line);
            } catch (lineError) {
                const reason = lineError instanceof Error ? lineError.message : String(lineError);
                throw CliError.of(
                    "USAGE_INVALID",
                    `option '--${option}' line ${index + 1} is invalid: must be a JSON object ('${reason}')`,
                );
            }

            return requireJsonObject(lineValue, option, `line ${index + 1}`);
        });

        return { kind: "stream", items };
    },

    /** Read the text of the file at an option's path, - for standard input. */
    async file(
        path: string,
        option: string,
        environment: Environment<"files">,
        terminal: Terminal,
    ): Promise<string> {
        // read standard input
        if (path === STDIN_VALUE) {
            return await terminal.prompt.rest();
        }

        // read the file, refusing one that does not exist
        return await environment.files.readTextFile(path).catch((error: unknown) => {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `option '--${option}' file '${path}' is invalid: does not exist`,
                );
            }
            throw error;
        });
    },

    /** Read an option's text as a positive whole number, absent when not given. */
    count(value: CommandOptionValue, option: string): number | undefined {
        // read the number, refusing other text
        const text = CommandOption.string(value, option);
        if (text === undefined) {
            return undefined;
        }
        const count = Number(text);
        if (!Number.isSafeInteger(count) || count < 1) {
            throw CliError.of(
                "USAGE_INVALID",
                `option '--${option}' is invalid: takes a positive whole number`,
            );
        }

        return count;
    },

    /** Read a string option, absent when not given, refusing a flag without its value. */
    string(value: CommandOptionValue, option: string): string | undefined {
        // refuse a flag without its value, and a value given more than once
        if (typeof value === "boolean") {
            throw CliError.of("USAGE_INVALID", `option '--${option}' is invalid: takes a value`);
        }
        if (typeof value === "object") {
            throw CliError.of("USAGE_INVALID", `option '--${option}' is invalid: takes one value`);
        }

        return value;
    },

    /** Read a repeated string option's values, none when not given. */
    strings(value: CommandOptionValue, option: string): readonly string[] {
        // refuse anything but the strings of a repeated option
        if (value === undefined) {
            return [];
        }
        if (typeof value !== "object") {
            throw CliError.of("USAGE_INVALID", `option '--${option}' is invalid: takes values`);
        }

        return value;
    },
};

/** Count the insertions, deletions and substitutions between two words, as Levenshtein does. */
function distance(left: string, right: string): number {
    // fill the edit table one row at a time
    let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let row = 0; row < left.length; row++) {
        const current = [row + 1];
        for (let column = 0; column < right.length; column++) {
            const cost = left[row] === right[column] ? 0 : 1;
            const substitution = nth(previous, column) + cost;
            const insertion = nth(current, column) + 1;
            const deletion = nth(previous, column + 1) + 1;
            current.push(Math.min(substitution, insertion, deletion));
        }
        previous = current;
    }

    return nth(previous, right.length);
}
