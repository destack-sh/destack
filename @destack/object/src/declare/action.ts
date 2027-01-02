import type { IconName } from "@destack/icon";
import type { Moment } from "@destack/db";
import type { Localization, Message, Shortcut } from "@destack/locale";
import {
    DeclarationName,
    ModuleMetadata,
    type PackageVersion,
    PackageError,
} from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { type JsonObject, type JsonValue, mapValues, present } from "@destack/schema";
import type { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { Casing } from "../object/name.ts";
import { type MethodMessage, TITLE_MESSAGES } from "../method/message.ts";
import type { ObjectType } from "../object/object.ts";
import type { Choice } from "../presentation/choice.ts";
import { ActionCall } from "./call.ts";
import type { ActionContext } from "./template.ts";
import type { ActionDescription } from "./description.ts";
import { ActionInput } from "./input.ts";
import { ActionFocus, type ActionKeybindingDefinition, Keybinding } from "./keybinding.ts";
import {
    type ActionInputDefinition,
    type ActionInputs,
    type ActionTemplate,
    PlaceKey,
    ObjectInput,
    Variable,
    type ValuesOf,
    type VariablesOf,
} from "./variable.ts";

/** The declared inputs of an action, as a type only. */
declare const INPUTS: unique symbol;

/** An action as its package defines it: an operation calling a method, or one a view handles. */
export interface ActionDefinition<
    Inputs extends ActionInputs = ActionInputs,
    Keys extends string = Shortcut,
    Mac extends string = Keys,
> {
    /** The name, unique among the package's actions. */
    readonly name: string;
    /** The title in menus, the command palette and the command line. */
    readonly title: Message;
    /** The icon beside the title in menus, toolbars and the command palette. */
    readonly icon: IconName;
    /** One sentence on what the action does, which tooltips and the command palette show. */
    readonly description?: Message;
    /** The sentence for an action with its inputs, such as a confirmation, its title by default. */
    readonly summary?: Message<keyof Inputs & string>;
    /** The group the command palette shows the title under, such as `Git` in `Git: Commit`. */
    readonly category?: Message;
    /** The further words a search finds the action by. */
    readonly keywords?: Message;
    /** The key combinations that run it until a person chooses others, with any input values. */
    readonly keybinding?: ActionKeybindingDefinition<Keys, Mac, Partial<ValuesOf<Inputs>>>;
    /** Where focus may be for the keys to run it, outside form fields by default. */
    readonly focus?: ActionFocus;
    /** Whether undo cannot take it back, which menus mark, a method's own by default. */
    readonly isDestructive?: boolean;
    /** Whether it takes what it runs on out of view, as its call or a destructive one does. */
    readonly isRemoval?: boolean;
    /** Whether a person runs it for several choices in a row, its list staying open. */
    readonly isRepeated?: boolean;
    /** The inputs, by name, none by default. */
    readonly input?: Inputs;
    /** The method it calls, reading its inputs, absent for an action the open view handles. */
    readonly call?: (variables: VariablesOf<Inputs>) => ActionTemplate;
    /** The action whose permission it requires, such as the creation that its view leads to. */
    readonly requires?: Action;
}

/** Where an action comes from: a property of a type, the app that writes it, or the engine. */
export type ActionOrigin = "property" | "app" | "engine";

/** How many of the main actions to list. */
export interface MainActionsOptions {
    /** The most setters of properties, none by default. */
    readonly setters?: number;
}

/** An operation people invoke from menus, the command palette, keys or a notification. */
export class Action<Inputs extends ActionInputs = ActionInputs> {
    /** The inputs as declared, as a type only. */
    declare readonly [INPUTS]?: Inputs;
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, unique among the package's actions. */
    readonly name: string;
    /** The title in menus, the command palette and the command line. */
    readonly title: Message;
    /** The icon beside the title in menus, toolbars and the command palette, if any. */
    readonly icon: IconName | undefined;
    /** One sentence on what the action does, absent for none. */
    readonly description: Message | undefined;
    /** The sentence for an action with its inputs, absent to use the title. */
    readonly summary: Message | undefined;
    /** The group the command palette shows the title under, absent for none. */
    readonly category: Message | undefined;
    /** The further words a search finds the action by, absent for none. */
    readonly keywords: Message | undefined;
    /** The key combinations running it until a person chooses others, each with input values. */
    readonly keybindings: readonly Keybinding[];
    /** Where focus may be for the keys to run it. */
    readonly focus: ActionFocus;
    /** Whether undo cannot take it back, which menus mark. */
    readonly isDestructive: boolean;
    /** Whether it declares to take what it runs on out of view. */
    readonly #isRemoval: boolean;
    /** Whether a person runs it for several choices in a row, its list staying open. */
    readonly isRepeated: boolean;
    /** The inputs it takes, absent to take its call's. */
    readonly #inputs: readonly ActionInput[] | undefined;
    /** The method it calls, absent for an action the open view handles. */
    readonly call: ActionCall | undefined;
    /** The action whose permission it requires, absent for none. */
    readonly requires: Action | undefined;

    /** Create an action of a package, refusing a name or keys editors do not write. */
    constructor(
        owner: PackageVersion,
        definition: Omit<ActionDefinition<Inputs>, "call" | "input" | "icon"> & {
            readonly icon?: IconName | undefined;
        },
        call: ActionCall | undefined,
        inputs?: readonly ActionInput[],
    ) {
        // set the package and the definition
        this.package = owner;
        this.name = DeclarationName.parse(definition.name);
        this.title = definition.title;
        this.icon = definition.icon;
        this.description = definition.description;
        this.summary = definition.summary;
        this.category = definition.category;
        this.keywords = definition.keywords;
        this.focus = definition.focus ?? "page";
        this.keybindings =
            definition.keybinding === undefined
                ? []
                : Keybinding.of(this.reference, this.focus, definition.keybinding);
        this.isDestructive = definition.isDestructive ?? call?.isDestructive ?? false;
        this.#isRemoval = definition.isRemoval ?? false;
        this.isRepeated = definition.isRepeated ?? false;
        this.#inputs = inputs;
        this.call = call;
        this.requires = definition.requires;

        // refuse key combinations editors do not write
        for (const keybinding of this.keybindings) {
            this.#check(keybinding);
        }
    }

    /** The inputs people and programs give it, its call's unless given. */
    get inputs(): readonly ActionInput[] {
        return this.#inputs ?? this.call?.inputs ?? [];
    }

    /** Where it comes from: a property its type lists, the app, or the engine, which derives it. */
    get origin(): ActionOrigin {
        // take a property the type lists, set as a person picks or enters it
        const { call, name } = this;
        if (call?.field !== undefined && call.object.properties.includes(call.field)) {
            return "property";
        }
        // take the engine's: another setter, a handler, or what a host derives for its attachments
        const prefix = call === undefined ? undefined : Action.nameOf(call.object, "");
        if (
            call === undefined ||
            prefix === undefined ||
            call.field !== undefined ||
            !name.startsWith(prefix)
        ) {
            return "engine";
        }

        // take a method's own action from the app only for a transition, as the app names each
        const kind = call.object.methods[name.slice(prefix.length)]?.kind;

        return kind === undefined || kind === "transition" ? "app" : "engine";
    }

    /** Whether it runs without a selected or current object, as its app's menu offers it. */
    isStandalone(): boolean {
        return !this.inputs.some(
            (input) =>
                input.presence === "required" &&
                (input.accept !== undefined ||
                    input.objects?.source === "selected" ||
                    input.objects?.source === "current"),
        );
    }

    /** Refuse a binding whose keys editors reserve or whose input values name no input. */
    #check(keybinding: Keybinding): void {
        // refuse keys editors reserve
        const { key, mac, input } = keybinding;
        const keys = [...new Set([...key, ...mac])].join("', '");
        if (!Keybinding.safeParse(keybinding).success) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `key combinations '${keys}' of action '${this.name}' are invalid: reserved by editors`,
            );
        }

        // refuse values for inputs the action lacks
        const unknown = Object.keys(input).filter(
            (name) => !this.inputs.some((each) => each.name === name),
        );
        if (unknown.length > 0) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `key combinations '${keys}' of action '${this.name}' are invalid: no input '${unknown.join("', '")}'`,
            );
        }
    }

    /** The action's identity: its package and name. */
    get reference(): DeclarationReference {
        return { packageId: this.package.id, name: DeclarationName.parse(this.name) };
    }

    /** The input the place gives with what it acts on, absent for an action on nothing there. */
    get target(): ActionInput | undefined {
        // take what a call is on, else the first input a place gives
        const { target } = this.call ?? {};

        return this.inputs.find(({ name, type, placeKey, accept }) =>
            target === undefined
                ? placeKey !== undefined ||
                  accept !== undefined ||
                  (type.kind === "object" && type.source !== "picked")
                : name === target,
        );
    }

    /** The input that picks an object under those it runs on, undefined for none. */
    get child(): ActionInput | undefined {
        return this.inputs.find(({ type }) => type.kind === "object" && type.under !== undefined);
    }

    /** Whether it takes what it runs on out of view. */
    get isRemoval(): boolean {
        // leave in view what only has one of its objects deleted
        const isCalled = this.call?.target !== undefined && this.call.isRemoval;
        const isDeleted = this.isDestructive && this.child === undefined;

        return isDeleted || this.#isRemoval || isCalled;
    }

    /** The word for the action on its object, as a command line writes it. */
    get verb(): string {
        return Casing.kebab(this.name.slice(this.name.lastIndexOf(".") + 1));
    }

    /** Give objects as the value of the action's target input. */
    on(references: readonly ObjectReference[]): JsonObject {
        // take the target's objects, refusing a target of other values
        const target = present(this.target, `the target of ${this.name}`);
        const objects = present(target.objects, `the objects of ${this.name}'s target`);

        // give selected objects as a list
        if (objects.source === "selected") {
            return { [target.name]: references };
        }
        // give one object as itself
        else if (references.length === 1) {
            return { [target.name]: references[0] };
        }
        // refuse several for one
        else {
            throw new TypeError(`'${this.name}' takes one target: got ${references.length}`);
        }
    }

    /** Pick the values of the action's inputs from what a place gives, such as a list's group. */
    pick(values: JsonObject): JsonObject {
        const names = new Set(this.inputs.map((input) => input.name));

        return Object.fromEntries(Object.entries(values).filter(([name]) => names.has(name)));
    }

    /** Read an input's value as a choice. */
    choice(
        input: ActionInput,
        value: JsonValue,
        localization: Localization,
        moment: Moment,
    ): Choice {
        // write a complete period as its time
        const choice = input.choice(value, localization);
        const timed = input.accepts(value) ? this.call?.object.timed : undefined;
        const period = timed?.title(input.name, value, localization, moment);

        return { ...choice, title: period ?? choice.title };
    }

    /** Read a creation's input that titles its object, none for an empty title. */
    titleValues(title: string): JsonObject {
        const field = present(this.call?.title, "the creation's title input");

        return title === "" ? {} : { [field]: title };
    }

    /** Read a message of the action over the objects some values give it, or their one title. */
    message(which: MethodMessage, values: JsonObject, title: string | Message | null): Message {
        // title it by its own title
        const { call } = this;
        if (which === "title") {
            return this.title;
        }
        // word an action without a call around its title
        else if (call === undefined) {
            return { ...TITLE_MESSAGES[which], values: { action: this.title } };
        }

        // read a call's message by its method, over its one titled object or the count its target takes
        const given = call.target === undefined ? undefined : values[call.target];
        const count = Array.isArray(given) ? given.length : 1;
        const objects = title === null ? call.object.amount(count) : call.object.titled(title);

        return call.object.message(call.method, which, objects);
    }

    /** Build the name of an action on a type from its verb, such as `task.moveTo`. */
    static nameOf(type: ObjectType, verb: string): string {
        return `${Casing.camel(type.name)}.${verb}`;
    }

    /** List the main actions on some objects, in the order of their types. */
    static main(listed: readonly Action[], options: MainActionsOptions = {}): Action[] {
        // read the types from the actions that run on their objects
        const types = new Set(
            listed.flatMap(({ call }) => (call?.target === undefined ? [] : [call.object])),
        );
        const main = [...types].flatMap((type) => type.mainActions(listed, options));

        return [...new Set(main)];
    }

    /** Report whether the action applies to a row where it runs, by its call's condition. */
    applies(row: JsonObject, context: ActionContext): boolean {
        return this.call?.applies(row, context) ?? true;
    }

    /** Describe the action by its title, its keys, its inputs and the call it makes. */
    describe(): ActionDescription {
        // leave out what its method says of itself
        const { call, inputs, isDestructive } = this;
        const isOwn = isDestructive !== (call?.isDestructive ?? false);
        const isAsking = call === undefined && inputs.length > 0;

        return {
            package: this.package,
            name: this.name,
            title: this.title,
            ...(this.icon === undefined ? {} : { icon: this.icon }),
            ...(this.description === undefined ? {} : { description: this.description }),
            ...(this.summary === undefined ? {} : { summary: this.summary }),
            ...(this.category === undefined ? {} : { category: this.category }),
            ...(this.keywords === undefined ? {} : { keywords: this.keywords }),
            ...(this.keybindings.length === 0 ? {} : { keybindings: [...this.keybindings] }),
            focus: this.focus,
            ...(isOwn ? { isDestructive } : {}),
            ...(this.#isRemoval ? { isRemoval: true } : {}),
            ...(this.isRepeated ? { isRepeated: true } : {}),
            ...(isAsking ? { inputs: inputs.map((each) => each.describe()) } : {}),
            ...(call === undefined ? {} : { call: call.describe() }),
        };
    }

    /** Read an action an installation declares from its name and description, finding its types. */
    static of(
        name: string,
        description: ActionDescription,
        typeOf: (reference: ObjectTypeReference) => ObjectType,
    ): Action {
        // read its call on the type it calls
        const { package: owner, call, inputs = [], keybindings = [], ...definition } = description;
        const actionCall =
            call === undefined
                ? undefined
                : ActionCall.from(
                      name,
                      typeOf({ packageId: call.packageId, type: call.type }),
                      call,
                  );

        return new Action(
            owner,
            {
                ...definition,
                name,
                keybinding: keybindings.map(({ key, mac, input }) => ({
                    keys: { key, mac },
                    input,
                })),
            },
            actionCall,
            actionCall?.inputs ?? inputs.map((each) => ActionInput.from(each)),
        );
    }
}

