import { IconDrawing } from "@destack/icon";
import { present, schema } from "@destack/schema";
import type { Axis } from "../position/index.ts";

/** A side of a box, in the direction of the text. */
export type PaneSide = "start" | "end" | "top" | "bottom";

/** Something open in a pane, as one of its tabs. */
export type PaneItem = {
    /** The id, unique in the layout. */
    readonly id: string;
    /** What it shows, which several items may share. */
    readonly value: string;
};

/** A place that shows one of its items. */
export type PaneLeaf = {
    /** A pane, where the tree ends. */
    readonly kind: "leaf";
    /** The id, unique in the layout. */
    readonly id: string;
    /** The items in order. */
    readonly items: readonly PaneItem[];
    /** The ids of the items as they were last selected, the selected one last. */
    readonly recent: readonly string[];
};

/** Panes and further splits side by side. */
export type PaneSplit = {
    /** A split, around two parts or more. */
    readonly kind: "split";
    /** The axis its parts line up along. */
    readonly direction: Axis;
    /** The parts in order, none of them a split along the same axis. */
    readonly children: readonly PaneNode[];
    /** The parts' shares, which add up to one. */
    readonly sizes: readonly number[];
};

/** A pane, or a split of them. */
export type PaneNode = PaneLeaf | PaneSplit;

/** Panes that float over the others. */
export type PaneFloat = {
    /** The id, unique in the layout. */
    readonly id: string;
    /** The panes. */
    readonly root: PaneNode;
    /** Where it is, as shares of the group's size. */
    readonly bounds: PaneBox;
};

/** The panes of a layout without their items: a pane, or a split of shapes in shares. */
export type PaneShape =
    | "pane"
    | {
          /** The axis its parts line up along. */
          readonly direction: Axis;
          /** The parts in order. */
          readonly parts: readonly PaneShape[];
          /** The parts' shares, which add up to one. */
          readonly sizes: readonly number[];
      };

/** The shapes of pane layouts. */
export const PaneShape = {
    /** Report whether two shapes split the same way, in the same shares. */
    equals(left: PaneShape, right: PaneShape): boolean {
        // compare a pane, or a split's direction, shares and parts in order
        if (left === "pane" || right === "pane") {
            return left === right;
        }

        return (
            left.direction === right.direction &&
            left.parts.length === right.parts.length &&
            left.sizes.every((size, index) => {
                const other = present(right.sizes[index], "the shape's share");

                return Math.abs(size - other) < EPSILON;
            }) &&
            left.parts.every((part, index) =>
                PaneShape.equals(part, present(right.parts[index], "the shape's part")),
            )
        );
    },

    /** List the boxes of a shape's panes in order, within a box. */
    boxes(shape: PaneShape, box: PaneBox = WHOLE): readonly PaneBox[] {
        // take the box, or share it out among the parts
        if (shape === "pane") {
            return [box];
        }
        const boxes = boxesOf(shape, box);

        return shape.parts.flatMap((part, index) =>
            PaneShape.boxes(part, present(boxes[index], "the part's box")),
        );
    },

    /** Draw a shape as an icon, each pane an outlined tile on the 24 grid. */
    drawing(shape: PaneShape): IconDrawing {
        // draw each pane's box as a tile
        const tiles = PaneShape.boxes(shape).map((box) => {
            // place the box in the frame, then shrink it by half the gap on every side
            const x = FRAME.start + box.start * FRAME.width + TILE_GAP / 2;
            const y = FRAME.top + box.top * FRAME.height + TILE_GAP / 2;
            const width = box.width * FRAME.width - TILE_GAP;
            const height = box.height * FRAME.height - TILE_GAP;

            return `<rect x="${grid(x)}" y="${grid(y)}" width="${grid(width)}" height="${grid(height)}" rx="${String(TILE_RADIUS)}"/>`;
        });

        return IconDrawing.draw(tiles.join(""));
    },
};

/** Where each pane is, and what it has open, stored as JSON. */
export type PaneLayout = {
    /** The panes side by side, at least one. */
    readonly root: PaneNode;
    /** The panes that float over them, the one on top last. */
    readonly floats: readonly PaneFloat[];
    /** The id of the pane the person is in. */
    readonly active: string;
    /** The id of the pane that covers the others, absent while none does. */
    readonly maximized?: string;
    /** Whether a pane closes once its last item leaves, or stays open empty. */
    readonly empty: "close" | "keep";
};

/** A change of a layout, as one of its verbs with that verb's arguments. */
export type PaneChange =
    // focus
    | { readonly verb: "select"; readonly item: string }
    | { readonly verb: "activate"; readonly pane: string }
    | { readonly verb: "maximize"; readonly pane: string }
    | { readonly verb: "restore" }

    // items and panes
    | { readonly verb: "open"; readonly item: string | PaneItem; readonly place: PanePlace }
    | { readonly verb: "close"; readonly item: string }
    | { readonly verb: "remove"; readonly pane: string }
    | { readonly verb: "dock"; readonly pane: string; readonly place: PanePlace }

    // arrangement
    | { readonly verb: "resize"; readonly at: PanePath; readonly sizes: readonly number[] }
    | { readonly verb: "distribute"; readonly at: PanePath | null }
    | { readonly verb: "place"; readonly float: string; readonly bounds: PaneBox }
    | { readonly verb: "empty"; readonly empty: PaneLayout["empty"] }
    | { readonly verb: "arrange"; readonly shape: PaneShape };

