import { Cover, Glyph, Icon, Keybindings, ObjectFile } from "@destack/object";
import { Shortcut } from "@destack/locale";
import { Hours, PartialDate, PlainTime, Repeat, Timing } from "@destack/schema";
import { ThemeDefinition } from "@destack/theme";
import { PaletteSources } from "@destack/view/palette";
import { createContext, useContext } from "@destack/view";
import { CoverInput } from "./cover.tsx";
import { FileInput } from "./file.tsx";
import { GlyphInput } from "./glyph.tsx";
import { keybindingTexts, KeybindingsInput } from "./keybindings.tsx";
import { ShortcutInput } from "./shortcut.tsx";
import { defineSchemaInput, SchemaInputs } from "./schema.tsx";
import { ThemeInput } from "./theme.tsx";
import { PlainTimeInput } from "./clock.tsx";
import { PartialDateInput } from "./partial-date.tsx";
import { PaletteSourcesInput } from "./palette.tsx";
import { HoursInput } from "./hours.tsx";
import { RepeatInput } from "./repeat.tsx";
import { TimingInput } from "./timing.tsx";

/** The kit's inputs of named schemas. */
const KIT_INPUTS = new SchemaInputs([
    defineSchemaInput({ schema: Icon, placement: "inline", render: GlyphInput }),
    defineSchemaInput({ schema: Glyph, placement: "inline", render: GlyphInput }),
    defineSchemaInput({ schema: ObjectFile, placement: "inline", render: FileInput }),
    defineSchemaInput({ schema: Cover, placement: "block", render: CoverInput }),
    defineSchemaInput({ schema: PlainTime, placement: "inline", render: PlainTimeInput }),
    defineSchemaInput({ schema: PartialDate, placement: "inline", render: PartialDateInput }),
    defineSchemaInput({ schema: Hours, placement: "inline", render: HoursInput }),
    defineSchemaInput({ schema: Repeat, placement: "inline", render: RepeatInput }),
    defineSchemaInput({ schema: Timing, placement: "block", render: TimingInput }),
    defineSchemaInput({ schema: PaletteSources, placement: "rows", render: PaletteSourcesInput }),
    defineSchemaInput({ schema: Shortcut, placement: "inline", render: ShortcutInput }),
    defineSchemaInput({
        schema: Keybindings,
        placement: "block",
        render: KeybindingsInput,
        texts: keybindingTexts,
    }),
    defineSchemaInput({ schema: ThemeDefinition, placement: "block", render: ThemeInput }),
]);

/** The named schema inputs of a view: the kit's, with the view's on top. */
export const SchemaInputContext = createContext(KIT_INPUTS);

/** Read the named schema inputs of a view, or the kit's own. */
export function useSchemaInputs(): SchemaInputs {
    return useContext(SchemaInputContext);
}
