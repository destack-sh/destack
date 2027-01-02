import { IconName } from "@destack/icon";
import { Condition, type Moment, type OpenCondition, OrderBy } from "@destack/db";
import { Measure } from "@destack/sync";
import { type Localization, Message, t } from "@destack/locale";
import { Template } from "../declare/template.ts";
import { ME } from "../declare/variable.ts";
import { ObjectError } from "../error/error.ts";
import {
    type JsonObject,
    PlainDate,
    present,
    schema,
    TimeZone,
    Week,
    WEEK_DAYS,
} from "@destack/schema";
import { ObjectChartForm } from "../display/chart.ts";
import { ObjectDisplay } from "../display/display.ts";
import type { ChoiceValue } from "../field/choice.ts";

/** Which finished objects a layout shows: all, those of the past day, week or month, or none. */
export const ObjectCompleted = schema.enum(["all", "day", "week", "month", "none"]);
/** Which objects in a final state a layout shows. */
export type ObjectCompleted = schema.Infer<typeof ObjectCompleted>;

/** How a layout shows the children of objects: none, all in a flat list, or as a tree. */
export const ObjectChildren = schema.enum(["none", "flat", "tree"]);
/** How a layout shows the children of objects. */
export type ObjectChildren = schema.Infer<typeof ObjectChildren>;

/** A layout's name: lowercase words joined by hyphens, as deep links and flags write it. */
export const LayoutName = schema.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);

/** The days a relative group reaches. */
const RELATIVE_DAYS = 7;

/** The groups of one day near today. */
const DAYS = new Map<ChoiceValue | null, number>([
    ["yesterday", -1],
    ["today", 0],
    ["tomorrow", 1],
]);

/** The periods a time or date groups by. */
const PERIODS = ["relative", "day", "week", "month", "year"] as const;

/** The titles of the groups of times near today. */
const NEAR: ReadonlyMap<ChoiceValue, Message> = new Map([
    ["earlier-this-month", t.context("title")`Earlier this month`],
    ["last-7-days", t.context("title")`Last 7 days`],
    ["yesterday", t.context("title")`Yesterday`],
    ["today", t.context("title")`Today`],
    ["tomorrow", t.context("title")`Tomorrow`],
    ["next-7-days", t.context("title")`Next 7 days`],
    ["later-this-month", t.context("title")`Later this month`],
]);

/** The date formats of the periods. */
const PERIOD_FORMATS: Readonly<Record<(typeof PERIODS)[number], Intl.DateTimeFormatOptions>> = {
    relative: { month: "long", year: "numeric" },
    day: { weekday: "long", day: "numeric", month: "long", year: "numeric" },
    week: { day: "numeric", month: "long", year: "numeric" },
    month: { month: "long", year: "numeric" },
    year: { year: "numeric" },
};

/** How many periods a chart shows: about a month, a quarter, a year and five years. */
const CHARTED: Readonly<
    Record<
        (typeof PERIODS)[number],
        { readonly count: number; readonly unit: "days" | "weeks" | "months" | "years" }
    >
> = {
    relative: { count: 30, unit: "days" },
    day: { count: 30, unit: "days" },
    week: { count: 13, unit: "weeks" },
    month: { count: 12, unit: "months" },
    year: { count: 5, unit: "years" },
};

