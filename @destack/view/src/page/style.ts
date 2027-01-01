import type { BrowserEnvironment } from "@destack/environment/browser";
import { schema } from "@destack/schema";
import { keybindings } from "../palette/setting.ts";
import {
    accent,
    appearance,
    contrast,
    density,
    motion,
    textSize,
    theme,
    typeface,
} from "../setting/display.ts";

/** The browser storage key of the style a person last saw. */
const STYLE_KEY = "destack-style";

/** A person's theme, display and palette settings, by name. */
export const StyleValues = schema.object({
    /** The theme, null for Destack's. */
    theme: theme.definition.schema,
    /** The appearance. */
    appearance: appearance.definition.schema,
    /** The accent, null for the theme's. */
    accent: accent.definition.schema,
    /** The contrast. */
    contrast: contrast.definition.schema,
    /** The density, null for the theme's. */
    density: density.definition.schema,
    /** The motion. */
    motion: motion.definition.schema,
    /** The text size. */
    textSize: textSize.definition.schema,
    /** The typeface, null for the theme's. */
    typeface: typeface.definition.schema,
    /** The key combinations that run actions. */
    keybindings: keybindings.definition.schema,
});
/** A person's theme, display and palette settings, by name. */
export type StyleValues = schema.Infer<typeof StyleValues>;

/** The stored style with the person who saw it. */
const StyleEntry = schema.object({ person: schema.string(), values: StyleValues });

/** The style a person last saw on this browser, which draws a page before its database opens. */
export class StyleStore {
    /** The person's id. */
    readonly person: string;
    /** The browser's storage. */
    readonly #storage: BrowserEnvironment["storage"]["local"];

    /** Open the style of a person. */
    constructor(person: string, storage: BrowserEnvironment["storage"]["local"]) {
        this.person = person;
        this.#storage = storage;
    }

    /** Read the style, undefined on a first visit, for another person or from another release. */
    read(): StyleValues | undefined {
        // read the entry
        const stored = this.#storage.getItem(STYLE_KEY);
        if (stored === null) {
            return undefined;
        }

        // leave out another person's, and one that the settings of this release refuse
        const { success, data } = StyleEntry.safeParse(JSON.parse(stored));

        return success && data.person === this.person ? data.values : undefined;
    }

    /** Replace the style. */
    write(values: StyleValues): void {
        this.#storage.setItem(STYLE_KEY, JSON.stringify({ person: this.person, values }));
    }
}
