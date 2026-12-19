import { type JsonValue, present, schema, toJsonSchema, Identifier } from "@destack/schema";
import { type Setting, SettingResolution, type SettingSource } from "@destack/setting";
import {
    deviceSetting,
    type DeviceSettingValue,
    setting,
    type SettingValue,
} from "@destack/setting/object";
import { Table } from "@destack/db";
import {
    type Command,
    type CommandCall,
    CommandOption,
    type CommandBody,
} from "../command/command.ts";

import type { CommandContext } from "../command/context.ts";
import type { Terminal } from "../terminal/index.ts";

import type { DiscoveryType } from "./type.ts";
import { CliError } from "../error/index.ts";

/** The scopes of `--scope`. */
const SCOPES = ["account", "space", "device"] as const;

/** The option with the scope of a value. */
const SCOPE_OPTION = {
    scope: {
        type: "string",
        description: "Where the value is placed: account, space or device",
        argument: "scope",
        choices: SCOPES,
    },
} as const;

/** A scope of setting values: the person's account, the space, or this device. */
class SettingScope {
    /** The scope's name, as --scope takes it. */
    readonly name: (typeof SCOPES)[number];

    /** Take a scope by its name. */
    constructor(name: (typeof SCOPES)[number]) {
        this.name = name;
    }

    /** Read the scope of --scope, refusing a command line without one. */
    static read(options: CommandCall["options"]): SettingScope {
        // require one of the scopes
        const named = CommandOption.string(options["scope"], "scope");
        const name = SCOPES.find((candidate) => candidate === named);
        if (name === undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `--scope is invalid: set it to one of '${SCOPES.join(", ")}'`,
            );
        }

        return new SettingScope(name);
    }

    /** Find the settings noun storing the scope's values: the universe's or the space's. */
    async noun(context: CommandContext): Promise<DiscoveryType> {
        // refuse the device, whose values are its local objects
        if (this.name === "device") {
            throw CliError.of(
                "USAGE_INVALID",
                "scope 'device' is invalid: device settings are this computer's local objects",
            );
        }

        // take the settings of the space's store for a space, else the universe's
        const store = this.name === "space" ? "space" : "universe";
        const { packageId, type } = setting.typeReference;
        const found = (await context.discovery()).entries.find(
            (noun) =>
                noun.store === store &&
                noun.entry.packageId === packageId &&
                noun.entry.type === type,
        );
        if (found === undefined) {
            throw CliError.of(
                "SPACE_REQUIRED",
                `space is required: missing settings here, so pick a space with --space`,
            );
        }

        return found.open(context);
    }

    /** Read the value of a setting at the scope, without overrides. */
    async current(
        context: CommandContext,
        declared: Setting,
    ): Promise<SettingValue | DeviceSettingValue | undefined> {
        // read the device's value
        if (this.name === "device") {
            await using stack = new AsyncDisposableStack();
            const settings = await context.objects({ deviceSetting }, stack);
            const [row] = await settings.deviceSetting.findMany({ where: declared.reference });

            return row;
        }

        // list the scope's values, refusing two values of one setting
        const remote = await (await this.noun(context)).client(context);
        const unscoped = { package: { isNull: true }, space: { isNull: true } };
        const where = { ...declared.reference, ...unscoped, installation: { isNull: true } };
        const [only, other] = await remote.list(setting, { where, limit: 2 });
        if (other !== undefined) {
            throw CliError.of(
                "SETTING_BROKEN",
                `setting '${declared.name}' has two values at one scope`,
            );
        }

        return only === undefined ? undefined : Table.parse(setting.table, only);
    }

    /** Set a value in the setting's edition, replacing the one before. */
    async set(context: CommandContext, declared: Setting, value: JsonValue): Promise<void> {
        // refuse a device value of a setting the device does not store
        if (this.name === "device" && !declared.isDeviceStored()) {
            throw CliError.of(
                "USAGE_INVALID",
                `'${declared.name}' is invalid: does not accept a device value`,
            );
        }
        // write the device's value
        else if (this.name === "device") {
            await using stack = new AsyncDisposableStack();
            const settings = await context.objects({ deviceSetting }, stack);
            await settings.deviceSetting.set(declared.deviceWrite(value));
        }
        // write the scope's value
        else {
            const remote = await (await this.noun(context)).client(context);
            await remote.run(setting, "set", declared.write(value, {}));
        }
    }

    /** Remove the value, which leaves the default. */
    async reset(context: CommandContext, declared: Setting): Promise<void> {
        // read the value to remove, none for a default
        const current = await this.current(context, declared);
        if (current === undefined) {
            return;
        }

        // remove the device's value, else the scope's
        if (this.name === "device") {
            await using stack = new AsyncDisposableStack();
            const settings = await context.objects({ deviceSetting }, stack);
            await settings.deviceSetting.delete({ id: current.id });
        } else {
            const remote = await (await this.noun(context)).client(context);
            await remote.run(setting, "delete", { id: current.id, revision: current.revision });
        }
    }
}

