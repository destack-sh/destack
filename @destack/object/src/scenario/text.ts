import { defineInteraction } from "@destack/scenario";
import { schema } from "@destack/schema";

/** An insertion into a text world: characters at an end, or a paragraph. */
export const TextInsert = schema.union([
    schema.object({
        /** How many characters. */
        characters: schema.number().int().positive(),
        /** The end of the text they go at. */
        at: schema.enum(["start", "end"]),
    }),
    schema.object({
        /** The node, a paragraph. */
        node: schema.literal("paragraph"),
    }),
]);
/** An insertion into a text world. */
export type TextInsert = schema.Infer<typeof TextInsert>;

/** A step of a text world: one editing operation, or a read. */
export const TextStep = schema.union([
    schema.object({
        /** Type words at a random place, in one change. */
        type: schema.object({ words: schema.number().int().positive() }),
    }),
    schema.object({
        /** Insert characters at an end of the text, or a paragraph at a random place. */
        insert: TextInsert,
    }),
    schema.object({
        /** Delete characters at a random place, in one change. */
        delete: schema.object({ characters: schema.number().int().positive() }),
    }),
    schema.object({
        /** Mark a random range of words with a mark's type. */
        mark: schema.enum(["bold", "link", "highlight"]),
    }),
    schema.object({
        /** Remove a random mark. */
        unmark: schema.object({}),
    }),
    schema.object({
        /** Convert a random node into a heading. */
        convert: schema.object({}),
    }),
    schema.object({
        /** Read the text as spans, or as nested blocks. */
        read: schema.object({ as: schema.enum(["spans", "blocks"]) }),
    }),
    schema.object({
        /** Snapshot the text for later restores and comparisons. */
        snapshot: schema.object({}),
    }),
    schema.object({
        /** Restore the text to the snapshot in one transaction. */
        restore: schema.object({}),
    }),
    schema.object({
        /** Compare the text with the snapshot, as suggestions. */
        compare: schema.object({}),
    }),
    schema.object({
        /** Merge concurrent edits: how many parties, each making how many changes. */
        merge: schema.object({
            parties: schema.number().int().positive(),
            changes: schema.number().int().positive(),
        }),
    }),
]);
/** A step of a text world. */
export type TextStep = schema.Infer<typeof TextStep>;

/** An observation of a text world: how many characters, pieces, marks or nodes it has. */
export const TextObservation = schema.object({
    /** Count the text's characters, pieces, marks or nodes. */
    count: schema.enum(["characters", "pieces", "marks", "nodes"]),
});
/** An observation of a text world. */
export type TextObservation = schema.Infer<typeof TextObservation>;

/** The interaction of text worlds. */
export const textInteraction = defineInteraction<TextStep, TextObservation, Record<string, never>>({
    name: "text",
    step: TextStep,
    observation: TextObservation,
    globals: schema.object({}),
    runtime: "any",
});
