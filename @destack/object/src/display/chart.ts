import { schema } from "@destack/schema";

/** How a chart draws: one number, a bar for each group, a line or an area over time, or a donut. */
const forms = schema.enum(["number", "bar", "line", "area", "donut"]);
/** How a chart draws. */
export type ObjectChartForm = schema.Infer<typeof forms>;

/** What a form groups by, absent for a form that draws with any groups. */
const GROUPINGS: Readonly<Partial<Record<ObjectChartForm, "period" | "value">>> = {
    line: "period",
    area: "period",
    donut: "value",
};

/** How a chart draws. */
export const ObjectChartForm = Object.assign(forms, {
    /** What a form groups by, absent for a form that draws with any groups. */
    groupings: GROUPINGS,
});

/** The objects measured: their number or a total, for each group of the layout. */
export const ObjectChartDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("chart"),
    /** How the chart draws. */
    form: ObjectChartForm,
    /** The layout's total that the chart measures, the number of objects when absent. */
    total: schema.string().min(1).exactOptional(),
    /** Whether a period includes every earlier one, as a running total. */
    isCumulative: schema.boolean().exactOptional(),
});
/** The objects measured, for each group of the layout. */
export type ObjectChartDisplay = schema.Infer<typeof ObjectChartDisplay>;
