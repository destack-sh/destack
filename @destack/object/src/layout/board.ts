import { schema } from "@destack/schema";

/** One column per group of a view, each object a card in its group's column. */
export const BoardLayout = schema.object({
    /** The kind. */
    kind: schema.literal("board"),
});
/** One column per group of a view. */
export type BoardLayout = schema.Infer<typeof BoardLayout>;
