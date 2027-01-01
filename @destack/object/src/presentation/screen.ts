import { Message } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { present, schema } from "@destack/schema";
import { LayoutName } from "./layout.ts";

/** The most cells a widget covers across, the columns of a wide screen. */
const COLUMNS = 12;
/** The most rows a widget covers, some two laptop windows of 40-pixel rows. */
const ROWS = 24;

/** How many cells of a screen a widget covers. */
export const ScreenSize = schema.object({
    /** The columns. */
    columns: schema.int().min(1).max(COLUMNS),
    /** The rows. */
    rows: schema.int().min(1).max(ROWS),
});
/** How many cells of a screen a widget covers. */
export type ScreenSize = schema.Infer<typeof ScreenSize>;

/** The cell of a screen that a widget starts at, from zero. */
export const ScreenPlace = schema.object({
    /** The column. */
    column: schema
        .int()
        .min(0)
        .max(COLUMNS - 1),
    /** The row. */
    row: schema.int().min(0),
});
/** The cell of a screen that a widget starts at. */
export type ScreenPlace = schema.Infer<typeof ScreenPlace>;

/** How many cells a person moves widgets by. */
export const ScreenStep = schema.object({
    /** The columns, negative toward the start. */
    columns: schema.int(),
    /** The rows, negative upward. */
    rows: schema.int(),
});
/** How many cells a person moves widgets by. */
export type ScreenStep = schema.Infer<typeof ScreenStep>;

/** What a widget stands on: a framed card, or the page itself. */
export const ScreenGround = schema.enum(["card", "plain"]);
/** What a widget stands on. */
export type ScreenGround = schema.Infer<typeof ScreenGround>;

/** A widget on a screen. */
export const ScreenWidget = schema.object({
    /** The declaration of the widget, by its package and name. */
    widget: DeclarationReference,
    /** The first cell. */
    place: ScreenPlace,
    /** The size in cells. */
    size: ScreenSize,
    /** What the widget stands on. */
    ground: ScreenGround,
    /** The values of the widget's own fields, such as a view's name. */
    properties: schema.record(schema.string().min(1), schema.json()),
});
/** A widget on a screen. */
export type ScreenWidget = schema.Infer<typeof ScreenWidget>;

/** The widgets of a screen by id. */
export const ScreenWidgets = schema.record(schema.string().min(1), ScreenWidget);

/** A screen: the title, and the widgets by id. */
const screenSchema = schema.object({
    /** The name, unique among the screens of its package. */
    name: LayoutName,
    /** The title as people read it, such as Home, or a person's own. */
    title: Message.or(schema.string().min(1)),
    /** The widgets by id. */
    widgets: ScreenWidgets,
});
/** A screen of widgets. */
export type Screen = schema.Infer<typeof screenSchema>;

/** The cells that a widget covers. */
export interface ScreenArea extends ScreenPlace, ScreenSize {}

/** The verbs of areas, which never overlap. */
export const ScreenArea = {
    /** Report whether two areas share a cell. */
    isOver(one: ScreenArea, other: ScreenArea): boolean {
        return (
            one.column < other.column + other.columns &&
            other.column < one.column + one.columns &&
            one.row < endOf(other) &&
            other.row < endOf(one)
        );
    },

    /** Leave each area in place, and push what overlaps another below, never the first ones. */
    settle(
        areas: ReadonlyMap<string, ScreenArea>,
        first: readonly string[] = [],
    ): ReadonlyMap<string, ScreenArea> {
        // sort them row by row, after those that stay
        const sorted = [...areas].toSorted(
            ([oneId, one], [otherId, other]) =>
                Number(first.includes(otherId)) - Number(first.includes(oneId)) ||
                one.row - other.row ||
                one.column - other.column ||
                compare(oneId, otherId),
        );

        // set each at the first row from its own on that has room
        const settled = new Map<string, ScreenArea>();
        for (const [id, area] of sorted) {
            // find the first free row
            let { row } = area;
            for (
                let covered = overlap(settled, area);
                covered !== undefined;
                covered = overlap(settled, { ...area, row })
            ) {
                row = endOf(covered);
            }
            settled.set(id, { ...area, row });
        }

        return settled;
    },

    /** Move areas by one step, and covered areas to the free room or below. */
    move(
        areas: ReadonlyMap<string, ScreenArea>,
        ids: readonly string[],
        step: ScreenStep,
    ): ReadonlyMap<string, ScreenArea> {
        // shorten the step at the edges of the screen
        const homes = ids.map((id) => present(areas.get(id), `widget '${id}'`));
        const first = Math.min(...homes.map(({ column }) => column));
        const last = Math.max(...homes.map(({ column, columns }) => column + columns));
        const top = Math.min(...homes.map(({ row }) => row));
        const columns = Math.min(Math.max(step.columns, -first), COLUMNS - last);
        const rows = Math.max(step.rows, -top);

        // move the areas together
        const next = new Map(areas);
        const moved = homes.map((home) => ({
            ...home,
            column: home.column + columns,
            row: home.row + rows,
        }));
        for (const [index, id] of ids.entries()) {
            next.set(id, present(moved[index], `the area of widget '${id}'`));
        }

        // send each covered area to free room that is large enough
        for (const [id, area] of areas) {
            const isCovered =
                !ids.includes(id) && moved.some((each) => ScreenArea.isOver(area, each));
            const room = homes.find(
                (home) =>
                    isCovered &&
                    area.columns <= home.columns &&
                    area.rows <= home.rows &&
                    overlap(next, { ...area, column: home.column, row: home.row }, id) ===
                        undefined,
            );
            if (room !== undefined) {
                next.set(id, { ...area, column: room.column, row: room.row });
            }
        }

        return ScreenArea.settle(next, ids);
    },

    /** Find the first place that has room for a size, row by row. */
    place(areas: readonly ScreenArea[], size: ScreenSize, columns: number = COLUMNS): ScreenPlace {
        // look below the last area at the latest
        const bottom = Math.max(0, ...areas.map(endOf));
        const cells = Array.from({ length: bottom * columns }, (_, cell) => ({
            column: cell % columns,
            row: Math.floor(cell / columns),
        }));

        return (
            cells.find(
                (place) =>
                    place.column + size.columns <= columns &&
                    !areas.some((each) => ScreenArea.isOver(each, { ...place, ...size })),
            ) ?? { column: 0, row: bottom }
        );
    },
};