/** A layout while a verb takes panes out, which settle gives a pane again. */
type PaneDraft = Omit<PaneLayout, "root" | "active"> & {
    /** The panes side by side, absent once the last went. */
    readonly root?: PaneNode;
    /** The id of the pane the person was in, absent once it went. */
    readonly active?: string;
};

/** A tree of panes: those side by side, or a float's. */
export interface PaneTree {
    /** The panes. */
    readonly root: PaneNode;
    /** The id of the float, null side by side. */
    readonly float: string | null;
    /** Where it is. */
    readonly bounds: PaneBox;
    /** How high it floats, zero side by side. */
    readonly height: number;
}

/** Where an item or a pane goes. */
export type PanePlace =
    | {
          /** Among a pane's items. */
          readonly kind: "item";
          /** The pane's id. */
          readonly pane: string;
          /** The place among its other items, its end by default. */
          readonly index?: number;
      }
    | {
          /** Beside a pane, or beside all of them. */
          readonly kind: "side";
          /** The pane's id, every pane by default. */
          readonly pane?: string;
          /** The side. */
          readonly side: PaneSide;
      }
    | {
          /** In a pane that floats over the others. */
          readonly kind: "float";
          /** Where it floats. */
          readonly bounds: PaneBox;
      };

/** A box as shares of the group's size. */
export type PaneBox = {
    /** The share before it along the text. */
    readonly start: number;
    /** The share above it. */
    readonly top: number;
    /** The share it is wide. */
    readonly width: number;
    /** The share it is high. */
    readonly height: number;
};

/** Where a pane is. */
export interface PanePlacement {
    /** The pane. */
    readonly pane: PaneLeaf;
    /** Its box. */
    readonly box: PaneBox;
    /** How high it floats, zero for one side by side with the others. */
    readonly height: number;
}

/** Where a split is in a layout. */
export type PanePath = {
    /** The id of the float it is in, null side by side. */
    readonly float: string | null;
    /** The places of the splits down to it, from the root. */
    readonly path: readonly number[];
};

/** The line between two parts of a split. */
export interface PaneEdge extends PanePath {
    /** The places of the splits down to its own, from the root. */
    readonly path: readonly number[];
    /** The place of the part before it. */
    readonly index: number;
    /** The axis its parts line up along. */
    readonly direction: Axis;
    /** The box of both parts together. */
    readonly box: PaneBox;
    /** The share of that box the part before it takes. */
    readonly share: number;
}

/** The id of a layout's first pane. */
const FIRST_PANE = "pane-1";

/** The whole of a group. */
const WHOLE: PaneBox = { start: 0, top: 0, width: 1, height: 1 };

/** The share by which sums of shares round. */
const EPSILON = 1e-6;

/** The box a shape's drawing fills on the 24 grid, landscape like a screen. */
const FRAME: PaneBox = { start: 1, top: 4, width: 22, height: 16 };

/** The gap between a shape's tiles on the 24 grid, a pixel past their strokes at 16px. */
const TILE_GAP = 3;

/** The corner radius of a tile of a shape's drawing on the 24 grid. */
const TILE_RADIUS = 1;

/** The schema of a share of a group's size. */
const shareSchema = schema.number().min(0).max(1);

/** The schema of a box as shares of the group's size. */
const boxSchema: schema.Schema<PaneBox> = schema.object({
    start: shareSchema,
    top: shareSchema,
    width: shareSchema,
    height: shareSchema,
});

/** The schema of an item. */
const itemSchema: schema.Schema<PaneItem> = schema.object({
    id: schema.string().min(1),
    value: schema.string(),
});

/** The schema of a pane or a split of them. */
const nodeSchema: schema.Schema<PaneNode> = schema.lazy(() =>
    schema.union([
        schema.object({
            kind: schema.literal("leaf"),
            id: schema.string().min(1),
            items: schema.array(itemSchema).readonly(),
            recent: schema.array(schema.string()).readonly(),
        }),
        schema.object({
            kind: schema.literal("split"),
            direction: schema.enum(["horizontal", "vertical"]),
            children: schema.array(nodeSchema).readonly(),
            sizes: schema.array(shareSchema).readonly(),
        }),
    ]),
);

/** The schema of a layout, which checks one stored as JSON. */
const layoutSchema: schema.Schema<PaneLayout> = schema.object({
    root: nodeSchema,
    floats: schema
        .array(
            schema.object({
                id: schema.string().min(1),
                root: nodeSchema,
                bounds: boxSchema,
            }),
        )
        .readonly(),
    active: schema.string().min(1),
    maximized: schema.string().exactOptional(),
    empty: schema.enum(["close", "keep"]),
});

/** The schema of a place for an item or a pane. */
const placeSchema: schema.Schema<PanePlace> = schema.union([
    schema.object({
        kind: schema.literal("item"),
        pane: schema.string().min(1),
        index: schema.number().int().min(0).exactOptional(),
    }),
    schema.object({
        kind: schema.literal("side"),
        pane: schema.string().min(1).exactOptional(),
        side: schema.enum(["start", "end", "top", "bottom"]),
    }),
    schema.object({ kind: schema.literal("float"), bounds: boxSchema }),
]);

