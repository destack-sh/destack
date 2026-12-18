import { IconName } from "@destack/icon/name";
import { schema } from "@destack/schema";

/** The longest emoji in UTF-16 code units: 15, the longest RGI sequence. */
const EMOJI_LENGTH = 15;

/** The kinds of glyph: an emoji or an icon set's icon. */
export const GLYPHS = [
    schema.object({
        /** The emoji. */
        emoji: schema.emoji().max(EMOJI_LENGTH),
    }),
    schema.object({
        /** The icon's name in the icon set. */
        icon: IconName,
    }),
] as const;

/** A mark from text or an icon set: an emoji or a set's icon, which needs no file. */
export const Glyph = schema.union([...GLYPHS]).meta({ id: "object.glyph", title: "Icon" });
/** A mark from text or an icon set. */
export type Glyph = schema.Infer<typeof Glyph>;