/** Declare an action: an operation people invoke, calling a method or handled by the open view. */
export function defineAction<
    const Inputs extends ActionInputs = {},
    const Keys extends string = never,
    const Mac extends string = never,
>(definition: ActionDefinition<Inputs, Keys, Mac>, module?: ModuleMetadata): Action<Inputs> {
    // take the declaring package and the call apart from the rest
    const owner = ModuleMetadata.require(module, "defineAction").package;
    const { call, input, ...declared } = definition;

    // write the call as a template over the inputs' variables
    const inputs: ActionInputs = input ?? {};
    const template = call?.(mapValues(input ?? {}, variableOf));
    if (template !== undefined) {
        requireName(definition.name, template);
    }

    // refuse a second permission beside its call's
    if (template !== undefined && definition.requires !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `action '${definition.name}' is invalid: requires '${definition.requires.name}' beside its call`,
        );
    }
    const taken = Object.entries(inputs).map(([name, each]) => ActionInput.of(name, each));

    return new Action<Inputs>(
        owner,
        declared,
        template?.object.actionCall(definition.name, inputs, template),
        taken,
    );
}

/** Refuse an action whose name leaves out the type it calls, or is another method's of it. */
function requireName(name: string, { object, method }: ActionTemplate): void {
    // refuse a name without the type
    const prefix = Action.nameOf(object, "");
    const verb = name.slice(prefix.length);
    if (!name.startsWith(prefix)) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `action '${name}' is invalid: calls '${object.name}', so its name starts with '${prefix}'`,
        );
    }
    // refuse the name of another method's own action
    else if (verb !== method && Object.hasOwn(object.methods, verb)) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `action '${name}' is invalid: calls '${method}', but has the name of method '${verb}'`,
        );
    }
}

/** Build the variable a call reads an input by, with the fields of its object or value. */
function variableOf(definition: ActionInputDefinition, name: string): Variable {
    if (definition instanceof ObjectInput) {
        return definition.object.variable(name);
    } else if (definition instanceof PlaceKey) {
        return definition.variable(name);
    }

    return new Variable(name);
}