/** The schema of where a split is. */
const pathSchema: schema.Schema<PanePath> = schema.object({
    float: schema.string().min(1).nullable(),
    path: schema.array(schema.number().int().min(0)).readonly(),
});

/** The schema of a shape of panes. */
const shapeSchema: schema.Schema<PaneShape> = schema.lazy(() =>
    schema.union([
        schema.literal("pane"),
        schema.object({
            direction: schema.enum(["horizontal", "vertical"]),
            parts: schema.array(shapeSchema).readonly(),
            sizes: schema.array(shareSchema).readonly(),
        }),
    ]),
);

/** The schema of a change, which checks one sent to an owner that saves it. */
const changeSchema = schema.discriminatedUnion("verb", [
    schema.object({ verb: schema.literal("select"), item: schema.string().min(1) }),
    schema.object({ verb: schema.literal("activate"), pane: schema.string().min(1) }),
    schema.object({ verb: schema.literal("maximize"), pane: schema.string().min(1) }),
    schema.object({ verb: schema.literal("restore") }),
    schema.object({
        verb: schema.literal("open"),
        item: schema.union([schema.string().min(1), itemSchema]),
        place: placeSchema,
    }),
    schema.object({ verb: schema.literal("close"), item: schema.string().min(1) }),
    schema.object({ verb: schema.literal("remove"), pane: schema.string().min(1) }),
    schema.object({
        verb: schema.literal("dock"),
        pane: schema.string().min(1),
        place: placeSchema,
    }),
    schema.object({
        verb: schema.literal("resize"),
        at: pathSchema,
        sizes: schema.array(shareSchema).readonly(),
    }),
    schema.object({ verb: schema.literal("distribute"), at: pathSchema.nullable() }),
    schema.object({
        verb: schema.literal("place"),
        float: schema.string().min(1),
        bounds: boxSchema,
    }),
    schema.object({ verb: schema.literal("empty"), empty: schema.enum(["close", "keep"]) }),
    schema.object({ verb: schema.literal("arrange"), shape: shapeSchema }),
]);