/** A screen of widgets, with verbs that each return the next screen. */
export const Screen = Object.assign(screenSchema, {
    /** List the widgets row by row, without the overlaps of two people's changes. */
    list(screen: Screen): readonly (ScreenWidget & { readonly id: string })[] {
        return [...ScreenArea.settle(areasOf(screen))]
            .map(([id, { column, row }]) => ({
                ...present(screen.widgets[id], `widget '${id}'`),
                place: { column, row },
                id,
            }))
            .toSorted(
                (left, right) =>
                    left.place.row - right.place.row || left.place.column - right.place.column,
            );
    },

    /** Add a widget at a place, by default the first with enough room. */
    add(screen: Screen, id: string, widget: Omit<ScreenWidget, "place">, at?: ScreenPlace): Screen {
        // find the place among the others
        const areas = ScreenArea.settle(areasOf(screen));
        const place = at ?? ScreenArea.place([...areas.values()], widget.size);
        const added = new Map([...areas, [id, { ...place, ...widget.size }]]);

        return Screen.arrange(
            { ...screen, widgets: { ...screen.widgets, [id]: { ...widget, place } } },
            ScreenArea.settle(added, [id]),
        );
    },

    /** Set the places of widgets. */
    arrange(screen: Screen, places: ReadonlyMap<string, ScreenPlace>): Screen {
        return {
            ...screen,
            widgets: Object.fromEntries(
                Object.entries(screen.widgets).map(([id, widget]) => {
                    const { column, row } = places.get(id) ?? widget.place;

                    return [id, { ...widget, place: { column, row } }];
                }),
            ),
        };
    },

    /** Move widgets together by one step. */
    move(screen: Screen, ids: readonly string[], step: ScreenStep): Screen {
        return Screen.arrange(
            screen,
            ScreenArea.move(ScreenArea.settle(areasOf(screen)), ids, step),
        );
    },

    /** Set widgets on a card or on the page itself. */
    ground(screen: Screen, ids: readonly string[], ground: ScreenGround): Screen {
        return {
            ...screen,
            widgets: Object.fromEntries(
                Object.entries(screen.widgets).map(([id, widget]) => [
                    id,
                    ids.includes(id) ? { ...widget, ground } : widget,
                ]),
            ),
        };
    },

    /** Resize a widget to an area, which moves covered widgets down. */
    resize(screen: Screen, id: string, area: ScreenArea): Screen {
        // read the widget and the new size
        const widget = present(screen.widgets[id], `widget '${id}'`);

        // push what the area covers
        const { columns, rows } = area;
        const size = { columns, rows };
        const resized = new Map([...ScreenArea.settle(areasOf(screen)), [id, area]]);

        return Screen.arrange(
            { ...screen, widgets: { ...screen.widgets, [id]: { ...widget, size } } },
            ScreenArea.settle(resized, [id]),
        );
    },

    /** Change what a widget shows. */
    configure(screen: Screen, id: string, properties: ScreenWidget["properties"]): Screen {
        const widget = present(screen.widgets[id], `widget '${id}'`);

        return { ...screen, widgets: { ...screen.widgets, [id]: { ...widget, properties } } };
    },

    /** Remove widgets. */
    remove(screen: Screen, ids: readonly string[]): Screen {
        return {
            ...screen,
            widgets: Object.fromEntries(
                Object.entries(screen.widgets).filter(([id]) => !ids.includes(id)),
            ),
        };
    },
});

/** Read the area of each widget as stored. */
function areasOf(screen: Screen): ReadonlyMap<string, ScreenArea> {
    return new Map(
        Object.entries(screen.widgets).map(([id, { place, size }]) => [id, { ...place, ...size }]),
    );
}

/** Find another area that shares a cell with this one. */
function overlap(
    areas: ReadonlyMap<string, ScreenArea>,
    area: ScreenArea,
    own?: string,
): ScreenArea | undefined {
    return [...areas].find(([id, each]) => id !== own && ScreenArea.isOver(each, area))?.[1];
}

/** Read the row below an area. */
function endOf({ row, rows }: ScreenArea): number {
    return row + rows;
}

/** Compare two texts by code unit. */
function compare(left: string, right: string): number {
    return Number(left > right) - Number(left < right);
}
