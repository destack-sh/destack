/** The widest a bar draws in pixels, so few bars stay slim beside their gaps. */
const BAR_WIDTH = 24;

// TODO #Incomplete: follow the theme's corner scale, as marks take corners in pixels
/** The radius of a bar's value end in pixels, square at its baseline. */
const BAR_RADIUS = 4;

/** The share of a series color an area takes, as a wash under its line. */
const AREA_WASH = 0.1;

/** The share of a series color a stacked area takes, as the areas touch without lines. */
const STACKED_AREA_FILL = 0.7;

/** The dashes of a reference line in pixels: short, so it reads apart from the data. */
const REFERENCE_DASHES = "3 3";

/** The opacity of a reference line or rule, quieter than the data it frames. */
const REFERENCE_OPACITY = 0.5;

/** The angle between a donut's segments in radians, about a 2px gap on a 200px ring. */
const ARC_GAP = 0.02;

/** The radius of a donut segment's corners in pixels. */
const ARC_RADIUS = 4;

/** The kit's look of each mark, which marks spread before their own options. */
export const chartMark = {
    /** A bar, slim and rounded at its value end. */
    bar: { maxThickness: BAR_WIDTH, radius: { end: BAR_RADIUS } },
    /** A stacked bar, rounded at the stack's value end only. */
    stackedBar: { maxThickness: BAR_WIDTH, radius: { end: BAR_RADIUS, stack: "outer" } },
    /** An area, as a wash under its line. */
    area: { fillOpacity: AREA_WASH },
    /** An area on top of others, filled as nothing else marks the edge. */
    stackedArea: { fillOpacity: STACKED_AREA_FILL },
    /** A reference line, such as an ideal pace, dashed and quiet. */
    reference: { strokeDasharray: REFERENCE_DASHES, strokeOpacity: REFERENCE_OPACITY },
    /** A rule marking a point on an axis, such as today. */
    rule: { strokeOpacity: REFERENCE_OPACITY },
    /** A donut's or pie's segment, apart from its neighbours with rounded corners. */
    arc: { padAngle: () => ARC_GAP, cornerRadius: ARC_RADIUS },
} as const;