/** The verbs of layouts, each of which returns another layout, and their schema. */
export const PaneLayout = {
    /** The schema of a layout, which checks one stored as JSON. */
    schema: layoutSchema,
    /** The schema of a change, which checks one sent to an owner that saves it. */
    changeSchema: changeSchema satisfies schema.Schema<PaneChange>,

    /** Make a change: run its verb with its arguments. */
    apply(layout: PaneLayout, change: PaneChange): PaneLayout {
        switch (change.verb) {
            case "select":
                return PaneLayout.select(layout, change.item);
            case "activate":
                return PaneLayout.activate(layout, change.pane);
            case "maximize":
                return PaneLayout.maximize(layout, change.pane);
            case "restore":
                return PaneLayout.restore(layout);
            case "open":
                return PaneLayout.open(layout, change.item, change.place);
            case "close":
                return PaneLayout.close(layout, change.item);
            case "remove":
                return PaneLayout.remove(layout, change.pane);
            case "dock":
                return PaneLayout.dock(layout, change.pane, change.place);
            case "resize":
                return PaneLayout.resize(layout, change.at, change.sizes);
            case "distribute":
                return PaneLayout.distribute(layout, change.at ?? undefined);
            case "place":
                return PaneLayout.place(layout, change.float, change.bounds);
            case "empty":
                return PaneLayout.empty(layout, change.empty);
            case "arrange":
                return PaneLayout.arrange(layout, change.shape);
        }
    },

    /** Lay out panes in a row, each with its items. */
    of(...panes: readonly (readonly (string | PaneItem)[])[]): PaneLayout {
        // select the first item of each, and activate the first pane
        const leaves = panes.flatMap((given, index): PaneLeaf[] => {
            const items = given.map(itemOf);
            const [first] = items;

            return first === undefined
                ? []
                : [
                      {
                          kind: "leaf",
                          id: `pane-${String(index + 1)}`,
                          items,
                          recent: [first.id],
                      },
                  ];
        });
        const [only = emptyPane(FIRST_PANE)] = leaves;
        const row: PaneSplit = {
            kind: "split",
            direction: "horizontal",
            children: leaves,
            sizes: evenSizes(leaves.length),
        };

        return layoutOf(leaves.length > 1 ? row : only, [], only.id, undefined, "close");
    },

    /** Lay a layout's items out again in the panes of a shape, in order, as even runs. */
    arrange(layout: PaneLayout, shape: PaneShape): PaneLayout {
        // build the shape's panes, numbered in order
        let count = 0;
        const build = (part: PaneShape): PaneNode => {
            // number a pane
            if (part === "pane") {
                count += 1;

                return emptyPane(`pane-${String(count)}`);
            }

            return {
                kind: "split",
                direction: part.direction,
                children: part.parts.map(build),
                sizes: part.sizes,
            };
        };
        const root = build(shape);

        // deal the items into the panes, the first ones taking any extra, the rest left empty
        const items = PaneLayout.panes(layout).flatMap((pane) => pane.items);
        const run = Math.ceil(items.length / count);
        let dealt = 0;
        const filled = mapPanes(root, (pane) => {
            const taken = items.slice(dealt * run, (dealt + 1) * run);
            dealt += 1;

            return { ...pane, items: taken, recent: taken.slice(0, 1).map((item) => item.id) };
        });

        // leave the empty panes open, since the person chose them
        const empty = items.length < count ? "keep" : layout.empty;

        return layoutOf(filled, [], firstPane(filled).id, undefined, empty);
    },

    /** Read the shape of a layout's panes beside each other, those floating over them left out. */
    shape(layout: PaneLayout): PaneShape {
        return shapeOf(layout.root);
    },

    /** List the trees of panes, the one on top last. */
    trees(layout: PaneLayout): readonly PaneTree[] {
        // put those side by side under the floats
        const floats = layout.floats.map(({ id, root, bounds }, index) => ({
            root,
            float: id,
            bounds,
            height: index + 1,
        }));

        return [{ root: layout.root, float: null, bounds: WHOLE, height: 0 }, ...floats];
    },

    /** List the panes in the order they are read. */
    panes(layout: PaneLayout): readonly PaneLeaf[] {
        return PaneLayout.trees(layout).flatMap(({ root }) => panesOf(root));
    },

    /** Read a pane by its id. */
    pane(layout: PaneLayout, id: string): PaneLeaf | undefined {
        return PaneLayout.panes(layout).find((pane) => pane.id === id);
    },

    /** Read the pane an item is open in. */
    paneOf(layout: PaneLayout, item: string): PaneLeaf | undefined {
        return PaneLayout.panes(layout).find((pane) => pane.items.some(({ id }) => id === item));
    },

    /** Read the pane the person is in. */
    active(layout: PaneLayout): PaneLeaf {
        return present(
            PaneLayout.pane(layout, layout.active),
            `the active pane '${layout.active}'`,
        );
    },

    /** Read the selected item of a pane. */
    selected(pane: PaneLeaf): PaneItem | undefined {
        return pane.items.find(({ id }) => id === pane.recent.at(-1));
    },

    /** Read an id for another item of a value, which no item has. */
    freeItem(layout: PaneLayout, value: string): string {
        // take the value itself, else the first number that is free
        const taken = new Set(
            PaneLayout.panes(layout).flatMap(({ items }) => items.map(({ id }) => id)),
        );
        let number = 1;
        while (taken.has(number === 1 ? value : `${value}-${String(number)}`)) {
            number += 1;
        }

        return number === 1 ? value : `${value}-${String(number)}`;
    },

    /** Change what an item shows, in its place. */
    update(layout: PaneLayout, item: PaneItem): PaneLayout {
        return mapTrees(layout, (root) =>
            mapPanes(root, (pane) => ({
                ...pane,
                items: pane.items.map((each) => (each.id === item.id ? item : each)),
            })),
        );
    },

    /** Open an item and select it, in the active pane without a place or at one that is gone. */
    open(layout: PaneLayout, item: string | PaneItem, place?: PanePlace): PaneLayout {
        // select one that is open there already, beside nothing
        const opened = itemOf(item);
        const given = place !== undefined && isThere(layout, place) ? place : undefined;
        const target = given ?? placeIn(layout);
        const standing = PaneLayout.paneOf(layout, opened.id);
        if (standing !== undefined && given === undefined) {
            return PaneLayout.select(layout, opened.id);
        }
        // move one that is open elsewhere
        else if (standing !== undefined) {
            return PaneLayout.move(layout, opened.id, target);
        }
        // add it to a pane
        else if (target.kind === "item") {
            return insert(layout, target, opened);
        }

        // add it in a pane of its own
        return apart(layout, opened, target);
    },

    /** Select an item, in its pane and its pane among the others. */
    select(layout: PaneLayout, item: string): PaneLayout {
        // leave a layout without it
        const pane = PaneLayout.paneOf(layout, item);
        if (pane === undefined) {
            return layout;
        }
        const recent = [...pane.recent.filter((each) => each !== item), item];

        return PaneLayout.activate(replace(layout, pane.id, { ...pane, recent }), pane.id);
    },

    /** Activate a pane, which then covers the others where one did, its float on top. */
    activate(layout: PaneLayout, pane: string): PaneLayout {
        // leave a layout without it
        if (PaneLayout.pane(layout, pane) === undefined) {
            return layout;
        }
        const maximized = layout.maximized === undefined ? undefined : pane;
        const over = PaneLayout.floatOf(layout, pane);
        const floats =
            over === undefined || over === layout.floats.at(-1)
                ? layout.floats
                : [...layout.floats.filter((each) => each !== over), over];

        return layoutOf(layout.root, floats, pane, maximized, layout.empty);
    },

    /** Move an item and select it where it lands. */
    move(layout: PaneLayout, item: string, place: PanePlace): PaneLayout {
        // leave an item that is not open, a place that is gone, and a pane's only item beside it
        const from = PaneLayout.paneOf(layout, item);
        const moved = from?.items.find(({ id }) => id === item);
        const isAlone = from?.items.length === 1 && layout.empty === "close";
        if (
            from === undefined ||
            moved === undefined ||
            !isThere(layout, place) ||
            (place.kind === "side" && isAlone && place.pane === from.id)
        ) {
            return layout;
        }

        // take it out, its pane standing until it landed
        const without = replace(layout, from.id, withoutItem(from, item));
        const landed =
            place.kind === "item" ? insert(without, place, moved) : apart(without, moved, place);

        return settle(landed, layout);
    },

    /** Close an item, and its pane with its last one unless it stays or is the last pane. */
    close(layout: PaneLayout, item: string): PaneLayout {
        // leave a layout without it
        const pane = PaneLayout.paneOf(layout, item);
        if (pane === undefined) {
            return layout;
        }

        return settle(replace(layout, pane.id, withoutItem(pane, item)), layout);
    },

    /** Close a pane with every item in it, emptying the last pane instead. */
    remove(layout: PaneLayout, pane: string): PaneLayout {
        return settle(drop(layout, pane), layout);
    },

    /** Move every item of a pane to the end of another's, and close it. */
    merge(layout: PaneLayout, pane: string, into: string): PaneLayout {
        // leave a pane by itself
        const from = PaneLayout.pane(layout, pane);
        const target = PaneLayout.pane(layout, into);
        if (from === undefined || target === undefined || pane === into) {
            return layout;
        }

        // select what was selected
        const merged: PaneLeaf = {
            ...target,
            items: [...target.items, ...from.items],
            recent: [...target.recent, ...from.recent],
        };

        return PaneLayout.activate(settle(drop(replace(layout, into, merged), pane), layout), into);
    },

    /** Move a pane with its items beside another, or beside all. */
    dock(layout: PaneLayout, pane: string, place: PanePlace): PaneLayout {
        // merge it into another's items
        const from = PaneLayout.pane(layout, pane);
        if (place.kind === "item") {
            return PaneLayout.merge(layout, pane, place.pane);
        }
        // leave one beside itself, or beside one that is gone
        else if (from === undefined || !isThere(layout, place)) {
            return layout;
        } else if (place.kind === "side" && place.pane === pane) {
            return layout;
        }
        const without = settle(drop(layout, pane), layout);

        return settle(PaneLayout.activate(put(without, from, place), pane), layout);
    },

    /** Exchange the places of two panes. */
    swap(layout: PaneLayout, one: string, other: string): PaneLayout {
        // leave panes that are not there
        const first = PaneLayout.pane(layout, one);
        const second = PaneLayout.pane(layout, other);
        if (first === undefined || second === undefined) {
            return layout;
        }

        // exchange them, closing an empty pane that moved beside others
        const swapped = mapTrees(layout, (root) =>
            mapPanes(root, (pane) => (pane.id === one ? second : pane.id === other ? first : pane)),
        );

        return settle(swapped, layout);
    },

    /** Cover the others with a pane. */
    maximize(layout: PaneLayout, pane: string): PaneLayout {
        // leave a layout without it
        return PaneLayout.pane(layout, pane) === undefined
            ? layout
            : layoutOf(layout.root, layout.floats, pane, pane, layout.empty);
    },

    /** Uncover the others. */
    restore(layout: PaneLayout): PaneLayout {
        return layoutOf(layout.root, layout.floats, layout.active, undefined, layout.empty);
    },

    /** Set whether panes close once their last item leaves, closing the empty ones there are. */
    empty(layout: PaneLayout, empty: PaneLayout["empty"]): PaneLayout {
        return settle({ ...layout, empty }, layout);
    },

    /** Set where a float is. */
    place(layout: PaneLayout, float: string, bounds: PaneBox): PaneLayout {
        return {
            ...layout,
            floats: layout.floats.map((each) => (each.id === float ? { ...each, bounds } : each)),
        };
    },

    /** Set the shares of the parts of a split. */
    resize(layout: PaneLayout, at: PanePath, sizes: readonly number[]): PaneLayout {
        return mapTrees(layout, (root, float) =>
            float === at.float ? resizeAt(root, at.path, sizes) : root,
        );
    },

    /** Give the parts of a split even shares, of every split by default. */
    distribute(layout: PaneLayout, at?: PanePath): PaneLayout {
        // even out the parts of each split
        if (at === undefined) {
            return mapTrees(layout, evenOut);
        }
        const split = PaneLayout.node(layout, at);

        return split?.kind === "split"
            ? PaneLayout.resize(layout, at, evenSizes(split.children.length))
            : layout;
    },

    /** Read the node at a path. */
    node(layout: PaneLayout, at: PanePath): PaneNode | undefined {
        const tree = PaneLayout.trees(layout).find(({ float }) => float === at.float);

        return tree === undefined ? undefined : nodeAt(tree.root, at.path);
    },

    /** Read the float a pane is in, undefined side by side. */
    floatOf(layout: PaneLayout, pane: string): PaneFloat | undefined {
        return layout.floats.find(({ root }) => panesOf(root).some(({ id }) => id === pane));
    },

    /** Read where each pane is, only the one that covers the others. */
    placements(layout: PaneLayout): readonly PanePlacement[] {
        // cover the others
        const maximized =
            layout.maximized === undefined ? undefined : PaneLayout.pane(layout, layout.maximized);
        if (maximized !== undefined) {
            return [{ pane: maximized, box: WHOLE, height: layout.floats.length }];
        }

        return PaneLayout.trees(layout).flatMap(({ root, bounds, height }) =>
            placementsOf(root, bounds).map((each) => ({ ...each, height })),
        );
    },

    /** Read the lines between the parts of every split. */
    edges(layout: PaneLayout): readonly PaneEdge[] {
        return layout.maximized === undefined
            ? PaneLayout.trees(layout).flatMap(({ root, bounds, float }) =>
                  edgesOf(root, bounds, { float, path: [] }),
              )
            : [];
    },

    /** Read the share a pane takes beside all the others. */
    shareBeside(layout: PaneLayout, side: PaneSide): number {
        // take an even part of a split along the axis, else a half
        const { root } = layout;
        const isAlong = root.kind === "split" && root.direction === axisOf(side);

        return isAlong ? 1 / (root.children.length + 1) : 1 / 2;
    },

    /** Read the pane on a side of another, the nearest its middle. */
    neighbor(layout: PaneLayout, pane: string, side: PaneSide): PaneLeaf | undefined {
        // look across the side it shares with others
        const own = PaneLayout.floatOf(layout, pane)?.id ?? null;
        const tree = PaneLayout.trees(layout).find(({ float }) => float === own);
        const placements = tree === undefined ? [] : placementsOf(tree.root, tree.bounds);
        const from = placements.find((each) => each.pane.id === pane)?.box;
        if (from === undefined) {
            return undefined;
        }
        const isInline = side === "start" || side === "end";
        const near = (box: PaneBox): number =>
            isInline
                ? Math.abs(box.top + box.height / 2 - from.top - from.height / 2)
                : Math.abs(box.start + box.width / 2 - from.start - from.width / 2);
        const touching = placements.filter(({ box }) => {
            const isAlong = isInline
                ? box.top < from.top + from.height - EPSILON &&
                  box.top + box.height > from.top + EPSILON
                : box.start < from.start + from.width - EPSILON &&
                  box.start + box.width > from.start + EPSILON;
            const gap = {
                start: box.start + box.width - from.start,
                end: box.start - from.start - from.width,
                top: box.top + box.height - from.top,
                bottom: box.top - from.top - from.height,
            }[side];

            return isAlong && Math.abs(gap) < EPSILON;
        });

        return touching.toSorted((one, other) => near(one.box) - near(other.box))[0]?.pane;
    },
};

