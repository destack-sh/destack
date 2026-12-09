import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import {
    EmojiPicker,
    EmojiPickerCategories,
    EmojiPickerContent,
    EmojiPickerActive,
    EmojiPickerFooter,
    EmojiPickerSearch,
    EmojiPickerSkinTone,
    EmojiPickerSkinToneSelector,
} from "./emoji-picker.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A reaction picked from every emoji by category. */
export const emojiPickerReaction = defineScenario({
    of: EmojiPicker,
    name: "reaction",
    description: t`A reaction picked from every emoji by category, with a search, the skin tones, a bar of the categories and a note while nothing matches.`,
    render: (properties) => (
        <EmojiPicker {...properties} onEmojiSelect={() => undefined}>
            <EmojiPickerSearch />
            <EmojiPickerSkinTone />
            <EmojiPickerContent />
            <EmojiPickerCategories />
        </EmojiPicker>
    ),
    when: [
        {
            set: {
                columns: 9,
            },
        },
    ],
});

/** A compact picker whose footer shows the active emoji beside a button cycling the skin tone. */
export const emojiPickerCompact = defineScenario({
    of: EmojiPicker,
    name: "compact",
    description: t`A compact picker whose footer shows the active emoji beside a button cycling the skin tone.`,
    render: (properties) => (
        <EmojiPicker {...properties} onEmojiSelect={() => undefined}>
            <EmojiPickerSearch />
            <EmojiPickerContent />
            <EmojiPickerFooter>
                <EmojiPickerActive />
                <EmojiPickerSkinToneSelector />
            </EmojiPickerFooter>
        </EmojiPicker>
    ),
    when: [
        {
            set: {
                columns: 7,
            },
        },
    ],
});

/** A picker composed of its search, content and footer, reporting the emoji it picks. */
export const emojiPickerParts = defineScenario({
    of: EmojiPicker,
    name: "parts",
    description: t`A picker composed of its search, content and footer, reporting the emoji it picks.`,
    render: (properties) => {
        const [picked, setPicked] = createSignal("");

        return (
            <>
                <EmojiPicker {...properties} onEmojiSelect={(entry) => setPicked(entry.emoji)}>
                    <EmojiPickerSearch />
                    <EmojiPickerContent />
                    <EmojiPickerFooter />
                </EmojiPicker>
                <output>{picked()}</output>
            </>
        );
    },
});

/** A picker whose search finds no emoji, showing its note. */
export const emojiPickerEmpty = defineScenario({
    of: EmojiPicker,
    name: "empty",
    description: t`A picker whose search finds no emoji, showing its note.`,
    render: (properties) => (
        <EmojiPicker {...properties} onEmojiSelect={() => undefined}>
            <EmojiPickerSearch defaultValue="qqqqq" />
            <EmojiPickerContent />
        </EmojiPicker>
    ),
});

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