/** A period a time or date groups by. */
export const Period = Object.assign(schema.enum(PERIODS), {
    /** List the first days of the periods a chart shows, up to today or around today. */
    around(
        by: (typeof PERIODS)[number],
        today: PlainDate,
        week: Week,
        sides: "past" | "both",
    ): readonly PlainDate[] {
        // step from the start of the current period
        const { count, unit } = CHARTED[by];
        const current = groupOf(by === "relative" ? "day" : by, today, today, week);
        const before = sides === "past" ? count - 1 : Math.floor(count / 2);

        return Array.from({ length: count }, (_each, index) =>
            PlainDate.add(current, { [unit]: index - before }),
        );
    },

    /** Read the first day of the period after one that starts on a day. */
    next(by: (typeof PERIODS)[number], day: PlainDate): PlainDate {
        return PlainDate.add(day, { [CHARTED[by].unit]: 1 });
    },

    /** Write the title of a period in few letters, such as beside the axis of a chart. */
    short(by: (typeof PERIODS)[number], day: PlainDate, localization: Localization): string {
        if (by === "year") {
            return localization.plainDate(day, { year: "numeric" });
        }

        return localization.plainDate(
            day,
            by === "month"
                ? { month: "short", year: "numeric" }
                : { day: "numeric", month: "short" },
        );
    },

    /** Write the title of a period's group of times. */
    title(
        by: (typeof PERIODS)[number],
        value: ChoiceValue,
        { now, timeZone }: Moment,
        localization: Localization,
    ): string {
        // write a word near today
        const near = NEAR.get(value);
        if (near !== undefined) {
            return localization.render(near);
        }

        // write yesterday, today and tomorrow as words
        const day = PlainDate.parse(value);
        const today = TimeZone.date(timeZone, now);
        if (by === "day" && Math.abs(PlainDate.daysUntil(today, day)) <= 1) {
            return localization.capitalize(localization.relativeDay(day, today));
        }

        // leave out the current year, unless the period is a year or ends in another
        const end = by === "week" ? PlainDate.add(day, { days: WEEK_DAYS - 1 }) : day;
        const isCurrentYear = [day, end].every((each) => each.slice(0, 4) === today.slice(0, 4));
        const { year, ...short } = PERIOD_FORMATS[by];
        const format = by !== "year" && isCurrentYear ? short : { ...short, year };

        return by === "week"
            ? localization.plainDateRange(day, end, format)
            : localization.plainDate(day, format);
    },
});
/** A period a time or date groups by. */
export type Period = schema.Infer<typeof Period>;

/** One grouping of a layout. */
export const Grouping = schema.object({
    /** The field. */
    field: schema.string().min(1),
    /** What each group has in common: the value, as the field groups, or the period of a time. */
    by: schema.enum(["value", ...Period.options]),
});
/** One grouping of a layout. */
export type Grouping = schema.Infer<typeof Grouping>;

/** The keys of some groups of a layout's objects. */
export const ObjectGroupKeys = schema.array(schema.string()).readonly();

/** Where a list opens its objects: here as a page, or in a peek beside the list. */
export const LayoutPlacement = schema.enum(["here", "peek"]);
/** Where a list opens its objects. */
export type LayoutPlacement = schema.Infer<typeof LayoutPlacement>;

/** What the badge of a layout counts, such as the unread threads of an inbox. */
const LayoutBadge = schema.object({
    /** The condition the objects counted meet, every object of the layout when absent. */
    where: Condition.schema.exactOptional(),
    /** Whether the objects counted are urgent, such as overdue tasks. */
    isUrgent: schema.literal(true).exactOptional(),
});

/** One way of looking at a type's objects: a filter, an order, groups, a display and fields. */
const layoutShape = schema.object({
    /** The layout's name, such as `board-by-state`, which flags and deep links pick it by. */
    name: LayoutName,
    /** The layout's title as people read it, such as Board by state, or a person's own. */
    title: Message.or(schema.string().min(1)),
    /** The icon beside the layout's title, such as in a layout switcher. */
    icon: IconName.exactOptional(),
    /** One sentence on what the layout shows. */
    description: Message.exactOptional(),
    /** The condition the objects shown meet, every object when absent. */
    where: Condition.schema.exactOptional(),
    /** What the layout's badge counts, no badge when absent. */
    badge: LayoutBadge.exactOptional(),
    /** How the objects sort within their groups. */
    orderBy: OrderBy.schema.exactOptional(),
    /** The groupings, outer first. */
    groupBy: schema.array(Grouping).readonly().exactOptional(),
    /** Whether the groups without objects show, the display's default when absent. */
    hasEmptyGroups: schema.boolean().exactOptional(),
    /** How the children of objects show, none when absent. */
    children: ObjectChildren.exactOptional(),
    /** How the objects draw, such as a table or a board. */
    display: ObjectDisplay,
    /** The fields shown beside the title, the display's default when absent. */
    fields: schema.array(schema.string().min(1)).readonly().exactOptional(),
    /** The groups folded to their headings, by their keys. */
    collapsed: ObjectGroupKeys.exactOptional(),
    /** The totals of each group and of the layout, by name, such as the sum of the estimates. */
    totals: schema.record(schema.string().min(1), Measure).exactOptional(),
    /** The fields whose values count the objects beside them, each value picking a filter. */
    facets: schema.array(schema.string().min(1)).readonly().exactOptional(),
    /** Which objects in a final state show, all of them when absent. */
    completed: ObjectCompleted.exactOptional(),
    /** Where it opens its objects, here when absent. */
    placement: LayoutPlacement.exactOptional(),
    /** Whether a person's start page lists the objects. */
    isStart: schema.literal(true).exactOptional(),
});

