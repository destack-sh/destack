import { type JsonValue, present, type schema } from "@destack/schema";
import type { Setting } from "@destack/setting";
import { createContext, useContext } from "../solid/context.ts";
import { type Accessor, createMemo, createSignal, type Setter } from "../solid/reactive.ts";

/** The setting values a page shows while a person points at them, before they pick one. */
export class SettingPreview {
    /** The previewed values, by their setting's name. */
    readonly values: Accessor<Readonly<Record<string, JsonValue>>>;
    /** Replace the previewed values. */
    readonly #setValues: Setter<Readonly<Record<string, JsonValue>>>;

    /** Start without previewed values. */
    constructor() {
        const [values, setValues] = createSignal<Readonly<Record<string, JsonValue>>>(
            {},
            { ownedWrite: true },
        );
        this.values = values;
        this.#setValues = setValues;
    }

    /** Preview a value a person points at, or stop previewing for undefined as they leave. */
    show(setting: Setting, value: JsonValue | undefined): void {
        // drop the setting's previewed value, keeping the others
        const { name } = setting.definition;
        this.#setValues((values) => {
            const others = Object.fromEntries(
                Object.entries(values).filter(([each]) => each !== name),
            );

            // add the new one unless they left
            return value === undefined ? others : { ...others, [name]: value };
        });
    }

    /** Replace every previewed value, as the shell around the page sends them. */
    replace(values: Readonly<Record<string, JsonValue>>): void {
        this.#setValues(values);
    }

    /** Read a setting's value as the page shows it: the previewed one, else the stored one. */
    of<Value extends schema.Schema>(
        setting: Setting<Value>,
        stored: Accessor<schema.Infer<Value>>,
    ): Accessor<schema.Infer<Value>> {
        // parse the setting's own previewed value once per change, which a preview of another keeps
        const { name, schema: valueSchema } = setting.definition;
        const previewed = createMemo(() => {
            const value = this.values()[name];

            return value === undefined ? undefined : valueSchema.parse(value);
        });

        // show it, else the stored value
        return () => {
            const shown = previewed();

            return shown === undefined ? stored() : shown;
        };
    }
}

/** The previewed setting values of the page, null outside one. */
export const SettingPreviewContext = createContext<SettingPreview | null>(null);

/** Read the previewed setting values of the page, refusing a caller outside one. */
export function useSettingPreview(): SettingPreview {
    return present(useContext(SettingPreviewContext), "the setting preview of the page");
}
