import { schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { real, text } from "./column.ts";
import { Composite } from "./composite.ts";
import { Variant } from "./variant.ts";
import { defineTable, TABLE } from "./table.ts";

/** A point's schema. */
const point = schema.object({ x: schema.number(), y: schema.number() });

/** An object's package, type, scope and identifier. */
const reference = schema.object({
    packageId: schema.string().min(1),
    type: schema.string().min(1),
    scope: schema.string().min(1),
    id: schema.string().min(1),
});

/** Store a point under a prefix, absent when its x is. */
function stored(prefix: string, key?: "x") {
    return new Composite({
        schema: point,
        parts: { x: `${prefix}X`, y: `${prefix}Y` },
        ...(key === undefined ? {} : { key }),
    });
}

/** An arrow's end: free at a point, or bound to a shape at an anchor in its box. */
const end = new Variant({
    schema: schema.discriminatedUnion("kind", [
        schema.object({ kind: schema.literal("free"), point }),
        schema.object({
            kind: schema.literal("bound"),
            shape: reference,
            anchor: point,
        }),
    ]),
    tag: "kind",
    column: "formPathEndKind",
    members: {
        free: new Composite({
            schema: schema.object({ point }),
            parts: { point: stored("formPathEndFreePoint", "x") },
        }),
        bound: new Composite({
            schema: schema.object({ shape: reference, anchor: point }),
            parts: {
                shape: new Composite({
                    schema: reference,
                    parts: { scope: "formPathEndBoundShapeScope", id: "formPathEndBoundShapeId" },
                    constants: { packageId: () => "canvas", type: () => "shape" },
                    key: "id",
                }),
                anchor: stored("formPathEndBoundAnchor", "x"),
            },
        }),
    },
});

/** What a shape is: a box of a geometry, a path to an end, an embedded object, or a group. */
const form = new Variant({
    schema: schema.discriminatedUnion("kind", [
        schema.object({ kind: schema.literal("box"), geo: schema.string() }),
        schema.object({
            kind: schema.literal("path"),
            end: end.schema,
        }),
        schema.object({ kind: schema.literal("embed"), object: reference }),
        schema.object({ kind: schema.literal("group") }),
    ]),
    tag: "kind",
    column: "formKind",
    members: {
        box: new Composite({
            schema: schema.object({ geo: schema.string() }),
            parts: { geo: "formBoxGeo" },
        }),
        path: new Composite({ schema: schema.object({ end: end.schema }), parts: { end } }),
        embed: new Composite({
            schema: schema.object({ object: reference }),
            parts: {
                object: new Composite({
                    schema: reference,
                    parts: {
                        packageId: "formEmbedObjectPackageId",
                        type: "formEmbedObjectType",
                        scope: "formEmbedObjectScope",
                        id: "formEmbedObjectId",
                    },
                    key: "id",
                }),
            },
        }),
        group: new Composite({ schema: schema.object({}), parts: {} }),
    },
});

/** Shapes on a canvas: a position, and what each is. */
const shapes = defineTable(
    "variant_shape",
    {
        id: text("id").primaryKey(),
        positionX: real("position_x").notNull(),
        positionY: real("position_y").notNull(),
        formKind: text("form_kind").notNull(),
        formBoxGeo: text("form_box_geo"),
        formPathEndKind: text("form_path_end_kind"),
        formPathEndFreePointX: real("form_path_end_free_point_x"),
        formPathEndFreePointY: real("form_path_end_free_point_y"),
        formPathEndBoundShapeScope: text("form_path_end_bound_shape_scope"),
        formPathEndBoundShapeId: text("form_path_end_bound_shape_id"),
        formPathEndBoundAnchorX: real("form_path_end_bound_anchor_x"),
        formPathEndBoundAnchorY: real("form_path_end_bound_anchor_y"),
        formEmbedObjectPackageId: text("form_embed_object_package_id"),
        formEmbedObjectType: text("form_embed_object_type"),
        formEmbedObjectScope: text("form_embed_object_scope"),
        formEmbedObjectId: text("form_embed_object_id"),
    },
    { composites: { position: stored("position", "x"), form } },
)[TABLE];

/** The columns of a row, each null. */
const empty = Object.fromEntries(shapes.entries.map(([column]) => [column, null]));

/** A task the embed shapes place. */
const task = { packageId: "tasks", type: "task", scope: "space-1", id: "task-1" };

/** An arrow from the origin, bound to the middle of shape 2's left edge. */
const arrow = {
    id: "shape-1",
    position: { x: 0, y: 0 },
    form: {
        kind: "path",
        end: {
            kind: "bound",
            shape: { packageId: "canvas", type: "shape", scope: "space-1", id: "shape-2" },
            anchor: { x: 0, y: 0.5 },
        },
    },
};

test("write and read variant values", () => {
    // store an arrow, an embed and a group, each clearing every other kind's columns
    const rows = [
        shapes.row(arrow),
        shapes.row({
            id: "shape-3",
            position: { x: 10, y: 20 },
            form: { kind: "embed", object: task },
        }),
        shapes.row({ id: "shape-4", position: { x: 1, y: 2 }, form: { kind: "group" } }),
    ];

    expect(rows).toEqual([
        {
            ...empty,
            id: "shape-1",
            positionX: 0,
            positionY: 0,
            formKind: "path",
            formPathEndKind: "bound",
            formPathEndBoundShapeScope: "space-1",
            formPathEndBoundShapeId: "shape-2",
            formPathEndBoundAnchorX: 0,
            formPathEndBoundAnchorY: 0.5,
        },
        {
            ...empty,
            id: "shape-3",
            positionX: 10,
            positionY: 20,
            formKind: "embed",
            formEmbedObjectPackageId: "tasks",
            formEmbedObjectType: "task",
            formEmbedObjectScope: "space-1",
            formEmbedObjectId: "task-1",
        },
        { ...empty, id: "shape-4", positionX: 1, positionY: 2, formKind: "group" },
    ]);

    // read each row back as the value written
    expect(rows.map((row) => shapes.record(row))).toEqual([
        arrow,
        { id: "shape-3", position: { x: 10, y: 20 }, form: { kind: "embed", object: task } },
        { id: "shape-4", position: { x: 1, y: 2 }, form: { kind: "group" } },
    ]);
});

test("refuse invalid variant values", () => {
    expect([
        refused(() => shapes.row({ form: { kind: "circle" } })),
        refused(() => shapes.row({ form: { geo: "ellipse" } })),
        refused(() => shapes.row({ form: { kind: "box" } })),
        refused(() => shapes.row({ form: "box" })),
        refused(() =>
            shapes.row({ form: { ...arrow.form, end: { kind: "bound", anchor: { x: 0, y: 0 } } } }),
        ),
    ]).toEqual([
        "TypeError: value of 'form' is invalid: its 'kind' must be one of 'box', 'path', 'embed', 'group'",
        "TypeError: value of 'form' is invalid: its 'kind' must be one of 'box', 'path', 'embed', 'group'",
        String(form.schema.safeParse({ kind: "box" }).error),
        "TypeError: value of 'form' is invalid: must be an object",
        String(
            form.schema.safeParse({ ...arrow.form, end: { kind: "bound", anchor: { x: 0, y: 0 } } })
                .error,
        ),
    ]);
});

test("write variant conditions", () => {
    expect([
        shapes.condition({ form: { kind: "group" } }),
        shapes.condition({ form: { kind: { in: ["box", "group"] } } }),
        shapes.condition({ form: { kind: "box", geo: "ellipse" } }),
        shapes.condition({ form: { kind: "embed", object: { id: "task-1" } } }),
        shapes.condition({ form: { isNotNull: true } }),
        shapes.condition({ position: { x: { gt: 0 } } }),
    ]).toEqual([
        { AND: [{ formKind: "group" }] },
        { AND: [{ formKind: { in: ["box", "group"] } }] },
        { AND: [{ AND: [{ formKind: "box" }, { formBoxGeo: "ellipse" }] }] },
        { AND: [{ AND: [{ formKind: "embed" }, { AND: [{ formEmbedObjectId: "task-1" }] }] }] },
        { AND: [{ formKind: { isNotNull: true } }] },
        { AND: [{ positionX: { gt: 0 } }] },
    ]);
});

test("refuse a condition without its kind", async () => {
    expect([
        await refusal(() => shapes.condition({ form: { geo: "ellipse" } })),
        await refusal(() => shapes.condition({ form: { in: ["box"] } })),
        await refusal(() => shapes.condition({ form: { isNull: false } })),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "QUERY_INVALID",
            "condition of 'form' is invalid: its 'kind' must be one of 'box', 'path', 'embed', 'group'",
        ],
        ["BAD_REQUEST", "QUERY_INVALID", "condition of 'form' is invalid: must be an object"],
        ["BAD_REQUEST", "QUERY_INVALID", "condition of 'form' is invalid: 'isNull' must be true"],
    ]);
});