/** One way of looking at a type's objects, a board grouping them by a field. */
const layoutSchema = layoutShape
    .refine(isBoardGrouped, { message: "a board layout groups its objects by a field" })
    .refine(isPeriodAlone, {
        message: "a layout groups its objects by a time alone, a chart by a time first",
    })
    .refine(isChartGrouped, {
        message: "a line and an area group their objects by a time first, a donut by a value",
    })
    .refine(isPeriodSorted, {
        message: "a layout sorts its objects first by the time it groups by",
    });
/** One way of looking at a type's objects. */
export type Layout = schema.Infer<typeof layoutSchema>;

/** How a person arranges a layout: how it groups, orders, draws and folds, in place of its own. */
const arrangementShape = layoutShape.pick({
    orderBy: true,
    groupBy: true,
    hasEmptyGroups: true,
    children: true,
    display: true,
    fields: true,
    collapsed: true,
    totals: true,
    facets: true,
    completed: true,
    placement: true,
});
/** How a person arranges a layout. */
export type LayoutArrangement = schema.Infer<typeof arrangementShape>;

/** How a person arranges a layout, in place of its own grouping, order, display and folds. */
export const LayoutArrangement = Object.assign(arrangementShape, {
    /** Read a layout's own arrangement. */
    of(layout: Layout): LayoutArrangement {
        const {
            orderBy,
            groupBy,
            hasEmptyGroups,
            children,
            display,
            fields,
            collapsed,
            totals,
            facets,
            completed,
            placement,
        } = layout;

        return arrangementShape.parse(
            schema.defined({
                orderBy,
                groupBy,
                hasEmptyGroups,
                children,
                display,
                fields,
                collapsed,
                totals,
                facets,
                completed,
                placement,
            }),
        );
    },

    /** Arrange a layout as a person did, with groups its display may not draw. */
    apply(layout: Layout, arrangement: LayoutArrangement): Layout {
        const { name, title, icon, description, where, badge, isStart } = layout;

        return layoutShape.parse(
            schema.defined({
                name,
                title,
                icon,
                description,
                where,
                badge,
                isStart,
                ...arrangement,
            }),
        );
    },
});

/** An object's row: its fields, with its identifier and scope. */
export type ObjectRow = JsonObject & { readonly id: string; readonly scope: string };

/** Read rows of any object type. */
export const ObjectRow = {
    /** Read a stored row's id and scope, which every stored object has. */
    of(row: JsonObject): ObjectRow {
        return {
            ...row,
            id: schema.string().parse(row["id"]),
            scope: schema.string().parse(row["scope"]),
        };
    },
};

/** The values a layout's field groups by in order, or the objects they refer to, or none. */
export type ObjectGroupListing = readonly ChoiceValue[] | readonly JsonObject[] | undefined;

/** One group of a layout's objects: a value of a field, its objects, and the groups inside it. */
export class ObjectGroup<Row extends JsonObject = ObjectRow> {
    /** The field it groups by, null for the one group of a layout grouping none. */
    readonly field: string | null;
    /** The value, null for the objects without one of the listed values. */
    readonly value: ChoiceValue | null;
    /** The objects with the value. */
    readonly rows: readonly Row[];
    /** The object the value refers to, for a group by a reference, else none. */
    readonly object: JsonObject | undefined;
    /** The group it is in, none for a group of the layout's first field. */
    readonly outer: ObjectGroup<Row> | undefined;
    /** The groups of its objects by the layout's next field, none without one. */
    readonly groups: readonly ObjectGroup<Row>[];

