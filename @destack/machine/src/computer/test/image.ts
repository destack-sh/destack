import { schema } from "@destack/schema";

/** A computer's state in an image: its state directory and its keychains' secrets. */
export const TestComputerImage = schema.object({
    /** The state directory in the image. */
    directory: schema.string(),
    /** The secrets of the keychains, by service and name. */
    keychains: schema.record(schema.string(), schema.record(schema.string(), schema.string())),
});
/** A computer's state in an image. */
export type TestComputerImage = schema.Infer<typeof TestComputerImage>;