test("locate variant parts", () => {
    // read each part's column by its path, and each column's part by its path
    expect({
        columns: ["kind", "geo", "end.kind", "end.shape.id", "end.anchor.y", "object.type"].map(
            (path) => form.column(path),
        ),
        paths: [
            "formKind",
            "formBoxGeo",
            "formPathEndBoundShapeId",
            "formEmbedObjectType",
            "id",
        ].map((column) => form.locate(column)),
        compared: shapes.compare("formPathEndBoundShapeId", "shape-2"),
        operand: shapes.condition({ id: { ne: { field: "form.end.shape.id" } } }),
    }).toEqual({
        columns: [
            "formKind",
            "formBoxGeo",
            "formPathEndKind",
            "formPathEndBoundShapeId",
            "formPathEndBoundAnchorY",
            "formEmbedObjectType",
        ],
        paths: ["kind", "geo", "end.shape.id", "object.type", undefined],
        compared: { form: { kind: "path", end: { kind: "bound", shape: { id: "shape-2" } } } },
        operand: { id: { ne: { field: "formPathEndBoundShapeId" } } },
    });
});

test("require each kind's stored parts", () => {
    // take a whole arrow and no value, and refuse a bound end without its anchor
    const written = shapes.row(arrow);
    shapes.requireStored(written);
    shapes.requireStored({ formKind: null });
    expect([
        refused(() => shapes.requireStored({ ...written, formPathEndBoundAnchorY: null })),
        refused(() => shapes.requireStored({ ...written, formPathEndKind: null })),
    ]).toEqual([
        "TypeError: value of 'form.end' is invalid: its column 'formPathEndBoundAnchorY' is missing",
        "TypeError: value of 'form' is invalid: its column 'formPathEndKind' is missing",
    ]);
});

