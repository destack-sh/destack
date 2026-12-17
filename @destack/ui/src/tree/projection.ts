import type { Accessor } from "@destack/view";

/** A row of a tree laid out flat, in the order it shows. */
export interface TreeRow {
    /** The row's key. */
    readonly key: string;
    /** The depth below the top, zero at the top. */
    readonly depth: number;
    /** Whether rows may land under it now: it has no children, or they show. */
    readonly isOpen: boolean;
}

/** Where a moved row lands: its parent and its siblings on each side. */
export interface TreeMove {
    /** The moved row's key. */
    readonly key: string;
    /** The key of the row it lands under, null at the top. */
    readonly parent: string | null;
    /** The key of the sibling before it, null at the start. */
    readonly previous: string | null;
    /** The key of the sibling after it, null at the end. */
    readonly next: string | null;
}

/** The depths a moved row may take in a gap. */
export interface TreeDepths {
    /** The shallowest, the row after the gap's. */
    readonly min: number;
    /** The deepest, one below the row before the gap where that row is open. */
    readonly max: number;
}

/** The gaps a row moves between in a flat tree, and where it lands at each depth. */
export class TreeProjection {
    /** The rows shown, in order. */
    readonly rows: Accessor<readonly TreeRow[]>;

    /** Project moves over rows shown in order. */
    constructor(rows: Accessor<readonly TreeRow[]>) {
        this.rows = rows;
    }

    /** Read the gap a moved row lands in: none inside its children, its place just below them. */
    gapOf(key: string, index: number): number | undefined {
        // find the row and the rows under it, which follow it until a row as shallow
        const { at, end } = this.#family(key);
        if (index > at && index < end) {
            return undefined;
        }

        return index === end ? at : index;
    }

    /** Read the gap after or before a gap that a moved row lands in, none past the ends. */
    gapBeside(key: string, index: number, direction: 1 | -1): number | undefined {
        // step past the moved row's children, the gap below them being its own place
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
        const deepest = before === undefined ? 0 : before.depth + (before.isOpen ? 1 : 0);

        return { min: after?.depth ?? 0, max: deepest };
    }

    /** Fit a depth within the depths a moved row may take in a gap. */
    depthIn(key: string, index: number, depth: number): number {
        const { min, max } = this.depths(key, index);

        return Math.min(Math.max(depth, min), max);
    }

    /** Report whether a row landing in a gap at a depth moves from where it stands. */
    isMove(key: string, index: number, depth: number): boolean {
        const { at } = this.#family(key);

        return index !== at || depth !== this.#row(at).depth;
    }

    /** Read where a row lands in a gap at a depth: under the nearest row a level up. */
    place(key: string, index: number, depth: number): TreeMove {
        // take the nearest row a level up as the parent, and the nearest at the depth as the previous
        const { previous: earlier, after } = this.#around(key, index);
        const parent = earlier.findLast((row) => row.depth < depth);
        const previous = earlier.findLast((row) => row.depth <= depth);
        const sibling = (row: TreeRow | undefined): string | null =>
            row !== undefined && row.depth === depth ? row.key : null;

        return {
            key,
            parent: parent === undefined || depth === 0 ? null : parent.key,
            previous: sibling(previous),
            next: sibling(after),
        };
    }

    /** Read where a row lands a place up or down, at the shallowest depth the gap allows. */
    step(key: string, direction: 1 | -1): TreeMove | undefined {
        // land in the next gap, nesting only where the gap asks for it
        const index = this.gapBeside(key, this.#indexOf(key), direction);

        return index === undefined
            ? undefined
            : this.place(key, index, this.depths(key, index).min);
    }

    /** Read where a row lands a level deeper or shallower in its own place, none at a bound. */
    nest(key: string, direction: 1 | -1): TreeMove | undefined {
        // stay in the row's own gap, within the depths it allows
        const index = this.#indexOf(key);
        const depth = this.depthIn(key, index, this.#row(index).depth + direction);

        return this.isMove(key, index, depth) ? this.place(key, index, depth) : undefined;
    }

    /** Read a shown row's index and the index of the first row after its children. */
    #family(key: string): { readonly at: number; readonly end: number } {
        // end at the first row as shallow as the row
        const rows = this.rows();
        const at = this.#indexOf(key);
        const depth = this.#row(at).depth;
        const after = rows.slice(at + 1).findIndex((row) => row.depth <= depth);

        return { at, end: after === -1 ? rows.length : at + 1 + after };
    }

    /** Read the rows before a gap and the row after it, past a moved row and its children. */
    #around(
        key: string,
        index: number,
    ): {
        readonly previous: readonly TreeRow[];
        readonly before: TreeRow | undefined;
        readonly after: TreeRow | undefined;
    } {
        // leave the moved row and its children out of both sides
        const rows = this.rows();
        const { at, end } = this.#family(key);
        const previous = rows.slice(0, index).filter((_, each) => each < at || each >= end);
        const after = rows.slice(index).find((_, each) => index + each < at || index + each >= end);

        return { previous, before: previous.at(-1), after };
    }

    /** Read the row at an index of the shown rows. */
    #row(index: number): TreeRow {
        const row = this.rows()[index];
        if (row === undefined) {
            throw new RangeError(`tree row at '${String(index)}' is not shown`);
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
