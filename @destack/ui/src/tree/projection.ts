import type { Accessor } from "@destack/view";
import type { Direction } from "@destack/locale";
import { present } from "@destack/schema";

/** A row of a tree laid out flat, in order: an item, or a heading that ends families. */
export type TreeRow =
    | {
          /** An item, which rows land under and between. */
          readonly kind: "item";
          /** The item's key. */
          readonly key: string;
          /** The depth below the top, zero at the top. */
          readonly depth: number;
          /** The key of its last child while its children are hidden, null for none or shown. */
          readonly lastChild: string | null;
          /** Whether its place is among the children of a parent, shown above it or not. */
          readonly isOrderedInParent: boolean;
      }
    | {
          /** A heading, which no family crosses. */
          readonly kind: "heading";
          /** The heading's key. */
          readonly key: string;
      };

/** An item row of a tree. */
type Item = Extract<TreeRow, { readonly kind: "item" }>;

/** Where a moved row lands: its parent and its siblings on each side. */
export interface TreeMove {
    /** The moved row's key. */
    readonly key: string;
    /**
     * The key of the row it lands under, null once it leaves its parent for the top.
     *
     * Undefined where it stays under its own parent: at the top already, or below another heading.
     */
    readonly parent: string | null | undefined;
    /** The key of the sibling before it, null at the start. */
    readonly previous: string | null;
    /** The key of the sibling after it, null at the end. */
    readonly next: string | null;
    /** The key of the heading above it, null in a tree without headings. */
    readonly heading: string | null;
}

/** The depths a moved row may take in a gap. */
export interface TreeDepths {
    /** The shallowest, the row after the gap's. */
    readonly min: number;
    /** The deepest, one below the item before the gap. */
    readonly max: number;
}

/** How moved rows nest: under the rows above them, or all at the top. */
export type TreeNesting = "tree" | "flat";

/** The gaps a row moves between in a flat tree, and where it lands at each depth. */
export class TreeProjection {
    /** The rows shown, in order. */
    readonly rows: Accessor<readonly TreeRow[]>;

    /** How moved rows nest. */
    readonly nesting: TreeNesting;

    /** List the rows that move with a row, such as the selection it is in. */
    readonly #targets: (key: string) => readonly string[];

    /** Project moves over rows shown in order, each alone by default. */
    constructor(
        rows: Accessor<readonly TreeRow[]>,
        nesting: TreeNesting,
        targets: (key: string) => readonly string[] = (key) => [key],
    ) {
        this.rows = rows;
        this.nesting = nesting;
        this.#targets = targets;
    }

    /** List the rows a move of a row takes, in order, without those under another of them. */
    moving(key: string): readonly string[] {
        return this.#families(key).map(({ at }) => this.#item(at).key);
    }

    /** Read the gap a moved row lands in: none inside moved rows, its place just below them. */
    gapOf(key: string, index: number): number | undefined {
        // refuse a gap among the children of a moved row
        const { at, end } = this.#family(key);
        if (this.#families(key).some((each) => index > each.at && index < each.end)) {
            return undefined;
        }

        return index === end ? at : index;
    }

    /** Read the gap after or before a gap that a moved row lands in, none past the ends. */
    gapBeside(key: string, index: number, direction: 1 | -1): number | undefined {
        // step past the moved row's children
        const { at, end } = this.#family(key);
        const forward = index === at ? end + 1 : index + 1;
        const backward = index - 1 === end ? at : index - 1;
        const next = direction > 0 ? forward : backward;

        return next < 0 || next > this.rows().length ? undefined : next;
    }

    /** Read the depths a moved row may take in a gap, bounded by the rows around it. */
    depths(key: string, index: number): TreeDepths {
        // read the rows around the gap, past the moved row and its children
        const { before, after } = this.#around(key, index);
        const max = this.nesting === "tree" && before?.kind === "item" ? before.depth + 1 : 0;

        return { min: after?.kind === "item" ? after.depth : 0, max };
    }

    /** Fit a depth within the depths a moved row may take in a gap. */
    depthIn(key: string, index: number, depth: number): number {
        const { min, max } = this.depths(key, index);

        return Math.min(Math.max(depth, min), max);
    }

