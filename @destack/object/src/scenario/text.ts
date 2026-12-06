import { defineInteraction } from "@destack/scenario";
import { schema } from "@destack/schema";

/** A step of a text world: one editing operation, or a read. */
export const TextStep = schema.union([
    schema.object({
        /** Type words at a random place, in one change. */
        type: schema.object({ words: schema.number().int().positive() }),
    }),
    schema.object({
        /** Append characters at the end of the text, in one change. */
        append: schema.object({ characters: schema.number().int().positive() }),
    }),
    schema.object({
        /** Prepend characters at the start of the text, in one change. */
        prepend: schema.object({ characters: schema.number().int().positive() }),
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
        /** Insert a block node at a random place. */
        insertBlock: schema.object({}),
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
        /** Snapshot the text for later restores and suggestions. */
        snapshot: schema.object({}),
    }),
    schema.object({
        /** Restore the text to the snapshot in one transaction. */
        restore: schema.object({}),
    }),
    schema.object({
        /** Read the snapshot's changes to the text as suggestions. */
        suggest: schema.object({}),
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
});
