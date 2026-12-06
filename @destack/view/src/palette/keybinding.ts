import { DeclarationReference } from "@destack/package/declare";
import { Shortcut } from "@destack/locale";
import { canonicalize, type JsonObject, schema } from "@destack/schema";
import {
    type ActionDescription,
    ActionFocus,
    ActionKeybinding,
    type KeybindingKey,
} from "@destack/object";

/** A key combination running an action with some input values, outside form fields or anywhere. */
const keybinding = schema.object({
    /** The action it runs. */
    action: DeclarationReference,
    /** The key combination. */
    key: Shortcut,
    /** The input values it runs the action with, empty for none. */
    input: schema.record(schema.string(), schema.json()),
    /** Where focus may be for the keys to run it. */
    focus: ActionFocus,
});

/** A key combination running an action with some input values, outside form fields or anywhere. */
export const Keybinding = Object.assign(keybinding, {
    /** Bind an action: the person's combinations over its declared ones, then the person's own. */
    of(
        action: DeclarationReference,
        declared: {
            readonly keybindings: readonly ActionKeybinding[];
            readonly focus: ActionFocus;
        },
        overrides: Readonly<Record<KeybindingKey, Shortcut | null>>,
        isCommand: boolean,
    ): Keybinding[] {
        // bind each declared binding to the person's combination for it, else its own
        const { keybindings, focus } = declared;
        const reference = DeclarationReference.key(action);
        const names: ReadonlySet<string> = new Set(
            keybindings.map(({ input }) => ActionKeybinding.key(reference, input)),
        );
        const own = keybindings.flatMap((binding) => {
            const chosen = overrides[ActionKeybinding.key(reference, binding.input)];

            return ActionKeybinding.on(binding, isCommand, chosen).map((key) => ({
                action,
                key,
                input: binding.input,
                focus,
            }));
        });

        // bind the person's combinations for the action's other input values
        const added = Object.entries(overrides).flatMap(([name, key]) => {
            const read = ActionKeybinding.read(name);
            const isOther = read.action === reference && !names.has(name);

            return isOther && key !== null && key !== undefined
                ? [{ action, key, input: read.input, focus }]
                : [];
        });

        return [...own, ...added];
    },

    /** Report whether a binding runs its action with exactly some input values. */
    isFor(binding: Keybinding, input: JsonObject): boolean {
        return canonicalize(binding.input) === canonicalize(input);
    },
});
/** A key combination running an action with some input values. */
export type Keybinding = schema.Infer<typeof keybinding>;

/** An action calling a method that a package declares, as its build describes it. */
export interface ActionDeclaration extends DeclarationReference {
    /** The action's description. */
    readonly description: ActionDescription;
}
