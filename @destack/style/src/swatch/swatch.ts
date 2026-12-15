import { type Message, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Hue, HUES } from "../hue/hue.ts";

/** The swatches people pick a color from: the text and page colors, then the hues. */
export const SWATCHES = ["foreground", "background", ...HUES] as const;

/** The name of a swatch people pick, such as a drawing's or a tag's color, with its choices. */
export const SwatchName = Object.assign(schema.enum(SWATCHES), {
    /** Each swatch as a picker offers it: its name in the person's language, shown in its color. */
    choices: {
        foreground: { title: t.context("option")`Text`, color: "foreground" },
        background: { title: t.context("option")`Page`, color: "background" },
        ...Hue.choices,
    } satisfies Record<
        (typeof SWATCHES)[number],
        { readonly title: Message; readonly color: (typeof SWATCHES)[number] }
    >,
});
/** The name of a swatch people pick. */
export type SwatchName = schema.Infer<typeof SwatchName>;
