import { type Environment, FileSystemError } from "@destack/environment";
import { parseArgs } from "node:util";
import { type JsonObject, nth, schema } from "@destack/schema";

import { GAP, INDENT, type Terminal } from "../terminal/index.ts";
import type { CommandContext } from "./context.ts";
import { CliError } from "../error/index.ts";
import { CommandFailure } from "./failure.ts";

/** The options every command line reads before its command's. */
export const GLOBAL_OPTIONS = {
    help: { flag: "--help", short: "-h", description: "Show help" },
    json: { flag: "--json", description: "Print JSON" },
    space: { flag: "--space", example: "@florian/home" },
    version: { flag: "--version", short: "-V", description: "Show the version" },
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

/** The most edits between a mistyped word and a command it suggests. */
const SUGGESTION_DISTANCE = 2;

/** An option every command line takes: its flag, its short flag and its line in help. */
interface GlobalOption {
    /** The long flag, such as --json. */
    readonly flag: string;
    /** The short flag, such as -h, absent for none. */
    readonly short?: string;
    /** What the option does, absent where its flag says it. */
    readonly description?: string;
    /** A value it takes, absent for a flag without one. */
    readonly example?: string;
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
    /** Refuse a command line that lacks what `resolve` needs, such as a sign-in. */
    readonly unavailable?: (context: CommandContext) => Promise<void>;
    /** Find the command to run for an unknown word, such as "destack install tasks". */
    readonly alternative?: (word: string, context: CommandContext) => Promise<string | undefined>;
    /** The value leading to a subcommand of any value, such as an object's id. */
    readonly target?: CommandTarget;
    /** The groups help lists the subcommands in, absent for one list. */
    readonly groups?: readonly CommandGroup[];
    /** The package whose main objects it lists, absent to leave it out of the start page. */
    readonly package?: CommandPackage;
    /** Whether the start page shows it to a person signed in or signed out, absent for both. */
    readonly isSignedIn?: boolean;
    /** The block of help that lists it, absent for the last. */
    readonly section?: CommandSection;
    /** Whether only a program calls it, which leaves it out of a person's help. */
    readonly isProgrammatic?: boolean;
    /** Whether help and completion leave the command out. */
    readonly isHidden?: boolean;
    /** Load the command when it runs, importing its module through the context. */
    readonly load?: (context: CommandContext) => Promise<CommandBody>;
}

/** A command without its description, which its parent declares. */
export type CommandBody = Omit<Command, "description">;

/** The blocks of a command's help before the rest: its main subcommands, and what it attaches. */
export const COMMAND_SECTIONS = ["main", "attached"] as const;

/** A block of a command's help before the rest. */
export type CommandSection = (typeof COMMAND_SECTIONS)[number];

/** A package as the start page lists it. */
export interface CommandPackage {
    /** The name. */
    readonly name: string;
    /** Its main objects, empty where its package describes none. */
    readonly description: string;
}

/** A group of a command's help: its title and the subcommands in it. */
export interface CommandGroup {
    /** The group's title, such as Development, absent for the space the command line acts in. */
    readonly title?: string;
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
    readonly complete?: (context: CommandContext, start: string) => Promise<readonly string[]>;
}

/** A positional argument of a command. */
export interface CommandArgument {
    /** The argument's name in the call, and in help without a usage. */
    readonly name: string;
    /** The argument's placeholder in help, such as link|id. */
    readonly usage?: string;
    /** The value of an omitted argument, absent for a required one. */
    readonly default?: string;
    /** The command that lists its values, absent for none. */
    readonly list?: string;
    /** List the values completion offers. */
    readonly complete?: (context: CommandContext, start: string) => Promise<readonly string[]>;
    /** Whether the argument is a directory the shell completes. */
    readonly isDirectory?: boolean;
}

/** An option's parsed value: a flag, a string, the strings of a repeated option, or absent. */
export type CommandOptionValue = string | boolean | readonly string[] | undefined;

/** One named option of a command. */
export interface CommandOption {
    /** The option's value type: a flag, a string, or a string given any number of times. */
    readonly type: "boolean" | "string" | "strings";
    /** What the option does, absent where its name says it. */
    readonly description?: string;
    /** A value it takes, absent for a flag without one. */
    readonly example?: string;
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

    /** Find the command an unknown word may mean, the nearest one within a few edits. */
    async suggestion(command: Command, word: string): Promise<string | undefined> {
        // compare every command it could be
        const words = [
            ...Object.keys(command.commands ?? {}),
            ...((await command.names?.(this.context)) ?? []),
        ];

        return nearest(word, words);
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
            .filter(
                ([, subcommand]) =>
                    subcommand.isHidden !== true &&
                    !(subcommand.isProgrammatic === true && this.context.terminal.isTerminal),
            )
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
            // refuse it otherwise, with the command it may mean
            else if (child === undefined) {
                await command.unavailable?.(this.context);
                const near = await this.suggestion(command, name);
                const alternative =
                    near === undefined && this.context.terminal.isTerminal
                        ? await command.alternative?.(name, this.context)
                        : undefined;
                const fallback = alternative ?? [...path, "--help"].join(" ");
                const typed = [...path, name].join(" ");
                const suggested = [...path, near].join(" ");
                throw CliError.of("COMMAND_NOT_FOUND", `command '${typed}' not found`, {
                    data: {
                        command: [...path.slice(1), name].join(" "),
                        next: near === undefined ? fallback : suggested,
                    },
                });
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
        const typed = path.join(" ");
        const help = { data: { next: `${typed} --help` } };
        const extra = parsed.positionals[declared.length];
        if (extra !== undefined && command.rest === undefined) {
            throw CliError.of(
                "ARGUMENT_INVALID",
                `command '${typed}' is invalid: unknown argument '${extra}'`,
                help,
            );
        }
        const values: Record<string, string | undefined> = {};
        for (const [position, argument] of declared.entries()) {
            const value = parsed.positionals[position] ?? argument.default;
            if (value === undefined) {
                throw CliError.of(
                    "ARGUMENT_INVALID",
                    `command '${typed}' is invalid: missing '${argument.usage ?? argument.name}'`,
                    argument.list === undefined ? help : { data: { next: argument.list } },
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
            // refuse an option the command lacks, with the one it may mean
            const name = word.startsWith("--") ? word.slice(2).split("=")[0] : undefined;
            if (name === undefined || !Object.hasOwn(declared, name)) {
                const typed = path.join(" ");
                const option = word.split("=")[0];
                const near = name === undefined ? undefined : nearest(name, Object.keys(declared));
                throw CliError.of(
                    "USAGE_INVALID",
                    near === undefined
                        ? `command '${typed}' is invalid: does not support '${option}'`
                        : `command '${typed}' is invalid: does not support '${option}', so use '--${near}'`,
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

    /** Render a command's help: what it does, its subcommands and its options. */
    async help(command: Command, path: readonly string[]): Promise<string> {
        // head it by the command as it is typed
        const { terminal } = this.context;
        const words = path.slice(1);
        const isRoot = words.length === 0;
        const name = terminal.style("bold", isRoot ? command.description : words.join(" "));
        const { version } = import.meta.destack.package;
        const detail = isRoot ? `${version}${GAP}${await this.#standing()}` : command.description;
        const usage = isRoot ? "" : CommandTree.usage(command);
        const head = `${name}${usage}${GAP}${terminal.style("dim", detail)}`;

        // list the subcommands, the start page's by group
        const listed = CommandTree.hasSubcommands(command)
            ? await this.#listed(command)
            : { children: [], missing: undefined };
        const { children, missing } = listed;
        const commands =
            command.groups === undefined
                ? this.#rows(children)
                : await this.#start(command.groups, children);

        // tell what to do for the ones that are missing, which the head does for a sign-in
        const isKnown = missing === undefined || CliError.is(missing, "SIGN_IN_UNAUTHENTICATED");
        const remedy = isKnown ? undefined : new CommandFailure(missing);
        const told = remedy === undefined ? [] : [remedy.draw(terminal)];

        // list the options
        const options = isRoot ? [] : this.#options(command);

        return [[`${INDENT}${head}`], commands, options, told.flat()]
            .filter((block) => block.length > 0)
            .map((block) => block.join("\n"))
            .join("\n\n");
    }

    /** List a command's subcommands, the named ones alone where the others cannot load. */
    async #listed(command: Command): Promise<{
        readonly children: readonly [string, Command][];
        readonly missing: unknown;
    }> {
        try {
            return {
                children: [...(await this.children(command)), ...this.lines(command)],
                missing: undefined,
            };
        } catch (error) {
            // fail anything but a stopped machine, a signed-out person and a missing space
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
            const named = Object.entries(command.commands ?? {}).filter(
                ([, child]) => child.isHidden !== true,
            );

            return { children: named, missing: error };
        }
    }

    /** Draw the start page's groups under their titles, the space's apps in its own. */
    async #start(
        groups: readonly CommandGroup[],
        children: readonly [string, Command][],
    ): Promise<string[]> {
        // list the main command of each app
        const apps = children.flatMap(([name, { package: listed, description }]) =>
            listed === undefined
                ? []
                : [[name, listed.description.replace(/\.$/u, "") || description] as const],
        );

        // put the account first for a person signed out, and leave out the space without one
        const { terminal } = this.context;
        const isSignedIn = (await this.context.login()) !== undefined;
        const space = await this.context.space();
        const address = space === undefined ? undefined : await this.context.spaceAddress(space);
        const ordered = (isSignedIn ? groups : groups.toReversed()).filter(
            ({ title }) => title !== undefined || (isSignedIn && address !== undefined),
        );

        // take each group's commands in order, the space's apps before its own
        const byName = new Map(children);
        const drawn = ordered.map(({ title, commands }) => {
            const own = commands.flatMap((name): (readonly [string, string])[] => {
                const child = byName.get(name);

                return child === undefined || (child.isSignedIn ?? isSignedIn) !== isSignedIn
                    ? []
                    : [[name, child.description]];
            });
            const rows = title === undefined ? [...apps, ...own] : own;

            return { title: title ?? address ?? "", rows };
        });

        // draw each group's commands below its title
        const width = Math.max(...drawn.flatMap(({ rows }) => rows.map(([name]) => name.length)));

        return drawn
            .map(({ title, rows }) =>
                [
                    `${INDENT}${title}`,
                    ...rows.map(([name, description]) => {
                        const word = terminal.style("bold", name.padEnd(width));

                        return `${INDENT}${word}${GAP}${terminal.style("dim", description)}`;
                    }),
                ].join("\n"),
            )
            .join("\n\n")
            .split("\n");
    }

    /** Write who the terminal acts as, and in which space. */
    async #standing(): Promise<string> {
        // read the login, then the space
        const login = await this.context.login();
        const space = login === undefined ? undefined : await this.context.space();
        if (login === undefined) {
            return "Not signed in";
        }
        const { name } = login;

        return space === undefined ? name : `${name} in ${await this.context.spaceAddress(space)}`;
    }

    /** Draw a line per command: its words, then what it does. */
    #rows(children: readonly [string, Command][]): string[] {
        // split them by the block that lists them
        const { terminal } = this.context;
        const width = Math.max(0, ...children.map(([name]) => name.length));
        const blocks = [...COMMAND_SECTIONS, undefined].map((section) =>
            children.filter(([, child]) => child.section === section),
        );

        // write each below the last, apart by a line
        return blocks
            .filter((block) => block.length > 0)
            .flatMap((block, index) => [
                ...(index === 0 ? [] : [""]),
                ...block.map(
                    ([name, { description }]) =>
                        `${INDENT}${terminal.style("bold", name.padEnd(width))}${GAP}${terminal.style("dim", description)}`,
                ),
            ]);
    }

    /** Draw a line per option: its flag with a value it takes, then what it does. */
    #options(command: Command): string[] {
        // list the command's own options, then those of every command
        const { terminal } = this.context;
        const { help, json } = GLOBAL_OPTIONS;
        const own = Object.entries(command.options ?? {})
            .filter(([, option]) => option.isHidden !== true)
            .map(([name, { isNegatable, example, description }]) => ({
                flag: `--${isNegatable === true ? `[${NEGATION}]` : ""}${name}`,
                example,
                description,
            }));
        const globals: readonly GlobalOption[] =
            command.run === undefined ? [] : command.isJson === true ? [json, help] : [help];
        const options = [...own, ...globals];

        // align what they do
        const width = Math.max(
            0,
            ...options.map(({ flag, example }) => valued(flag, example).length),
        );

        return options.map(({ flag, example, description }) => {
            const value = valued(flag, example).slice(flag.length);
            const label =
                description === undefined
                    ? ""
                    : `${" ".repeat(width - flag.length - value.length)}${GAP}${terminal.style("dim", description)}`;

            return `${INDENT}${terminal.style("bold", flag)}${value}${label}`;
        });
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

/** Write a flag with a value it takes. */
function valued(flag: string, example: string | undefined): string {
    return example === undefined ? flag : `${flag} ${example}`;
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

/** Find the word that another one may mean: one it begins, else the nearest within a few edits. */
function nearest(word: string, words: readonly string[]): string | undefined {
    // take the shortest word that goes on after a dash
    const [longer] = words
        .filter((each) => each.startsWith(`${word}-`))
        .toSorted((one, other) => one.length - other.length);
    if (longer !== undefined) {
        return longer;
    }

    // take the one with the fewest edits
    const bound = Math.min(SUGGESTION_DISTANCE, Math.floor(word.length / 2));
    const near = words
        .map((each) => ({ each, edits: distance(each, word) }))
        .filter(({ edits }) => edits <= bound)
        .toSorted((one, other) => one.edits - other.edits);

    return near[0]?.each;
}

/** Count the edits between two words: a substitution as two, a swap of neighbors as one. */
function distance(left: string, right: string): number {
    // fill the edit table one row at a time
    let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    let earlier = previous;
    for (let row = 0; row < left.length; row++) {
        const current = [row + 1];
        for (let column = 0; column < right.length; column++) {
            const cost = left[row] === right[column] ? 0 : 2;
            const substitution = nth(previous, column) + cost;
            const insertion = nth(current, column) + 1;
            const deletion = nth(previous, column + 1) + 1;
            const isSwap =
                row > 0 &&
                column > 0 &&
                left[row] === right[column - 1] &&
                left[row - 1] === right[column];
            const swap = isSwap ? nth(earlier, column - 1) + 1 : Infinity;
            current.push(Math.min(substitution, insertion, deletion, swap));
        }
        earlier = previous;
        previous = current;
    }

    return nth(previous, right.length);
}
