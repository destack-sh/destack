import { defineInteraction } from "@destack/scenario";
import { schema } from "@destack/schema";

/** A step of a code world: one operation on its source. */
export const CodeStep = schema.union([
    schema.object({
        /** Write a view of some lines as the source. */
        write: schema.number().int().positive(),
    }),
    schema.object({
        /** Parse the source: the whole of it, or its first screen. */
        parse: schema.enum(["whole", "screen"]),
    }),
    schema.object({
        /** Type a character at a random word, parsing again what it changes. */
        type: schema.object({}),
    }),
    schema.object({
        /** Read the tokens of a random screen. */
        read: schema.object({}),
    }),
    schema.object({
        /** Compare the source with one whose lines changed: how many of a hundred. */
        compare: schema.number().int().min(0).max(100),
    }),
    schema.object({
        /** Merge two sources changed at different lines: how many of a hundred each. */
        merge: schema.number().int().min(0).max(100),
    }),
]);
/** A step of a code world. */
export type CodeStep = schema.Infer<typeof CodeStep>;

/** An observation of a code world: how many lines it has, or changes it found last. */
export const CodeObservation = schema.object({
    /** Count the lines, or the changes found last. */
    count: schema.enum(["lines", "changes"]),
});
/** An observation of a code world. */
export type CodeObservation = schema.Infer<typeof CodeObservation>;

/** The interaction of code worlds. */
export const codeInteraction = defineInteraction<CodeStep, CodeObservation, Record<never, never>>({
    name: "code",
    step: CodeStep,
    observation: CodeObservation,
    globals: schema.object({}),
    runtime: "any",
});