/** Read an item, one whose value is its id from text. */
function itemOf(item: string | PaneItem): PaneItem {
    return typeof item === "string" ? { id: item, value: item } : item;
}

/** Take an item out of a pane, selecting the one selected before it, else the one beside it. */
function withoutItem(pane: PaneLeaf, item: string): PaneLeaf {
    // keep the order the others were selected in
    const at = pane.items.findIndex(({ id }) => id === item);
    const items = pane.items.filter(({ id }) => id !== item);
    const recent = pane.recent.filter((id) => id !== item);
    const near = items[Math.min(at, items.length - 1)];

    return {
        ...pane,
        items,
        recent: recent.length === 0 && near !== undefined ? [near.id] : recent,
    };
}

/** Read the axis across a side. */
function axisOf(side: PaneSide): Axis {
    return side === "start" || side === "end" ? "horizontal" : "vertical";
}

/** Read whether a side comes before what it is a side of. */
function isBefore(side: PaneSide): boolean {
    return side === "start" || side === "top";
}

/** Read even shares of a number of parts. */
function evenSizes(count: number): readonly number[] {
    return Array.from({ length: count }, () => 1 / count);
}

/** List the panes of a node in the order they are read. */
function panesOf(node: PaneNode): readonly PaneLeaf[] {
    return node.kind === "leaf" ? [node] : node.children.flatMap((child) => panesOf(child));
}