    /** Create a group inside an outer one or none, grouping its objects further as given. */
    constructor(
        group: Pick<ObjectGroup<Row>, "field" | "value" | "rows" | "object" | "outer">,
        inner: (group: ObjectGroup<Row>) => readonly ObjectGroup<Row>[] = () => [],
    ) {
        // take the group's value and objects, then group its objects further
        this.field = group.field;
        this.value = group.value;
        this.rows = group.rows;
        this.object = group.object;
        this.outer = group.outer;
        this.groups = inner(this);
    }

    /** Create the one group of a layout grouping none. */
    static all<Row extends JsonObject>(rows: readonly Row[]): ObjectGroup<Row> {
        return new ObjectGroup({
            field: null,
            value: null,
            rows,
            object: undefined,
            outer: undefined,
        });
    }

    /** List the values of the groups inside some groups as lanes across them. */
    static lanes<Row extends JsonObject>(
        groups: readonly ObjectGroup<Row>[],
    ): readonly ObjectGroup<Row>[] {
        const inner = groups.flatMap((group) => group.groups);
        const byValue = Map.groupBy(inner, (group) => JSON.stringify(group.value));

        return [...byValue.values()].flatMap((each) => each.slice(0, 1));
    }

    /** The key it is told apart by, its outer group's first. */
    get key(): string {
        const own = JSON.stringify(this.value);

        return this.outer === undefined ? own : `${this.outer.key}/${own}`;
    }

    /** The groups it is in by the layout's fields, itself last, none for the group of all. */
    get chain(): readonly ObjectGroup<Row>[] {
        const outer = this.outer?.chain ?? [];

        return this.field === null ? [] : [...outer, this];
    }

    /** Create the same group with a choice of its rows. */
    choose(
        rows: (rows: readonly Row[]) => readonly Row[],
        outer: ObjectGroup<Row> | undefined = this.outer,
    ): ObjectGroup<Row> {
        const { field, value, object } = this;
        const chosen = this.groups.length === 0 ? rows(this.rows) : this.rows;

        return new ObjectGroup({ field, value, rows: chosen, object, outer }, (group) =>
            this.groups.map((each) => each.choose(rows, group)),
        );
    }

    /** List itself and the groups inside it, each before its inner ones. */
    walk(): readonly ObjectGroup<Row>[] {
        return [this, ...this.groups.flatMap((group) => group.walk())];
    }

    /** List the innermost groups inside it, itself where it has none inside. */
    leaves(): readonly ObjectGroup<Row>[] {
        return this.walk().filter((group) => group.groups.length === 0);
    }

    /** Find the group inside it with a lane's value, an empty one where it has none. */
    cell(lane: ObjectGroup<Row>): ObjectGroup<Row> {
        const found = this.groups.find((group) => group.value === lane.value);

        return (
            found ??
            new ObjectGroup({
                field: lane.field,
                value: lane.value,
                rows: [],
                object: lane.object,
                outer: this,
            })
        );
    }
}

/** A layout as a space saves it: its name and title beside the rest. */
export interface SavedLayout extends Pick<Layout, "name" | "title"> {
    /** What the layout shows and how. */
    readonly layout: Omit<Layout, "name" | "title">;
}

/** A layout as code declares it. */
export interface LayoutDeclaration extends Omit<Layout, "where" | "badge" | "groupBy"> {
    /** The condition the objects shown meet, open to the reader and the time it runs at. */
    readonly where?: OpenCondition;
    /** What the layout's badge counts, its condition open as well. */
    readonly badge?: { readonly where?: OpenCondition; readonly isUrgent?: true };
    /** The groupings, outer first, a field alone grouping by its value. */
    readonly groupBy?: readonly (string | Grouping)[];
}

