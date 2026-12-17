import { schema } from "@destack/schema";

/** One column per group of a view, each object a card in its group's column. */
export const ObjectBoardDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("board"),
});
/** One column per group of a view. */
export type ObjectBoardDisplay = schema.Infer<typeof ObjectBoardDisplay>;
