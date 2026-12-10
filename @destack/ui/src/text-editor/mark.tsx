import codeIcon from "@destack/icon/core/code";
import boldIcon from "@destack/icon/core/bold";
import italicIcon from "@destack/icon/core/italic";
import strikethroughIcon from "@destack/icon/core/strikethrough";
import underlineIcon from "@destack/icon/core/underline";
import type { IconDrawing } from "@destack/icon";
import { type Action, type TextMarkType, TextType } from "@destack/object";
import { boldText, codeText, italicText, strikeText, underlineText } from "./actions.ts";

/** The kit's marks: bold, italic, underline, strike and code. */
export const TEXT_EDITOR_MARKS: readonly TextEditorMark[] = [
    { type: TextType.bold, icon: boldIcon, action: boldText },
    {
        type: TextType.italic,
        icon: italicIcon,
        action: italicText,
    },
    {
        type: TextType.underline,
        icon: underlineIcon,
        action: underlineText,
    },
    {
        type: TextType.strike,
        icon: strikethroughIcon,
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
