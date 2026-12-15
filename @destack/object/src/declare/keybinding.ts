import { type Keyboard, Shortcut, type ShortcutText } from "@destack/locale";
import { DeclarationKey, DeclarationReference } from "@destack/package/declare";
import { canonicalize, type JsonObject, JsonValue, schema } from "@destack/schema";
import type { MethodKind } from "../method/kind.ts";

/** A literal key combination the compiler checks, any for one known at runtime alone. */
type KeyText<Keys extends string> = string extends Keys ? Shortcut : Keys & ShortcutText<Keys>;

/** One key combination or several, the first shown. */
type KeyTexts<Keys extends string> = KeyText<Keys> | readonly KeyText<Keys>[];

/** The keys of the built-in methods people run on objects, which item actions share. */
export const METHOD_KEYBINDINGS = {
    copy: "mod+d",
    delete: { key: "delete", mac: ["backspace", "delete"] },
} as const satisfies Partial<Record<MethodKind, ActionKeysDefinition>>;

/** The key combinations of one binding as a package writes them, the same on Macs unless given. */
export type ActionKeysDefinition<Keys extends string = Shortcut, Mac extends string = Keys> =
    | KeyTexts<Keys>
    | {
          /** The combinations on every platform but Macs. */
          readonly key: KeyTexts<Keys>;
          /** The combinations on Macs. */
          readonly mac: KeyTexts<Mac>;
      };

/** The keys of an action as its package writes them: keys alone, or keys for some input values. */
export type ActionKeybindingDefinition<
    Keys extends string = Shortcut,
    Mac extends string = Keys,
    Values extends object = JsonObject,
> =
    | ActionKeysDefinition<Keys, Mac>
    | readonly {
          /** The key combinations. */
          readonly keys: ActionKeysDefinition<Keys, Mac>;
          /** The input values they run the action with, such as the kind a block turns into. */
          readonly input: Values;
      }[];

/** Where focus may be for an action's keys to run it: outside form fields, or anywhere. */
export const ActionFocus = schema.enum(["page", "any"]);
/** Where focus may be for a key combination to run an action. */
export type ActionFocus = schema.Infer<typeof ActionFocus>;

/** The name a person's key combination for a keybinding is stored under: action, then input. */
export const KeybindingKey = schema.union([
    DeclarationKey,
    schema.templateLiteral([DeclarationKey, " ", schema.string()]),
]);
/** The name a person's key combination for a keybinding is stored under. */
export type KeybindingKey = schema.Infer<typeof KeybindingKey>;

/** A person's shortcuts by keybinding, null where unbound. */
export const Keybindings = schema
    .record(KeybindingKey, Shortcut.nullable())
    .meta({ id: "object.keybindings", title: "Keybindings" });
/** A person's shortcuts by keybinding. */
export type Keybindings = schema.Infer<typeof Keybindings>;

/** Key combinations that run an action with some input values, where focus allows. */
const keybinding = schema.object({
    /** The action they run. */
    action: DeclarationReference,
    /** The combinations on every platform but Macs, the first shown. */
    key: schema.array(Shortcut).min(1),
    /** The combinations on Macs, the first shown. */
    mac: schema.array(Shortcut).min(1),
    /** The input values they run the action with, empty for none. */
    input: schema.record(schema.string(), schema.json()),
    /** Where focus may be for them to run it. */
    focus: ActionFocus,
});

/** Key combinations that run an action with some input values, where focus allows. */
export const Keybinding = Object.assign(keybinding, {
    /** Read the keybindings a package writes for an action, on each platform. */
    of(
        action: DeclarationReference,
        focus: ActionFocus,
        definition: ActionKeybindingDefinition<string, string, object>,
    ): Keybinding[] {
        // read keys alone as keys for no input values
        const bindings = isListed(definition) ? definition : [{ keys: definition, input: {} }];

        return bindings.map(({ keys, input }) => {
            // repeat those written once on both
            const { key, mac } =
                typeof keys === "object" && "mac" in keys ? keys : { key: keys, mac: keys };

            return {
                action,
                key: [key].flat(),
                mac: [mac].flat(),
                input: Object.fromEntries(JsonValue.entries(JsonValue.object(input))),
                focus,
            };
        });
    },

    /** Take a person's combinations over an action's keybindings, with their unbound ones gone. */
    choose(
        action: DeclarationReference,
        focus: ActionFocus,
        keybindings: readonly Keybinding[],
        overrides: Readonly<Record<KeybindingKey, Shortcut | null>>,
    ): Keybinding[] {
        // take the person's combination for each keybinding, else its own
        const reference = DeclarationReference.key(action);
        const names: ReadonlySet<string> = new Set(
            keybindings.map(({ input }) => Keybinding.key(reference, input)),
        );
        const own = keybindings.flatMap((each) => {
            const chosen = overrides[Keybinding.key(reference, each.input)];

            return chosen === undefined
                ? [each]
                : chosen === null
                  ? []
                  : [{ ...each, key: [chosen], mac: [chosen] }];
        });

        // add the person's combinations for the action's other input values
        const added = Object.entries(overrides).flatMap(([name, chosen]) => {
            const read = Keybinding.read(name);
            const isOther = read.action === reference && !names.has(name);

            return isOther && chosen !== null && chosen !== undefined
                ? [{ action, key: [chosen], mac: [chosen], input: read.input, focus }]
                : [];
        });

        return [...own, ...added];
    },

    /** List a keybinding's combinations on a keyboard. */
    on(binding: Keybinding, keyboard: Keyboard): readonly Shortcut[] {
        return keyboard.isCommand ? binding.mac : binding.key;
    },

    /** Report whether a keybinding runs its action with exactly some input values. */
    isFor(binding: Keybinding, input: JsonObject): boolean {
        return canonicalize(binding.input) === canonicalize(input);
    },

    /** Read the action and input values of the name a person's combination is stored under. */
    read(key: string): { readonly action: string; readonly input: Record<string, JsonValue> } {
        // split the action's declaration key from the input's JSON
        const space = key.indexOf(" ");
        if (space === -1) {
            return { action: key, input: {} };
        }
        const input = JsonValue.object(JSON.parse(key.slice(space + 1)));

        return {
            action: key.slice(0, space),
            input: Object.fromEntries(JsonValue.entries(input)),
        };
    },

    /** Write the name a person's combination for an action's keybinding is stored under. */
    key(action: DeclarationKey, input: JsonObject): KeybindingKey {
        return Object.keys(input).length === 0 ? action : `${action} ${canonicalize(input)}`;
    },
});
/** Key combinations that run an action with some input values, where focus allows. */
export type Keybinding = schema.Infer<typeof keybinding>;

/** Report whether a definition lists bindings with input values, an empty list listing none. */
function isListed(
    definition: ActionKeybindingDefinition<string, string, object>,
): definition is Extract<
    ActionKeybindingDefinition<string, string, object>,
    readonly { readonly input: object }[]
> {
    return Array.isArray(definition) && definition.every((each) => typeof each === "object");
}