/** One way of looking at a type's objects. */
export const Layout = Object.assign(layoutSchema, {
    /** Declare a layout in code: a field alone groups by its value, and the conditions are open. */
    of({ where, badge, groupBy, ...layout }: LayoutDeclaration): Layout {
        // write each grouping out, and close the conditions over their variables
        const groupings = groupBy?.map((each): Grouping =>
            typeof each === "string" ? { field: each, by: "value" } : each,
        );

        return layoutSchema.parse({
            ...layout,
            ...(groupings === undefined ? {} : { groupBy: groupings }),
            ...(where === undefined ? {} : { where: Condition.json(where) }),
            ...(badge === undefined
                ? {}
                : {
                      badge: {
                          ...badge,
                          ...(badge.where === undefined
                              ? {}
                              : { where: Condition.json(badge.where) }),
                      },
                  }),
        });
    },

    /** The objects as a tree. */
    tree: layoutSchema.parse({
        name: "tree",
        title: t.context("title")`Tree`,
        icon: "list-tree",
        children: "tree",
        display: { kind: "list" },
    }),

    /** The schema of what a layout shows and how, without its name and title. */
    content: layoutShape.omit({ name: true, title: true }),

    /** List a type's layouts under those a space saved, each saved one in place of its name's. */
    under(declared: readonly Layout[], saved: readonly SavedLayout[]): Layout[] {
        // read each saved row as a layout
        const stored = saved.map(({ name, title, layout }): Layout => ({ name, title, ...layout }));
        const names = new Set(declared.map((each) => each.name));

        return [
            ...declared.map((each) => stored.find((row) => row.name === each.name) ?? each),
            ...stored.filter((row) => !names.has(row.name)),
        ];
    },

    /** Report whether a layout shows what is the reader's own, as its condition reads them. */
    isPersonal({ where }: Layout): boolean {
        return (
            where !== undefined &&
            new Template(where).variables.some((name) => Template.root(name) === ME)
        );
    },

    /** Read the first field a layout groups by, refusing a layout grouping none. */
    by(layout: Layout): string {
        return present(valuesOf(layout)[0], `the field layout '${layout.name}' groups by`);
    },

    /** List the fields grouping by value. */
    values: valuesOf,

    /** Read the grouping by a period. */
    period: periodOf,

    /** Report whether a layout sorts by the time it groups by. */
    isPeriodSorted,

    /** Read the day of a one-day group. */
    day(by: Period, { value }: Pick<ObjectGroup, "value">, moment: Moment): PlainDate | undefined {
        // read the day itself
        if (by === "day") {
            return PlainDate.safeParse(value).data;
        }

        // count from today
        const days = DAYS.get(value);

        return days === undefined
            ? undefined
            : PlainDate.add(TimeZone.date(moment.timeZone, moment.now), { days });
    },

    /** Split sorted objects by their period. */
    split<Row extends JsonObject>(
        layout: Layout,
        rows: readonly Row[],
        today: PlainDate,
        { timeZone, week }: { readonly timeZone: TimeZone; readonly week: Week },
    ): readonly ObjectGroup<Row>[] {
        // find the group of each object
        const { field, by } = present(
            periodOf(layout),
            `the time layout '${layout.name}' groups by`,
        );
        const groups = Map.groupBy(rows, (row) => {
            const value = row[field];
            const day =
                typeof value === "number"
                    ? TimeZone.date(timeZone, value)
                    : PlainDate.safeParse(value).data;

            return day === undefined ? null : groupOf(by, day, today, week);
        });

        return [...groups].map(
            ([value, members]) =>
                new ObjectGroup({
                    field,
                    value,
                    rows: members,
                    object: undefined,
                    outer: undefined,
                }),
        );
    },

    /** Report whether a layout shows empty groups at a level. */
    showsEmptyGroups(layout: Layout, level = 0): boolean {
        return layout.hasEmptyGroups ?? (layout.display.kind === "board" && level === 0);
    },

    /** Refuse a layout whose board groups its objects by no field. */
    requireGrouped(name: string, layout: Omit<Layout, "name" | "title">): void {
        if (!isBoardGrouped(layout)) {
            throw ObjectError.of(
                "LAYOUT_INVALID",
                `layout '${name}' is invalid: a board layout must group its objects by a field`,
            );
        }
    },
});