/** Read where an item opens without a place: the end of the active pane. */
function placeIn(layout: PaneLayout): PanePlace {
    return { kind: "item", pane: layout.active };
}

/** Replace every tree. */
function mapTrees(
    layout: PaneLayout,
    change: (root: PaneNode, float: string | null) => PaneNode,
): PaneLayout {
    const root = change(layout.root, null);
    const floats = layout.floats.map((float) => ({ ...float, root: change(float.root, float.id) }));

    return layoutOf(root, floats, layout.active, layout.maximized, layout.empty);
}

/** Keep the panes of every tree that pass, leaving out a tree without any. */
function filterTrees(layout: PaneDraft, keeps: (pane: PaneLeaf) => boolean): PaneDraft {
    // keep the panes side by side, and the floats with panes
    const { root: given, ...rest } = layout;
    const root = given === undefined ? undefined : filterPanes(given, keeps);
    const floats = layout.floats.flatMap((float) => {
        const kept = filterPanes(float.root, keeps);

        return kept === undefined ? [] : [{ ...float, root: kept }];
    });

    return root === undefined ? { ...rest, floats } : { ...rest, root, floats };
}

/** Report whether the pane of a place is there. */
function isThere(layout: PaneLayout, place: PanePlace): boolean {
    return (
        place.kind === "float" ||
        place.pane === undefined ||
        PaneLayout.pane(layout, place.pane) !== undefined
    );
}

/** Read an id no pane or float of the layouts has. */
function freeId(layouts: readonly PaneDraft[], prefix: "pane" | "float"): string {
    // take the first number that is free
    const taken = new Set(
        layouts.flatMap((layout) => [
            ...panesIn(layout).map(({ id }) => id),
            ...layout.floats.map(({ id }) => id),
        ]),
    );
    let number = 1;
    while (taken.has(`${prefix}-${String(number)}`)) {
        number += 1;
    }

    return `${prefix}-${String(number)}`;
}

