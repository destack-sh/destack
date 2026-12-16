import type { IconName } from "@destack/icon";
import { type Action, type TextMarkType, TextType } from "@destack/object";
import { boldText, codeText, italicText, strikeText, underlineText } from "./actions.ts";

/** The kit's marks: bold, italic, underline, strike and code. */
export const TEXT_EDITOR_MARKS: readonly TextEditorMark[] = [
    { type: TextType.bold, icon: "letter-b", action: boldText },
    {
        type: TextType.italic,
        icon: "italic",
        action: italicText,
    },
    {
        type: TextType.underline,
        icon: "underline",
        action: underlineText,
    },
    {
        type: TextType.strike,
        icon: "strikethrough",
        action: strikeText,
    },
    { type: TextType.code, icon: "code", action: codeText },
];

/** A mark kind: its type, its icon, and the action that toggles it. */
export interface TextEditorMark {
    /** The mark type, such as bold. */
    readonly type: TextMarkType;
    /** The bubble icon. */
    readonly icon: IconName;
    /** The action that toggles it on the selection. */
    readonly action: Action;
}