/** A setting the command line takes by its name. */
class SettingLine {
    /** The setting's name. */
    readonly name: string;

    /** Take a setting by its name. */
    constructor(name: string) {
        this.name = name;
    }

    /** Build the commands of the setting: get by default, set and reset. */
    command(): Command {
        return {
            ...this.get(),
            commands: { get: this.get(), set: this.set(), reset: this.reset() },
        };
    }

    /** Build the command showing the effective value and its sources, or the value at --scope. */
    get(): Command {
        const { name } = this;

        return {
            description: `Show the value of ${name}, where it comes from, or its value at --scope`,
            options: SCOPE_OPTION,
            isJson: true,
            async run({ options, isJson: json }, context) {
                // show the effective value and its sources without --scope
                const declared = await context.setting(name);
                if (options["scope"] === undefined) {
                    const isSpace = declared.definition.scope === "space";
                    const space = isSpace ? (await context.locate()).placement.space : undefined;
                    const resolved = await (await context.device()).resolve(declared, space);
                    const resolution = SettingResolution.parse(resolved);
                    await SettingLine.resolution(resolution, json, context.terminal);
                }
                // show the value at the scope, else the default
                else {
                    const scope = SettingScope.read(options);
                    const current = await scope.current(context, declared);
                    await SettingLine.show(declared, scope, current, json, context.terminal);
                }
            },
        };
    }

    /** Build the command that sets a value at a scope. */
    set(): Command {
        const { name } = this;

        return {
            description: `Set the value of ${name}`,
            arguments: [
                {
                    name: "value",
                    // offer the values an enumerated or boolean setting accepts
                    complete: async (context) => SettingLine.offered(await context.setting(name)),
                },
            ],
            options: SCOPE_OPTION,
            isJson: true,
            async run({ arguments: { value: text }, options, isJson: json }, context) {
                // read the value by the declared schema
                const scope = SettingScope.read(options);
                const declared = await context.setting(name);
                const value = SettingLine.parse(declared, present(text, "the value argument"));

                // replace the value at the scope, or set the first there
                await scope.set(context, declared, value);
                await SettingLine.show(declared, scope, { value }, json, context.terminal);
            },
        };
    }

    /** Build the command removing the value at a scope, which leaves the default. */
    reset(): Command {
        const { name } = this;

        return {
            description: `Reset ${name} to its default`,
            options: SCOPE_OPTION,
            isJson: true,
            async run({ options, isJson: json }, context) {
                // remove the value at the scope
                const scope = SettingScope.read(options);
                const declared = await context.setting(name);
                await scope.reset(context, declared);
                await SettingLine.show(declared, scope, undefined, json, context.terminal);
            },
        };
    }

