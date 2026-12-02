import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { EmojiPicker } from "./emoji-picker.tsx";
import { emojiPickerReaction } from "./emoji-picker.example.tsx";

/** The emoji the picker lists. */
const emoji = { css: "[data-slot=emoji-picker-emoji]" };

/** Narrow the emoji to a search, and show the note once nothing matches. */
export const emojiPickerSearch = defineScenario({
    of: EmojiPicker,
    interaction: viewInteraction,
    name: "search",
    description: t`Narrow the emoji to a search's matches, and show the note once nothing matches.`,
    from: emojiPickerReaction,
    parameters: {},
    when: [
        {
            fill: { label: "Search emoji" },
            value: "rocket",
            then: [{ texts: emoji, is: ["🧑‍🚀", "👨‍🚀", "👩‍🚀", "🚀"] }],
        },
        {
            fill: { label: "Search emoji" },
            value: "zzzz",
            then: [
                { count: emoji, is: 0 },
                { visible: { css: "[data-slot=emoji-picker-empty]" }, is: true },
            ],
        },
    ],
});