test("check each kind's columns", () => {
    // allow no kind with no parts, or each kind with its required parts and no other kind's
    const columns = (kind: string) => form.members[kind]?.columns ?? [];
    const others = (kind: string) =>
        ["box", "path", "embed", "group"].filter((each) => each !== kind).flatMap(columns);

    expect(form.checks).toEqual({
        formKind: {
            OR: [
                { AND: form.columns.map(isNull) },
                {
                    AND: [
                        { formKind: "box" },
                        isNotNull("formBoxGeo"),
                        ...others("box").map(isNull),
                    ],
                },
                {
                    AND: [
                        { formKind: "path" },
                        isNotNull("formPathEndKind"),
                        ...others("path").map(isNull),
                    ],
                },
                {
                    AND: [
                        { formKind: "embed" },
                        ...["PackageId", "Type", "Scope", "Id"].map((part) =>
                            isNotNull(`formEmbedObject${part}`),
                        ),
                        ...others("embed").map(isNull),
                    ],
                },
                { AND: [{ formKind: "group" }, ...others("group").map(isNull)] },
            ],
        },
        formPathEndKind: {
            OR: [
                { AND: end.columns.map(isNull) },
                {
                    AND: [
                        { formPathEndKind: "free" },
                        ...["X", "Y"].map((axis) => isNotNull(`formPathEndFreePoint${axis}`)),
                        ...(end.members["bound"]?.columns ?? []).map(isNull),
                    ],
                },
                {
                    AND: [
                        { formPathEndKind: "bound" },
                        ...["formPathEndBoundShapeScope", "formPathEndBoundShapeId"].map(isNotNull),
                        ...["X", "Y"].map((axis) => isNotNull(`formPathEndBoundAnchor${axis}`)),
                        ...(end.members["free"]?.columns ?? []).map(isNull),
                    ],
                },
            ],
        },
    });
});

/** Check a column is empty. */
function isNull(column: string) {
    return { [column]: { isNull: true } };
}

/** Check a column has a value. */
function isNotNull(column: string) {
    return { [column]: { isNotNull: true } };
}

/** Report what an act threw, or that it was accepted. */
function refused(act: () => unknown): string {
    try {
        act();

        return "accepted";
    } catch (error) {
        return String(error);
    }
}
