import { schema } from "@destack/schema";

/** One column per group of a view, each object a card in its group's column. */
export const ObjectBoardLayout = schema.object({
    /** The kind. */
    kind: schema.literal("board"),
});
/** One column per group of a view. */
export type ObjectBoardLayout = schema.Infer<typeof ObjectBoardLayout>;