/** The initial a list groups a word under: its first letter without accents, else a sign. */
export const Initial = {
    /** The group of words starting with anything but a letter. */
    other: "#",

    /** Read a word's initial, in capitals. */
    of(word: string): string {
        // fold accents into their letter, as dictionaries file them
        const [first = ""] = word.trim().normalize("NFD");

        // use the first of two capitals, such as S for ß
        const [letter = ""] = first.toLocaleUpperCase();

        return /^\p{L}$/u.test(letter) ? letter : Initial.other;
    },

    /** Compare two initials by code point, with the sign last. */
    compare(left: string, right: string): number {
        const isOther = Number(left === Initial.other) - Number(right === Initial.other);

        return isOther === 0 ? Number(left > right) - Number(left < right) : isOther;
    },
};

/** Report whether a layout's board, where it draws one, groups its objects by a field. */
function isBoardGrouped(layout: {
    readonly display: ObjectDisplay;
    readonly groupBy?: readonly Grouping[] | undefined;
}): boolean {
    return layout.display.kind !== "board" || valuesOf(layout).length > 0;
}

/** Report whether a period groups alone, or first on a chart. */
function isPeriodAlone(layout: {
    readonly display: ObjectDisplay;
    readonly groupBy?: readonly Grouping[] | undefined;
}): boolean {
    // find the period
    const groupings = layout.groupBy ?? [];
    const index = groupings.findIndex(isPeriod);

    return (
        index === -1 || (index === 0 && (groupings.length === 1 || layout.display.kind === "chart"))
    );
}

/** Report whether a chart groups first by what the form draws. */
function isChartGrouped(layout: {
    readonly display: ObjectDisplay;
    readonly groupBy?: readonly Grouping[] | undefined;
}): boolean {
    // find what the form groups by
    const { display, groupBy } = layout;
    const grouping = display.kind === "chart" ? ObjectChartForm.groupings[display.form] : undefined;
    const first = groupBy?.[0];

    return (
        grouping === undefined ||
        (first !== undefined && isPeriod(first) === (grouping === "period"))
    );
}

/** Report whether a layout sorts by the time it groups by. */
function isPeriodSorted(layout: {
    readonly groupBy?: readonly Grouping[] | undefined;
    readonly orderBy?: object | undefined;
}): boolean {
    const period = periodOf(layout);

    return period === undefined || Object.keys(layout.orderBy ?? {})[0] === period.field;
}

/** List the fields grouping by value. */
function valuesOf(layout: { readonly groupBy?: readonly Grouping[] | undefined }): string[] {
    return (layout.groupBy ?? []).filter(({ by }) => by === "value").map(({ field }) => field);
}

/** Read the grouping by a period. */
function periodOf(layout: {
    readonly groupBy?: readonly Grouping[] | undefined;
}): (Grouping & { readonly by: Period }) | undefined {
    return (layout.groupBy ?? []).find(isPeriod);
}

/** Report whether a grouping groups by a period. */
function isPeriod(grouping: Grouping): grouping is Grouping & { readonly by: Period } {
    return grouping.by !== "value";
}

/** Read the group of a day. */
function groupOf(by: Period, day: PlainDate, today: PlainDate, week: Week): string {
    // take the first day of a period
    if (by === "day") {
        return day;
    } else if (by === "week") {
        return Week.startOf(week, day);
    } else if (by === "year") {
        return PlainDate.of(PlainDate.year(day), 1, 1);
    }

    // take a word near today
    const days = PlainDate.daysUntil(today, day);
    if (by === "relative" && Math.abs(days) <= RELATIVE_DAYS) {
        const near = [...DAYS].find(([, each]) => each === days);

        return String(near?.[0] ?? (days < 0 ? "last-7-days" : "next-7-days"));
    }

    // take the side of today in this month
    const month = PlainDate.of(PlainDate.year(day), PlainDate.month(day), 1);
    if (
        by === "relative" &&
        month === PlainDate.of(PlainDate.year(today), PlainDate.month(today), 1)
    ) {
        return days < 0 ? "earlier-this-month" : "later-this-month";
    }

    return month;
}
