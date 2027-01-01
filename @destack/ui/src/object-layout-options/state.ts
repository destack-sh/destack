import { type Message, t } from "@destack/locale";
import {
    type ActionInput,
    type Grouping,
    Layout,
    type LayoutArrangement,
    ObjectChartForm,
    ObjectDisplay,
    type ObjectType,
    Period,
    type RelationGraph,
} from "@destack/object";
import { createContext, useContext, useObjectRelations } from "@destack/view";

/** The titles of the periods. */
export const PERIOD_TITLES: Readonly<Record<Period, Message>> = {
    relative: t.context("option")`Relative`,
    day: t.context("option")`Day`,
    week: t.context("option")`Week`,
    month: t.context("option")`Month`,
    year: t.context("option")`Year`,
};

/** The value HTML gives a select's option of none, here no sub-grouping or no slicing. */
export const NONE = "";

/** The layout the options arrange, which the parts inside them read. */
export interface ObjectLayoutOptionsValue {
    /** The type whose objects the layout shows. */
    readonly object: ObjectType;
    /** The layout. */
    readonly layout: Layout;
    /** Arrange the layout, clearing each option given as undefined, and give the write. */
    readonly arrange: (change: {
        readonly [Key in keyof LayoutArrangement]?: LayoutArrangement[Key] | undefined;
    }) => unknown;
}

/** The display around a part, null outside one. */
export const ObjectLayoutOptionsContext = createContext<ObjectLayoutOptionsValue | null>(null);

/** Read the layout options around a part. */
export function useOptions(): ObjectLayoutOptionsValue {
    const options = useContext(ObjectLayoutOptionsContext);
    if (options === null) {
        throw new TypeError("layout options part is invalid: it stands outside layout options");
    }

    return options;
}

/** Group by a time and split each period by some groupings. */
function byTime(time: ActionInput, inner: readonly Grouping[]) {
    return {
        groupBy: [{ field: time.name, by: "relative" as const }, ...inner],
        orderBy: { [time.name]: time.type.kind === "time" ? ("desc" as const) : ("asc" as const) },
        collapsed: [],
    };
}

/** Read and change what the layout groups by: a value, or a time. */
export function useGrouping() {
    // offer times outside a board
    const options = useOptions();
    const relations = useObjectRelations(() => options.object);
    const times = () =>
        options.layout.display.kind === "board" ? [] : timesOf(options.object, relations());
    const values = () => options.object.groupings({}, relations());
    const isChart = () => options.layout.display.kind === "chart";
    const needed = () => {
        const { display } = options.layout;

        return display.kind === "chart" ? ObjectChartForm.groupings[display.form] : undefined;
    };
    const choices = () => [
        ...(needed() === "period" ? [] : values()),
        ...(needed() === "value" ? [] : times()),
    ];

    return {
        choices,
        /** List the periods, for a chart those of one length. */
        periods: () => Period.options.filter((by) => by !== "relative" || !isChart()),
        /** Read the period, days for a chart of relative ones, absent for a grouping by value. */
        period: () => {
            const by = Layout.period(options.layout)?.by;

            return by === "relative" && isChart() ? "day" : by;
        },
        /** Group by another period of the same time. */
        choosePeriod: (by: string) => {
            const [first, ...inner] = options.layout.groupBy ?? [];

            return first === undefined
                ? undefined
                : options.arrange({
                      groupBy: [{ ...first, by: Period.parse(by) }, ...inner],
                      collapsed: [],
                  });
        },
        /** Report whether the type has a field that a form of a chart groups by. */
        isDrawable: (form: ObjectChartForm) => {
            const grouping = ObjectChartForm.groupings[form];

            return (
                grouping === undefined || (grouping === "period" ? times() : values()).length > 0
            );
        },
        /** Group as a display draws, nothing where the layout already does. */
        fitting: (
            display: ObjectDisplay,
        ): Partial<Pick<LayoutArrangement, "groupBy" | "orderBy" | "collapsed">> => {
            // group by the values there are, else by an ordered one
            const { groupBy = [] } = options.layout;
            const isPeriod = Layout.period(options.layout) !== undefined;
            const byValue = () => {
                // find both
                const inner = groupBy.filter(({ by }) => by === "value");
                const first = values().find(
                    ({ name }) => options.object.field(name)?.isOrdered === true,
                );
                const value = (first ?? values()[0])?.name;

                return inner.length === 0 && value !== undefined
                    ? [{ field: value, by: "value" as const }]
                    : inner;
            };

            // leave out the split of a period, which only a chart draws
            const isBoard = display.kind === "board";
            if (display.kind !== "chart" && !isBoard) {
                return isPeriod && groupBy.length > 1
                    ? { groupBy: groupBy.slice(0, 1), collapsed: [] }
                    : {};
            }

            // leave a grouping that fits
            const grouping = isBoard ? "value" : ObjectChartForm.groupings[display.form];
            const isFitting =
                groupBy.length > 0 &&
                (grouping === undefined || isPeriod === (grouping === "period"));
            if (isFitting || (!isBoard && display.form === "number")) {
                return {};
            }

            // group by the creation or the first time, split by the value
            if (grouping === "period") {
                const time = times().find(({ name }) => name === "createdAt") ?? times()[0];

                return time === undefined ? {} : byTime(time, groupBy.slice(0, 1));
            }

            return { groupBy: byValue(), collapsed: [] };
        },
        /** Read the field, none without a grouping. */
        field: () => options.layout.groupBy?.[0]?.field ?? NONE,
        /** Group by another field, or by none. */
        choose: (by: string) => {
            // clear the grouping
            if (by === NONE) {
                return options.arrange({ groupBy: undefined, collapsed: [] });
            }

            // group by a time, which only a chart splits further
            const inner = (options.layout.groupBy ?? [])
                .slice(1)
                .filter((each) => each.field !== by);
            const time = times().find((each) => each.name === by);
            if (time !== undefined) {
                return options.arrange(byTime(time, isChart() ? inner : []));
            }

            // group by the field first, keeping a sub-grouping by another
            return options.arrange({
                groupBy: [{ field: by, by: "value" }, ...inner],
                collapsed: [],
            });
        },
    };
}

/** Read and change the field that the groups' objects group by. */
export function useSplit() {
    // split the rows of values, and a chart by a time too
    const options = useOptions();
    const relations = useObjectRelations(() => options.object);
    const outer = () => {
        // leave out a donut, whose slices are the only groups
        const { display } = options.layout;
        const isChart = display.kind === "chart" && display.form !== "donut";
        const isRows = display.kind !== "chart" && Layout.period(options.layout) === undefined;
        const isSplit = isChart || (isRows && !ObjectDisplay.isTimed(display));

        return isSplit ? options.layout.groupBy?.[0] : undefined;
    };

    return {
        outer,
        /** List every grouping but the outer one. */
        choices: () =>
            options.object
                .groupings({}, relations())
                .filter((grouping) => grouping.name !== outer()?.field),
        /** Read the field, none without a sub-grouping. */
        field: () => options.layout.groupBy?.[1]?.field ?? NONE,
        /** Group the objects of each group by another field, or by none. */
        choose: (field: string) => {
            const by = outer();

            return by === undefined
                ? undefined
                : options.arrange({
                      groupBy: [by, ...(field === NONE ? [] : [{ field, by: "value" as const }])],
                      collapsed: [],
                  });
        },
    };
}

/** List the time and date fields. */
function timesOf(object: ObjectType, relations: RelationGraph): readonly ActionInput[] {
    return object.sorts({}, relations).filter(({ type }) => ["time", "date"].includes(type.kind));
}
