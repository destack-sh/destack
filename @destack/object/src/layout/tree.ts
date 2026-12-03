import { type JsonObject, type JsonValue, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";

/** One object of a tree in depth-first order, with its last-sibling path. */
export interface TreeRow<Row extends JsonObject = JsonObject> {
    /** The object. */
    readonly row: Row;
    /** Whether the object and each ancestor below the root is the last of its siblings. */
    readonly isLast: readonly boolean[];
}

/** Objects nested under the object their parent field points to. */
const treeLayout = schema.object({
    /** The kind. */
    kind: schema.literal("tree"),
    /** The field with each object's identifier, which parents point to. */
    id: schema.string().min(1),
    /** The field with the parent's key, or a reference to the parent. */
    parent: schema.string().min(1),
});
/** Objects nested under the object their parent field points to. */
export type ObjectTreeLayout = schema.Infer<typeof treeLayout>;

/** Objects nested under the object their parent field points to. */
export const ObjectTreeLayout = Object.assign(treeLayout, {
    /** Order objects depth first under their parents, one without a parent among them a root. */
    nest<Row extends JsonObject>(layout: ObjectTreeLayout, rows: readonly Row[]): TreeRow<Row>[] {
        // group the objects under their parents
        const keys = new Set(rows.map((row) => keyOf(row[layout.id])));
        const children = new Map<string, Row[]>();
        const roots: Row[] = [];
        for (const row of rows) {
            const parent = row[layout.parent];
            const isRoot = parent === null || parent === undefined || !keys.has(keyOf(parent));
            if (isRoot) {
                roots.push(row);
            } else {
                const siblings = children.get(keyOf(parent)) ?? [];
                siblings.push(row);
                children.set(keyOf(parent), siblings);
            }
        }

        // place each root's subtree
        const nested: TreeRow<Row>[] = [];
        for (const root of roots) {
            placeBelow(layout, root, [], children, nested);
        }

        return nested;
    },
});

/** Place an object and its subtree depth first below the levels above it. */
function placeBelow<Row extends JsonObject>(
    layout: ObjectTreeLayout,
    row: Row,
    isLast: readonly boolean[],
    children: ReadonlyMap<string, readonly Row[]>,
    nested: TreeRow<Row>[],
): void {
    // place the object, then each child one level below it
    nested.push({ row, isLast });
    const below = children.get(keyOf(row[layout.id])) ?? [];
    for (const [index, child] of below.entries()) {
        placeBelow(layout, child, [...isLast, index === below.length - 1], children, nested);
    }
}

/** Read a key or parent value as the text the tree matches by, a reference by its object's id. */
function keyOf(value: JsonValue | undefined): string {
    // match a reference field by the id of the object it refers to
    const reference = ObjectReference.safeParse(value).data;
    const key = reference === undefined ? value : reference.id;

    return typeof key === "string" || typeof key === "number" ? String(key) : JSON.stringify(key);
}
