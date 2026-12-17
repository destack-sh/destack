import { schema } from "@destack/schema";

/** The most fields a table shows beside the title when the display names none. */
const DEFAULT_FIELDS = 4;

/** One row per object. */
const tableDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("table"),
    /** The columns, the default columns when absent. */
    fields: schema.array(schema.string().min(1)).exactOptional(),
});
/** One row per object. */
export type ObjectTableDisplay = schema.Infer<typeof tableDisplay>;

/** One row per object. */
export const ObjectTableDisplay = Object.assign(tableDisplay, {
    /** Read the fields a table shows beside the title: the display's, else the first shown ones. */
    columns(display: ObjectTableDisplay, shown: readonly string[]): readonly string[] {
        return display.fields ?? shown.slice(0, DEFAULT_FIELDS);
    },
});