/** Insert an item among a pane's and select it. */
function insert(
    layout: PaneLayout,
    place: Extract<PanePlace, { kind: "item" }>,
    item: PaneItem,
): PaneLayout {
    // leave a layout without the pane
    const pane = PaneLayout.pane(layout, place.pane);
    if (pane === undefined) {
        return layout;
    }
    const items = pane.items.toSpliced(place.index ?? pane.items.length, 0, item);

    return PaneLayout.select(replace(layout, pane.id, { ...pane, items }), item.id);
}

/** Open an item in a pane of its own, beside another or all, or afloat. */
function apart(
    layout: PaneLayout,
    item: string | PaneItem,
    place?: Exclude<PanePlace, { kind: "item" }>,
): PaneLayout {
    // open at the end without a place
    const opened = itemOf(item);
    const id = freeId([layout], "pane");
    const pane: PaneLeaf = {
        kind: "leaf",
        id,
        items: [opened],
        recent: [opened.id],
    };
    const next = put(layout, pane, place ?? { kind: "side", side: "end" });

    return settle(PaneLayout.activate(next, id), layout);
}

/** Put a pane beside another or all, or afloat. */
function put(
    layout: PaneLayout,
    pane: PaneLeaf,
    place: Exclude<PanePlace, { kind: "item" }>,
): PaneLayout {
    // float it on top
    if (place.kind === "float") {
        const float = { id: freeId([layout], "float"), root: pane, bounds: place.bounds };

        return layoutOf(
            layout.root,
            [...layout.floats, float],
            layout.active,
            undefined,
            layout.empty,
        );
    }

    return splitAt(layout, pane, place);
}

/** Put a pane beside another, taking half of its room, or beside all, taking an even part. */
function splitAt(
    layout: PaneLayout,
    pane: PaneLeaf,
    place: Extract<PanePlace, { kind: "side" }>,
): PaneLayout {
    // go beside all of them
    const { root } = layout;
    const direction = axisOf(place.side);
    if (place.pane === undefined) {
        // take an even part
        const parts =
            root.kind === "split" && root.direction === direction ? root.children : [root];
        const sizes = root.kind === "split" && root.direction === direction ? root.sizes : [1];
        const share = 1 / (parts.length + 1);
        const rest = sizes.map((size) => size * (1 - share));

        return {
            ...layout,
            root: {
                kind: "split",
                direction,
                children: isBefore(place.side) ? [pane, ...parts] : [...parts, pane],
                sizes: isBefore(place.side) ? [share, ...rest] : [...rest, share],
            },
        };
    }

    // take half of the other's room
    const target = place.pane;
    const pair = (other: PaneLeaf): PaneSplit => ({
        kind: "split",
        direction,
        children: isBefore(place.side) ? [pane, other] : [other, pane],
        sizes: [0.5, 0.5],
    });

    return mapTrees(layout, (tree) =>
        simplify(mapPanes(tree, (each) => (each.id === target ? pair(each) : each))),
    );
}

/** Replace every pane of a node. */
function mapPanes(node: PaneNode, change: (pane: PaneLeaf) => PaneNode): PaneNode {
    return node.kind === "leaf"
        ? change(node)
        : { ...node, children: node.children.map((child) => mapPanes(child, change)) };
}

/** Replace one pane. */
function replace(layout: PaneLayout, id: string, next: PaneLeaf): PaneLayout {
    return mapTrees(layout, (root) => mapPanes(root, (pane) => (pane.id === id ? next : pane)));
}

/** Leave out one pane, the others in its split taking its room. */
function drop(layout: PaneLayout, id: string): PaneDraft {
    return filterTrees(layout, (pane) => pane.id !== id);
}

/** Leave out panes, and splits without parts, the rest taking their room in proportion. */
function filterPanes(node: PaneNode, keeps: (pane: PaneLeaf) => boolean): PaneNode | undefined {
    // keep or drop a pane
    if (node.kind === "leaf") {
        return keeps(node) ? node : undefined;
    }

    // share out the room of what goes
    const parts = node.children.flatMap((child, index) => {
        const kept = filterPanes(child, keeps);

        return kept === undefined ? [] : [{ kept, size: node.sizes[index] ?? 0 }];
    });
    const total = parts.reduce((sum, { size }) => sum + size, 0);

    return parts.length === 0
        ? undefined
        : simplify({
              ...node,
              children: parts.map(({ kept }) => kept),
              sizes: parts.map(({ size }) => size / total),
          });
}

/** Unwrap splits of one part, and splits in a split along the same axis. */
function simplify(node: PaneNode): PaneNode {
    // leave a pane
    if (node.kind === "leaf") {
        return node;
    }

    // take the parts of a split along the same axis in its place
    const parts = node.children.flatMap((each, index) => {
        const child = simplify(each);
        const size = node.sizes[index] ?? 0;

        return child.kind === "split" && child.direction === node.direction
            ? child.children.map((inner, place) => ({
                  node: inner,
                  size: size * (child.sizes[place] ?? 0),
              }))
            : [{ node: child, size }];
    });
    const [only] = parts;

    return parts.length === 1 && only !== undefined
        ? only.node
        : {
              ...node,
              children: parts.map((part) => part.node),
              sizes: parts.map(({ size }) => size),
          };
}