    /** List the values a setting offers on a command line: an enumeration's, or a boolean's. */
    static offered(declared: Setting): string[] {
        // read the schema's enumeration or type as JSON Schema writes them
        const written = schema
            .looseObject({
                enum: schema.array(schema.json()).exactOptional(),
                type: schema.json().exactOptional(),
            })
            .parse(toJsonSchema(declared.definition.schema));
        const values = written.enum ?? (written.type === "boolean" ? [true, false] : []);

        return values.map((value) => (typeof value === "string" ? value : JSON.stringify(value)));
    }

    /** Read a value's text as JSON when the setting's schema accepts that, else as text. */
    static parse(declared: Setting, text: string): JsonValue {
        // read the text as JSON, else take it as text
        let candidates: JsonValue[];
        try {
            candidates = [schema.json().parse(JSON.parse(text)), text];
        } catch {
            candidates = [text];
        }

        // take the first reading the schema accepts
        const accepted = candidates.find(
            (candidate) => declared.definition.schema.safeParse(candidate).success,
        );
        if (accepted === undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `value '${text}' is invalid: rejected by '${declared.name}'`,
            );
        }

        return accepted;
    }

    /** Print an effective value, with its sources on a terminal. */
    static async resolution(
        resolution: SettingResolution,
        json: boolean,
        terminal: Terminal,
    ): Promise<void> {
        // print the resolution as JSON
        const { value, sources, overridden } = resolution;
        const text = typeof value === "string" ? value : JSON.stringify(value);
        if (json) {
            await terminal.print(JSON.stringify(resolution));
        }
        // print the value with where it comes from on a terminal
        else if (terminal.isTerminal) {
            const lines = [
                text,
                ...sources.map((source) => `  from  ${SettingLine.origin(source)}`),
                ...overridden.toReversed().map((source) => `  over  ${SettingLine.origin(source)}`),
            ];
            await terminal.print(lines.join("\n"));
        }
        // print the bare value for a program
        else {
            await terminal.print(text);
        }
    }

    /** Name where a setting's value comes from: the default, the device, or a scope. */
    static origin(source: SettingSource): string {
        // show the default
        if (source.kind === "default") {
            return "default";
        }
        // show the device
        else if (source.kind === "device") {
            return "device";
        }
        // show a value the declaration rejects by where it is placed
        else if (source.kind === "invalid") {
            return `${SettingLine.origin(source.source)} (invalid, skipped)`;
        }
        // show a placed value by its scope and overrides
        else {
            const kind = Identifier.prefix(schema.anyIdentifier().parse(source.scope));
            const overrides = [source.package, source.space, source.installation].filter(
                (override) => override !== undefined,
            );

            return [kind, ...overrides].join(" ");
        }
    }

    /** Print a setting's value at a scope, the default when the scope has none. */
    static async show(
        declared: Setting,
        scope: SettingScope,
        current: { readonly value: JsonValue } | undefined,
        json: boolean,
        terminal: Terminal,
    ): Promise<void> {
        // show the placed value, else the default
        const { definition } = declared;
        const isDefaulted = "default" in definition;
        const state = current !== undefined ? "set" : isDefaulted ? "default" : "unset";
        const shown = {
            package: declared.package.name,
            name: declared.name,
            scope: scope.name,
            value:
                current !== undefined
                    ? current.value
                    : isDefaulted
                      ? schema.json().parse(definition.default)
                      : null,
            state,
        };

        // print JSON, else the value with its state
        const text = typeof shown.value === "string" ? shown.value : JSON.stringify(shown.value);
        const marks = { set: text, default: `${text} (default)`, unset: "(unset)" };
        await terminal.print(json ? JSON.stringify(shown) : marks[state]);
    }
}

/** Build the commands of a setting by name. */
export const settingCommand: CommandBody = {
    commands: {},
    target: {
        name: "name",
        complete: async (context) => (await context.settings()).map((declared) => declared.name),
        command: (name) => new SettingLine(name).command(),
    },
};
