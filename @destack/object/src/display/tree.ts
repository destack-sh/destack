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
const treeDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("tree"),
    /** The field with each object's identifier, which parents point to. */
    id: schema.string().min(1),
    /** The field with the parent's key, or a reference to the parent. */
    parent: schema.string().min(1),
});
/** Objects nested under the object their parent field points to. */
export type ObjectTreeDisplay = schema.Infer<typeof treeDisplay>;

/** The empty last-sibling path shared by every root row. */
const EMPTY_LAST: readonly boolean[] = [];

/** Objects nested under the object their parent field points to. */
export const ObjectTreeDisplay = Object.assign(treeDisplay, {
    /** Order objects depth first under their parents, one without a parent among them a root. */
    nest<Row extends JsonObject>(display: ObjectTreeDisplay, rows: readonly Row[]): TreeRow<Row>[] {
        // index every row's key once
        const { id, parent: parentField } = display;
        const keys = new Set<string>();
        const entries: { readonly row: Row; readonly key: string }[] = [];
        for (const row of rows) {
            const key = keyOf(row[id]);
            keys.add(key);
            entries.push({ row, key });
        }

        // group the objects under their parents
        const children = new Map<string, { readonly row: Row; readonly key: string }[]>();
        const roots: { readonly row: Row; readonly key: string }[] = [];
        for (const entry of entries) {
            const parent = entry.row[parentField];
            const parentKey = parent === null || parent === undefined ? undefined : keyOf(parent);
            if (parentKey === undefined || !keys.has(parentKey)) {
                roots.push(entry);
            } else {
                const siblings = children.get(parentKey);
                if (siblings === undefined) {
                    children.set(parentKey, [entry]);
                } else {
                    siblings.push(entry);
                }
            }
        }

        // place each root's subtree
        const nested: TreeRow<Row>[] = [];
        for (const root of roots) {
            placeBelow(root.row, root.key, EMPTY_LAST, children, nested);
        }

        return nested;
    },
});

/** Place an object and its subtree depth first below the levels above it. */
function placeBelow<Row extends JsonObject>(
    row: Row,
    key: string,
    isLast: readonly boolean[],
    children: ReadonlyMap<string, readonly { readonly row: Row; readonly key: string }[]>,
    nested: TreeRow<Row>[],
): void {
    // place the object, then each child one level below it
    nested.push({ row, isLast });
    const below = children.get(key);
    if (below === undefined) {
        return;
    }
    const last = below.length - 1;
    let index = 0;
    for (const child of below) {
        placeBelow(child.row, child.key, [...isLast, index === last], children, nested);
        index += 1;
    }
}

/** Read a key or parent value as the text the tree matches by, a reference by its object's id. */
function keyOf(value: JsonValue | undefined): string {
    // return primitive string and number keys directly
    if (typeof value === "string") {
        return value;
    } else if (typeof value === "number") {
        return String(value);
    }

    // match a reference field by the id of the object it refers to
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        const reference = ObjectReference.safeParse(value).data;
        if (reference !== undefined) {
            return reference.id;
        }
    }

    return JSON.stringify(value);
}
