import { Cover, Glyph, Icon, Keybindings, ObjectFile } from "@destack/object";
import { Shortcut } from "@destack/locale";
import { Hours, PlainTime, Timing } from "@destack/schema";
import { ThemeDefinition } from "@destack/theme";
import { PaletteSources } from "@destack/view/palette";
import { createContext, type JSX, lazy, Loading, useContext } from "@destack/view";
import { defineSchemaInput, SchemaInputs } from "./schema.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** Wrap a dynamically imported schema input in a local loading boundary. */
function lazySchemaInput(
    load: () => Promise<{ default: (properties: ValueInputProperties) => JSX.Element }>,
): (properties: ValueInputProperties) => JSX.Element {
    const Loaded = lazy(load);

    return (properties) => (
        <Loading>
            <Loaded {...properties} />
        </Loading>
    );
}

/** The kit's inputs of named schemas, each loaded on demand inside a local loading boundary. */
const KIT_INPUTS = new SchemaInputs([
    defineSchemaInput({
        schema: Icon,
        placement: "inline",
        render: lazySchemaInput(() =>
            import("./glyph.tsx").then((module) => ({ default: module.GlyphInput })),
        ),
    }),
    defineSchemaInput({
        schema: Glyph,
        placement: "inline",
        render: lazySchemaInput(() =>
            import("./glyph.tsx").then((module) => ({ default: module.GlyphInput })),
        ),
    }),
    defineSchemaInput({
        schema: ObjectFile,
        placement: "inline",
        render: lazySchemaInput(() =>
            import("./file.tsx").then((module) => ({ default: module.FileInput })),
        ),
    }),
    defineSchemaInput({
        schema: Cover,
        placement: "block",
        render: lazySchemaInput(() =>
            import("./cover.tsx").then((module) => ({ default: module.CoverInput })),
        ),
    }),
    defineSchemaInput({
        schema: PlainTime,
        placement: "inline",
        render: lazySchemaInput(() =>
            import("./clock.tsx").then((module) => ({ default: module.PlainTimeInput })),
        ),
    }),
    defineSchemaInput({
        schema: Hours,
        placement: "inline",
        render: lazySchemaInput(() =>
            import("./hours.tsx").then((module) => ({ default: module.HoursInput })),
        ),
    }),
    defineSchemaInput({
        schema: Timing,
        placement: "block",
        render: lazySchemaInput(() =>
            import("./timing.tsx").then((module) => ({ default: module.TimingInput })),
        ),
    }),
    defineSchemaInput({
        schema: PaletteSources,
        placement: "rows",
        render: lazySchemaInput(() =>
            import("./palette.tsx").then((module) => ({ default: module.PaletteSourcesInput })),
        ),
    }),
    defineSchemaInput({
        schema: Shortcut,
        placement: "inline",
        render: lazySchemaInput(() =>
            import("./shortcut.tsx").then((module) => ({ default: module.ShortcutInput })),
        ),
    }),
    defineSchemaInput({
        schema: Keybindings,
        placement: "block",
        render: lazySchemaInput(() =>
            import("./keybindings.tsx").then((module) => ({ default: module.KeybindingsInput })),
        ),
        texts: async (...arguments_) =>
            await (await import("./keybindings.tsx")).keybindingTexts(...arguments_),
    }),
    defineSchemaInput({
        schema: ThemeDefinition,
        placement: "block",
        render: lazySchemaInput(() =>
            import("./theme.tsx").then((module) => ({ default: module.ThemeInput })),
        ),
    }),
]);

/** The named schema inputs of a view: the kit's, with the view's on top. */
export const SchemaInputContext = createContext(KIT_INPUTS);

/** Read the named schema inputs of a view, or the kit's own. */
export function useSchemaInputs(): SchemaInputs {
    return useContext(SchemaInputContext);
}
