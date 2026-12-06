import codeIcon from "@destack/icon/phosphor/code";
import textBIcon from "@destack/icon/phosphor/text-b";
import textItalicIcon from "@destack/icon/phosphor/text-italic";
import textStrikethroughIcon from "@destack/icon/phosphor/text-strikethrough";
import textUnderlineIcon from "@destack/icon/phosphor/text-underline";
import type { IconDrawing } from "@destack/icon";
import { type Action, type TextMarkType, TextType } from "@destack/object";
import { boldText, codeText, italicText, strikeText, underlineText } from "./actions.ts";

/** The kit's marks: bold, italic, underline, strike and code. */
export const TEXT_EDITOR_MARKS: readonly TextEditorMark[] = [
    { type: TextType.bold, icon: textBIcon, action: boldText },
    {
        type: TextType.italic,
        icon: textItalicIcon,
        action: italicText,
    },
    {
        type: TextType.underline,
        icon: textUnderlineIcon,
        action: underlineText,
    },
    {
        type: TextType.strike,
        icon: textStrikethroughIcon,
        action: strikeText,
    },
    { type: TextType.code, icon: codeIcon, action: codeText },
];

/** A mark kind: its type, its icon, and the action that toggles it. */
export interface TextEditorMark {
    /** The mark type, such as bold. */
    readonly type: TextMarkType;
    /** The bubble icon. */
    readonly icon: IconDrawing;
    /** The action that toggles it on the selection. */
    readonly action: Action;
}
