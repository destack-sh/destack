import { defineInteraction } from "@destack/scenario";
import { schema } from "@destack/schema";

/** A step of a terminal world: a command line run on the owner's home computer. */
export const TerminalStep = schema.object({
    /** Run a command line by its words, such as `["spaces", "--json"]`, refusing a failed one. */
    run: schema.array(schema.string()).min(1),
    /** The text the command line reads on its standard input, none by default. */
    input: schema.string().exactOptional(),
});
/** A step of a terminal world. */
export type TerminalStep = schema.Infer<typeof TerminalStep>;

/** An observation of a terminal world: what the last command line printed. */
export const TerminalObservation = schema.object({
    /** Read what the last command line printed as JSON. */
    read: schema.literal("output"),
    /** The field to read of the printed object, or of each printed item, sorted. */
    field: schema.string().min(1),
});
/** An observation of a terminal world. */
export type TerminalObservation = schema.Infer<typeof TerminalObservation>;

/** The interaction of terminal worlds, which the command line's driver plays. */
export const terminalInteraction = defineInteraction<
    TerminalStep,
    TerminalObservation,
    Record<never, never>
>({
    name: "terminal",
    step: TerminalStep,
    observation: TerminalObservation,
    globals: schema.object({}),
    runtime: "any",
});
