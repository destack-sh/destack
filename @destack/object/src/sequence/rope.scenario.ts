import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { textInteraction } from "../scenario/text.ts";
import { TextRope } from "./rope.ts";

/** Append, prepend, insert and delete characters a change at a time. */
export const editCharacters = defineScenario({
    of: TextRope,
    interaction: textInteraction,
    name: "editCharacters",
    description: t`Append, prepend, insert at random places and delete characters one change at a time.`,
    parameters: { times: 2000 },
    when: [
        { insert: { characters: 1, at: "end" }, operation: "text.append", times: "{times}" },
        { insert: { characters: 1, at: "start" }, operation: "text.prepend", times: "{times}" },
        { type: { words: 1 }, operation: "text.type", times: "{times}" },
        { delete: { characters: 3 }, operation: "text.delete", times: "{times}" },
    ],
    then: [],
});

/** Edit a formatted text of about fifty thousand characters. */
export const editLongText = defineScenario({
    of: TextRope,
    interaction: textInteraction,
    name: "editLongText",
    description: t`Build a text of about fifty thousand characters with marks and paragraphs, then type, delete, mark, unmark, insert and change nodes, and read spans in it.`,
    parameters: { times: 200 },
    when: [
        { type: { words: 9 }, times: 1000 },
        { mark: "bold", times: 600 },
        { mark: "link", times: 200 },
        { insert: { node: "paragraph" }, times: 150 },
        { type: { words: 1 }, operation: "text.type", times: "{times}" },
        { delete: { characters: 5 }, operation: "text.delete", times: "{times}" },
        { mark: "bold", operation: "text.mark", times: "{times}" },
        { mark: "highlight", operation: "text.highlight", times: "{times}" },
        { unmark: {}, operation: "text.unmark", times: "{times}" },
        { insert: { node: "paragraph" }, operation: "text.paragraph", times: "{times}" },
        { convert: {}, operation: "text.convert", times: "{times}" },
        { read: { as: "spans" }, operation: "text.read", times: 20 },
        { read: { as: "blocks" }, operation: "text.blocks", times: 20 },
    ],
    then: [],
});

/** Edit a formatted text of about a million characters, the largest page a field holds. */
export const editLargeText = defineScenario({
    of: TextRope,
    interaction: textInteraction,
    name: "editLargeText",
    description: t`Build a text of about a million characters with marks and paragraphs, then type, delete, mark, unmark, insert and change nodes, and read spans in it.`,
    parameters: { times: 200 },
    when: [
        { insert: { characters: 2000, at: "end" }, times: 500 },
        { mark: "bold", times: 3000 },
        { insert: { node: "paragraph" }, times: 1000 },
        { type: { words: 1 }, operation: "text.type", times: "{times}" },
        { delete: { characters: 5 }, operation: "text.delete", times: "{times}" },
        { mark: "bold", operation: "text.mark", times: "{times}" },
        { unmark: {}, operation: "text.unmark", times: "{times}" },
        { insert: { node: "paragraph" }, operation: "text.paragraph", times: "{times}" },
        { convert: {}, operation: "text.convert", times: "{times}" },
        { read: { as: "spans" }, operation: "text.read", times: 3 },
        { read: { as: "blocks" }, operation: "text.blocks", times: 3 },
    ],
    then: [],
});

/** Merge edits that parties made concurrently on one base. */
export const mergeConcurrentEdits = defineScenario({
    of: TextRope,
    interaction: textInteraction,
    name: "mergeConcurrentEdits",
    description: t`Merge the edits two and then twenty parties made concurrently on one base.`,
    parameters: { times: 20 },
    when: [
        { type: { words: 9 }, times: 200 },
        { merge: { parties: 2, changes: 50 }, operation: "text.merge", times: "{times}" },
        { merge: { parties: 20, changes: 5 }, operation: "text.crowd", times: "{times}" },
    ],
    then: [],
});

/** Restore and compare across a version of a large text two hundred edits apart. */
export const restoreLargeText = defineScenario({
    of: TextRope,
    interaction: textInteraction,
    name: "restoreLargeText",
    description: t`Build a text of about a million characters, take a snapshot, make two hundred edits, then restore it back and forth and read the changes as suggestions.`,
    parameters: { times: 20 },
    when: [
        { insert: { characters: 2000, at: "end" }, times: 500 },
        { mark: "bold", times: 3000 },
        { insert: { node: "paragraph" }, times: 1000 },
        { snapshot: {} },
        { type: { words: 3 }, times: 100 },
        { delete: { characters: 20 }, times: 100 },
        { compare: {}, operation: "text.compare", times: "{times}" },
        { restore: {}, operation: "text.restore", times: "{times}" },
    ],
    then: [],
});
