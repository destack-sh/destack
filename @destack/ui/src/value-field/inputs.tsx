import { ChosenIcon, Icon, Keybindings, ObjectFile } from "@destack/object";
import { Shortcut } from "@destack/locale";
import { PackageList } from "@destack/package";
import { PlainTime, Window } from "@destack/schema";
import { ThemeDefinition } from "@destack/theme";
import { PaletteSources } from "@destack/view/palette";
import { createContext, useContext } from "@destack/view";
import { FileInput } from "./file.tsx";
import { GlyphInput } from "./glyph.tsx";
import { keybindingTexts, KeybindingsInput } from "./keybindings.tsx";
import { ShortcutInput } from "./shortcut.tsx";
import { defineSchemaInput, SchemaInputs } from "./schema.tsx";
import { ThemeInput } from "./theme.tsx";
import { PackageListInput } from "./app.tsx";
import { PlainTimeInput } from "./clock.tsx";
import { PaletteSourcesInput } from "./palette.tsx";
import { WindowInput } from "./window.tsx";

/** The kit's inputs of named schemas. */
const KIT_INPUTS = new SchemaInputs([
    defineSchemaInput({ schema: Icon, placement: "inline", render: GlyphInput }),
    defineSchemaInput({ schema: ChosenIcon, placement: "inline", render: GlyphInput }),
    defineSchemaInput({ schema: ObjectFile, placement: "inline", render: FileInput }),
    defineSchemaInput({ schema: PlainTime, placement: "inline", render: PlainTimeInput }),
    defineSchemaInput({ schema: Window, placement: "inline", render: WindowInput }),
    defineSchemaInput({ schema: PackageList, placement: "block", render: PackageListInput }),
    defineSchemaInput({ schema: PaletteSources, placement: "block", render: PaletteSourcesInput }),
    defineSchemaInput({ schema: Shortcut, placement: "inline", render: ShortcutInput }),
    defineSchemaInput({
        schema: Keybindings,
        placement: "block",
        render: KeybindingsInput,
        texts: keybindingTexts,
    }),
    defineSchemaInput({ schema: ThemeDefinition, placement: "block", render: ThemeInput }),
]);

/** The inputs of named schemas around a view: the kit's, with those a view adds over them. */
export const SchemaInputContext = createContext(KIT_INPUTS);

/** Read the inputs of named schemas around a view, the kit's own outside any other. */
export function useSchemaInputs(): SchemaInputs {
    return useContext(SchemaInputContext);
}
