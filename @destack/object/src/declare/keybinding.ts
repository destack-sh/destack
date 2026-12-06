import { Shortcut, type ShortcutText } from "@destack/locale";
import { DeclarationKey } from "@destack/package/declare";
import { canonicalize, type JsonObject, JsonValue, schema } from "@destack/schema";

/** A literal key combination the compiler checks, any for one known at runtime alone. */
type KeyText<Keys extends string> = string extends Keys ? Shortcut : Keys & ShortcutText<Keys>;

/** One key combination or several, the first shown. */
type KeyTexts<Keys extends string> = KeyText<Keys> | readonly KeyText<Keys>[];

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

/** Key combinations that run an action with some input values until a person chooses others. */
const actionKeybinding = schema.object({
    /** The combinations on every platform but Macs, the first shown. */
    key: schema.array(Shortcut).min(1),
    /** The combinations on Macs, the first shown. */
    mac: schema.array(Shortcut).min(1),
    /** The input values they run the action with, empty for none. */
    input: schema.record(schema.string(), schema.json()),
});

/** The name a person's key combination for a binding is stored under: action, then input. */
export const KeybindingKey = schema.union([
    DeclarationKey,
    schema.templateLiteral([DeclarationKey, " ", schema.string()]),
]);

/** Key combinations that run an action with some input values until a person chooses others. */
export const ActionKeybinding = Object.assign(actionKeybinding, {
    /** Read the bindings a package writes, on each platform. */
    of(definition: ActionKeybindingDefinition<string, string, object>): ActionKeybinding[] {
        // read keys alone as keys for no input values
        const bindings = isListed(definition) ? definition : [{ keys: definition, input: {} }];

        return bindings.map(({ keys, input }) => {
            // repeat those written once on both
            const { key, mac } =
                typeof keys === "object" && "mac" in keys ? keys : { key: keys, mac: keys };

            return {
                key: [key].flat(),
                mac: [mac].flat(),
                input: Object.fromEntries(JsonValue.entries(JsonValue.object(input))),
            };
        });
    },

    /** List a binding's combinations on a platform: the person's, else its own. */
    on(
        keybinding: ActionKeybinding,
        isCommand: boolean,
        chosen: Shortcut | null | undefined,
    ): readonly Shortcut[] {
        // take the platform's where the person chooses none
        if (chosen === undefined) {
            return isCommand ? keybinding.mac : keybinding.key;
        }

        return chosen === null ? [] : [chosen];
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

    /** Write the name a person's combination for an action's binding is stored under. */
    key(action: DeclarationKey, input: JsonObject): KeybindingKey {
        return Object.keys(input).length === 0 ? action : `${action} ${canonicalize(input)}`;
    },
});
/** Key combinations that run an action with some input values until a person chooses others. */
export type ActionKeybinding = schema.Infer<typeof actionKeybinding>;
/** The name a person's key combination for a binding is stored under. */
export type KeybindingKey = schema.Infer<typeof KeybindingKey>;

/** Report whether a definition lists bindings with input values, an empty list listing none. */
function isListed(
    definition: ActionKeybindingDefinition<string, string, object>,
): definition is Extract<
    ActionKeybindingDefinition<string, string, object>,
    readonly { readonly input: object }[]
> {
    return Array.isArray(definition) && definition.every((each) => typeof each === "object");
}