    /** Report whether a row landing in a gap at a depth moves from where it stands. */
    isMove(key: string, index: number, depth: number): boolean {
        // refuse a place at the top to a row that stays under a parent ordering it
        const families = this.#families(key);
        const items = families.map(({ at }) => this.#item(at));
        const isOrdered = items.some((item) => item.isOrderedInParent);
        if (depth === 0 && isOrdered && !this.#isLeaving(key, index)) {
            return false;
        }

        // compare the depth, and the order of the rows
        const rows = this.rows();
        const { previous } = this.#around(key, index);
        const moved = families.flatMap(({ at, end }) => rows.slice(at, end));
        const isReordered = [...previous, ...moved].some((row, each) => row !== rows[each]);

        return isReordered || items.some((item) => depth !== item.depth);
    }

    /** Read where a row lands in a gap at a depth: under the nearest row a level up. */
    place(key: string, index: number, depth: number): TreeMove {
        // land below the last heading, among the items after it
        const { previous: earlier, after } = this.#around(key, index);
        const start = earlier.findLastIndex((row) => row.kind === "heading");
        const items = earlier.slice(start + 1).filter((row): row is Item => row.kind === "item");

        // read the parent and the previous sibling, past top rows a parent orders
        const parent = items.findLast((row) => row.depth < depth);
        const previous = items.findLast(
            (row) => row.depth <= depth && (depth > 0 || !row.isOrderedInParent),
        );
        const sibling = (row: TreeRow | undefined): string | null =>
            row?.kind === "item" && row.depth === depth ? row.key : null;

        // land after the hidden children of a parent right above, as its last child
        const last = previous !== undefined && previous === parent ? parent.lastChild : null;

        // clear the parent at the top only where the row leaves it
        const top = this.#isLeaving(key, index) ? null : undefined;

        return {
            key,
            parent: parent !== undefined && depth > 0 ? parent.key : top,
            previous: sibling(previous) ?? last,
            next: sibling(after),
            heading: earlier[start]?.key ?? null,
        };
    }

    /** Read where a row lands a place up or down, at the shallowest depth the gap allows. */
    step(key: string, direction: 1 | -1): TreeMove | undefined {
        // land in the gap past the rows that move, nesting only where the gap asks for it
        const moving = this.moving(key);
        const edge = present(moving.at(direction > 0 ? -1 : 0), `the rows that move with '${key}'`);
        const index = this.gapBeside(edge, this.#indexOf(edge), direction);
        if (index === undefined) {
            return undefined;
        }
        const depth = this.depths(key, index).min;

        return this.isMove(key, index, depth) ? this.place(key, index, depth) : undefined;
    }

    /** Read where a row lands for an arrow: up, down, or a level in or out along the text. */
    move(
        key: string,
        arrow: "up" | "down" | "left" | "right",
        text: Direction,
    ): TreeMove | undefined {
        // step up and down, nest sideways
        if (arrow === "up" || arrow === "down") {
            return this.step(key, arrow === "up" ? -1 : 1);
        }
        const inward = text === "rtl" ? "left" : "right";

        return this.nest(key, arrow === inward ? 1 : -1);
    }

    /** Read where a row lands a level deeper or shallower, none at a bound or for a hidden row. */
    nest(key: string, direction: 1 | -1): TreeMove | undefined {
        // skip a hidden or removed row
        const index = this.rows().findIndex((row) => row.key === key);
        if (index === -1) {
            return undefined;
        }

        // stay in the row's own gap, within the depths it allows
        const depth = this.depthIn(key, index, this.#item(index).depth + direction);

        return this.isMove(key, index, depth) ? this.place(key, index, depth) : undefined;
    }

    /** Read a shown row's index and the index of the first row after its children. */
    #family(key: string): { readonly at: number; readonly end: number } {
        // end at the first heading, or the first item as shallow as the row
        const rows = this.rows();
        const at = this.#indexOf(key);
        const { depth } = this.#item(at);
        const after = rows
            .slice(at + 1)
            .findIndex((row) => row.kind === "heading" || row.depth <= depth);

        return { at, end: after === -1 ? rows.length : at + 1 + after };
    }

    /** Read the shown rows that move with a row, each with its children, in order. */
    #families(key: string): readonly { readonly at: number; readonly end: number }[] {
        // find the rows shown, the row itself among them
        const targets = new Set([key, ...this.#targets(key)]);
        const found = this.rows()
            .filter((row) => row.kind === "item" && targets.has(row.key))
            .map((row) => this.#family(row.key));

        // leave out a row under another one that moves
        return found.filter(({ at }) => !found.some((each) => at > each.at && at < each.end));
    }

    /** Report whether a row landing at the top in a gap leaves the parent shown above it. */
    #isLeaving(key: string, index: number): boolean {
        // compare the headings above each moved row and above the gap
        const headingAt = (end: number) =>
            this.rows()
                .slice(0, end)
                .findLast((row) => row.kind === "heading");

        return this.#families(key).some(
            ({ at }) => this.#item(at).depth > 0 && headingAt(at) === headingAt(index),
        );
    }

    /** Read the rows before a gap and the row after it, past the moved rows and their children. */
    #around(
        key: string,
        index: number,
    ): {
        readonly previous: readonly TreeRow[];
        readonly before: TreeRow | undefined;
        readonly after: TreeRow | undefined;
    } {
        // leave the moved rows and their children out of both sides
        const rows = this.rows();
        const families = this.#families(key);
        const isMoving = (each: number) => families.some(({ at, end }) => each >= at && each < end);
        const previous = rows.slice(0, index).filter((_, each) => !isMoving(each));
        const after = rows.slice(index).find((_, each) => !isMoving(index + each));

        return { previous, before: previous.at(-1), after };
    }

    /** Read the item at an index of the shown rows, refusing a heading, which never moves. */
    #item(index: number): Item {
        const row = this.rows()[index];
        if (row === undefined) {
            throw new RangeError(`tree row at '${String(index)}' is not shown`);
        } else if (row.kind === "heading") {
            throw new TypeError(`tree row '${row.key}' is a heading, which never moves`);
        }

        return row;
    }

    /** Read the index of a shown row, refusing a row the folds hide. */
    #indexOf(key: string): number {
        const index = this.rows().findIndex((row) => row.key === key);
        if (index === -1) {
            throw new RangeError(`tree row '${key}' moved while not shown`);
        }

        return index;
    }
}