/** Build a layout, leaving out the covering pane without one. */
function layoutOf(
    root: PaneNode,
    floats: readonly PaneFloat[],
    active: string,
    maximized: string | undefined,
    empty: PaneLayout["empty"],
): PaneLayout {
    return { root, floats, active, ...(maximized === undefined ? {} : { maximized }), empty };
}

/** Read the shape of a pane, or of a split of them. */
function shapeOf(node: PaneNode): PaneShape {
    return node.kind === "leaf"
        ? "pane"
        : { direction: node.direction, parts: node.children.map(shapeOf), sizes: node.sizes };
}

/** Build a pane without items. */
function emptyPane(id: string): PaneLeaf {
    return { kind: "leaf", id, items: [], recent: [] };
}

/** Leave out panes without items where they close, and keep the first pane where none stays. */
function settle(layout: PaneDraft, before: PaneLayout): PaneLayout {
    // keep what has items, or every pane where empty ones stay
    const kept = filterTrees(layout, (pane) => pane.items.length > 0 || layout.empty === "keep");

    // keep a pane side by side: the first one there was, else a new one
    const first = layout.root === undefined ? undefined : firstPane(layout.root);
    const root = kept.root ?? first ?? emptyPane(freeId([before, layout], "pane"));
    const panes = panesIn({ ...kept, root });
    const has = (id: string | undefined): boolean => panes.some((pane) => pane.id === id);

    // keep the active and covering panes that are there, else activate the first
    const active =
        layout.active !== undefined && has(layout.active) ? layout.active : firstPane(root).id;
    const maximized = has(layout.maximized) ? layout.maximized : undefined;

    return layoutOf(root, kept.floats, active, maximized, layout.empty);
}

/** List the panes of a layout, also while a verb changes it. */
function panesIn(layout: PaneDraft): readonly PaneLeaf[] {
    const trees = [
        ...(layout.root === undefined ? [] : [layout.root]),
        ...layout.floats.map(({ root }) => root),
    ];

    return trees.flatMap((tree) => panesOf(tree));
}

/** Read the first pane of a node. */
function firstPane(node: PaneNode): PaneLeaf {
    return node.kind === "leaf"
        ? node
        : firstPane(present(node.children[0], "a split's first part"));
}

/** Read the node at a path. */
function nodeAt(node: PaneNode, path: readonly number[]): PaneNode | undefined {
    const [index, ...rest] = path;
    const child = index === undefined || node.kind === "leaf" ? undefined : node.children[index];

    return index === undefined ? node : child === undefined ? undefined : nodeAt(child, rest);
}

/** Set the shares of the split at a path. */
function resizeAt(node: PaneNode, path: readonly number[], sizes: readonly number[]): PaneNode {
    // leave a pane
    const [index, ...rest] = path;
    if (node.kind === "leaf") {
        return node;
    } else if (index === undefined) {
        return { ...node, sizes };
    }

    return {
        ...node,
        children: node.children.map((child, place) =>
            place === index ? resizeAt(child, rest, sizes) : child,
        ),
    };
}

/** Give the parts of every split even shares. */
function evenOut(node: PaneNode): PaneNode {
    return node.kind === "leaf"
        ? node
        : {
              ...node,
              children: node.children.map((child) => evenOut(child)),
              sizes: evenSizes(node.children.length),
          };
}

/** List the boxes of a split's parts. */
function boxesOf(split: Pick<PaneSplit, "direction" | "sizes">, box: PaneBox): readonly PaneBox[] {
    // line up one after the other
    let before = 0;

    return split.sizes.map((size) => {
        const at = before;
        before += size;

        return split.direction === "horizontal"
            ? { ...box, start: box.start + at * box.width, width: size * box.width }
            : { ...box, top: box.top + at * box.height, height: size * box.height };
    });
}

/** List where the panes of a node are. */
function placementsOf(node: PaneNode, box: PaneBox): readonly Omit<PanePlacement, "height">[] {
    // take the box, or share it out
    if (node.kind === "leaf") {
        return [{ pane: node, box }];
    }
    const boxes = boxesOf(node, box);

    return node.children.flatMap((child, index) => placementsOf(child, boxes[index] ?? box));
}

/** List the lines between the parts of a node's splits. */
function edgesOf(node: PaneNode, box: PaneBox, at: PanePath): readonly PaneEdge[] {
    // leave a pane
    if (node.kind === "leaf") {
        return [];
    }
    const { children, sizes, direction } = node;
    const boxes = boxesOf(node, box);
    const own = sizes.slice(0, -1).map((size, index): PaneEdge => {
        const [first, second] = [boxes[index] ?? box, boxes[index + 1] ?? box];
        const both =
            direction === "horizontal"
                ? { ...first, width: first.width + second.width }
                : { ...first, height: first.height + second.height };

        return {
            ...at,
            index,
            direction,
            box: both,
            share: size / (size + (sizes[index + 1] ?? 0)),
        };
    });
    const inner = children.flatMap((child, index) =>
        edgesOf(child, boxes[index] ?? box, { ...at, path: [...at.path, index] }),
    );

    return [...own, ...inner];
}

/** Write a length on the 24 grid to two decimals. */
function grid(length: number): string {
    return String(Math.round(length * 100) / 100);
}
