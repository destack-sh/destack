import { principal } from "@destack/access";
import { eq } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import {
    ActionInput,
    defineObject,
    definePackage,
    field,
    Place,
    selected,
    shareable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** A point in a canvas's space. */
const point = field.struct({ x: field.number(), y: field.number() });

/** Notes, which shapes place on a canvas. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), get: method.get() }),
);

/** Shapes on a canvas: a box, a path to an end, a placed note, or a group. */
const shape = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: [principal.space],
        fields: {
            position: point,
            form: field
                .variant({
                    box: {
                        title: t`Box`,
                        icon: "square",
                        members: { geo: field.enum(["rectangle", "ellipse"]) },
                    },
                    path: {
                        title: t`Path`,
                        icon: "spline",
                        members: {
                            points: field.json(schema.array(schema.number())),
                            end: field.variant({
                                free: { title: t`Free`, members: { point } },
                                bound: {
                                    title: t`Bound`,
                                    members: { note: field.reference(() => note), anchor: point },
                                },
                            }),
                        },
                    },
                    embed: {
                        title: t`Embed`,
                        members: { object: field.reference([note]).inverse("placements") },
                    },
                    group: { title: t`Group`, icon: "group", members: {} },
                })
                .labeled(t`form`),
            size: field.struct({ width: field.number(), height: field.number() }).optional(),
        },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create(),
        get: method.get(),
        update: method.update(),
    }),
);

/** Labels, plain with a margin unless given others. */
const label = defineObject(
    {
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
        scope: [principal.space],
        fields: {
            kind: field
                .variant({
                    plain: { title: t`Plain`, members: { weight: field.integer() } },
                    counter: { title: t`Counter`, members: { step: field.integer().default(1) } },
                })
                .default({ kind: "plain", weight: 400 }),
            margin: field
                .struct({ top: field.integer(), side: field.integer() })
                .default({ top: 8, side: 16 }),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), get: method.get() }),
);

/** Shapes beside the platform's own types. */
const canvasPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), note, shape, label],
});

test("write and read structs and variants", async () => {
    // serve alice's space with a note
    await using objects = await TestObjectStore.open({
        packages: [canvasPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const canvas = objects.as(users.alice).client(canvasPackage);
    const { scope } = objects;
    const idea = await canvas.note.create({ scope, title: "Idea" });
    const placed = {
        packageId: note.policy.definition.packageId,
        type: "note",
        scope,
        id: idea.id,
    };

    // draw a box, an arrow bound to the note, and the note placed on the canvas
    const box = await canvas.shape.create({
        scope,
        position: { x: 0, y: 0 },
        form: { kind: "box", geo: "ellipse" },
        size: { width: 100, height: 50 },
    });
    const arrow = await canvas.shape.create({
        scope,
        position: { x: 10, y: 20 },
        form: {
            kind: "path",
            points: [1, 2, 3],
            end: { kind: "bound", note: { scope, id: idea.id }, anchor: { x: 0, y: 0.5 } },
        },
    });
    const embed = await canvas.shape.create({
        scope,
        position: { x: 200, y: 0 },
        form: { kind: "embed", object: placed },
    });

    // turn the box into a group, which clears its geometry
    await canvas.shape.update({ scope, id: box.id, form: { kind: "group" } });

    expect({
        box: await canvas.shape
            .get({ scope, id: box.id })
            .then(({ position, form, size }) => ({ position, form, size })),
        arrow: (await canvas.shape.get({ scope, id: arrow.id })).form,
        embed: (await canvas.shape.get({ scope, id: embed.id })).form,
        ellipses: await canvas.shape.findMany({ scope, where: { form: { kind: "box" } } }),
        groups: (await canvas.shape.findMany({ scope, where: { form: { kind: "group" } } })).map(
            (each) => each.id,
        ),
        right: (await canvas.shape.findMany({ scope, where: { position: { x: { gt: 5 } } } }))
            .map((each) => each.id)
            .toSorted(),
        placements: await canvas.note
            .get({ scope, id: idea.id }, { with: { placements: true } })
            .then(({ placements }) => placements.map((each) => each.id)),
    }).toEqual({
        box: {
            position: { x: 0, y: 0 },
            form: { kind: "group" },
            size: { width: 100, height: 50 },
        },
        arrow: {
            kind: "path",
            points: [1, 2, 3],
            end: {
                kind: "bound",
                note: {
                    packageId: note.policy.definition.packageId,
                    type: "note",
                    scope,
                    id: idea.id,
                },
                anchor: { x: 0, y: 0.5 },
            },
        },
        embed: { kind: "embed", object: placed },
        ellipses: [],
        groups: [box.id],
        right: [arrow.id, embed.id].toSorted(),
        placements: [embed.id],
    });
});

test("create a variant and a struct at their defaults", async () => {
    // serve alice's space
    await using objects = await TestObjectStore.open({
        packages: [canvasPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const canvas = objects.as(users.alice).client(canvasPackage);
    const { scope } = objects;

    // create a label without a kind, a counter, and one without its step
    const plain = await canvas.label.create({ scope });
    const counter = await canvas.label.create({ scope, kind: { kind: "counter", step: 5 } });
    const single = await canvas.label.create({ scope, kind: { kind: "counter" } });

    // create a label with a margin of its own
    const wide = await canvas.label.create({ scope, margin: { top: 0, side: 32 } });

    expect({
        margins: [
            (await canvas.label.get({ scope, id: plain.id })).margin,
            (await canvas.label.get({ scope, id: wide.id })).margin,
        ],
        plain: (await canvas.label.get({ scope, id: plain.id })).kind,
        counter: (await canvas.label.get({ scope, id: counter.id })).kind,
        single: (await canvas.label.get({ scope, id: single.id })).kind,
    }).toEqual({
        margins: [
            { top: 8, side: 16 },
            { top: 0, side: 32 },
        ],
        plain: { kind: "plain", weight: 400 },
        counter: { kind: "counter", step: 5 },
        single: { kind: "counter", step: 1 },
    });
});

test("refuse incomplete and unknown kinds", async () => {
    // serve alice's space
    await using objects = await TestObjectStore.open({
        packages: [canvasPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const canvas = objects.as(users.alice).client(canvasPackage);
    const { scope } = objects;

    // draw a box without its geometry, and a shape of an unknown kind
    const forms = [{ kind: "box" }, { kind: "star" }];
    const drawn = forms.map((form) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the forms are invalid on purpose
        canvas.shape.create({ scope, position: { x: 0, y: 0 }, form: form as never }),
    );
    const messages = await Promise.all(
        drawn.map((each) =>
            each.then(
                () => undefined,
                (error: unknown) => (error instanceof Error ? error.message : error),
            ),
        ),
    );

    expect(messages).toEqual([
        'invalid input: form.geo: invalid option: expected one of "rectangle"|"ellipse"',
        "invalid input: form.kind: invalid discriminator value. Expected 'box' | 'path' | 'embed' | 'group'",
    ]);
});

test("refuse a row with another kind's columns", async () => {
    // serve alice's space with a path
    await using objects = await TestObjectStore.open({
        packages: [canvasPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const canvas = objects.as(users.alice).client(canvasPackage);
    const { scope } = objects;
    const path = await canvas.shape.create({
        scope,
        position: { x: 0, y: 0 },
        form: { kind: "path", points: [], end: { kind: "free", point: { x: 1, y: 1 } } },
    });

    // give the path a box's geometry beside its own columns, past the object layer
    const mixed = objects.database.transaction(
        async (transaction) =>
            await transaction
                .update(shape.table)
                .set({ formBoxGeo: "ellipse" })
                .where(eq(shape.table.id, path.id)),
    );

    await expect(mixed).rejects.toMatchObject({
        message: "record is invalid: fails check 'shape_form_kind_check'",
    });
});

test("offer a variant's kinds as choices", () => {
    // read the kind column's values with each kind's look
    const choices = shape.leaves["formKind"]?.choices;

    expect(choices).toEqual([
        { value: "box", title: t`Box`, icon: "square" },
        { value: "path", title: t`Path`, icon: "spline" },
        { value: "embed", title: t`Embed` },
        { value: "group", title: t`Group`, icon: "group" },
    ]);
});

test("take structs and variants as inputs of their members", () => {
    // describe the position and the form as clients read them, and read them back
    const position = shape.fields.position.actionInput("position");
    const form = shape.fields.form.actionInput("form");
    const back = [position, form].map((input) => ActionInput.from(input.describe()));

    // take members of their kinds, the kind's own members, and the required ones
    expect({
        described: back.map((input) => input.describe()),
        position: [{ x: 1, y: 2 }, { x: 1 }, { x: "1", y: 2 }].map((each) =>
            position.accepts(each),
        ),
        form: [
            { kind: "box", geo: "ellipse" },
            { kind: "box" },
            { kind: "group" },
            { kind: "line" },
            { kind: "embed", object: note.policy.reference("space-1", "note-1") },
        ].map((each) => form.accepts(each)),
    }).toEqual({
        described: [position.describe(), form.describe()],
        position: [true, false, false],
        form: [true, false, true, false, true],
    });
});

test("refer to the types within structs and variants", () => {
    // reach the note through the bound end of a path and through an embed
    expect({
        dependencies: shape.dependencies.map((type) => type.name),
        references: shape.references().map(({ name, target }) => [name, target.name]),
    }).toEqual({
        dependencies: ["note", "note"],
        references: [["formPathEndBoundNote", "note"]],
    });
});

test("list a variant's columns", () => {
    // store each member in its own column, nested ones under their path
    expect(Object.keys(shape.fields.form.expand("form"))).toEqual([
        "formKind",
        "formBoxGeo",
        "formPathPoints",
        "formPathEndKind",
        "formPathEndFreePointX",
        "formPathEndFreePointY",
        "formPathEndBoundNoteScope",
        "formPathEndBoundNoteId",
        "formPathEndBoundAnchorX",
        "formPathEndBoundAnchorY",
        "formEmbedObjectPackageId",
        "formEmbedObjectType",
        "formEmbedObjectScope",
        "formEmbedObjectId",
    ]);
});

test("refuse members without a JSON column or a camelCase key", () => {
    // declare members without a column, of bytes or exact integers, or with keys outside camelCase
    const refused = [
        () => field.struct({ body: field.text() }),
        () => field.variant({ image: { title: t`Image`, members: { bytes: field.binary() } } }),
        () => field.struct({ count: field.bigint() }),
        () => field.struct({ note: field.string().optional() }),
        () => field.variant({}),
        () => field.variant({ box: { title: t`Box`, members: { kind: field.string() } } }),
        () => field.variant({ "bound-note": { title: t`Bound`, members: {} } }),
        () => field.struct({ Width: field.number() }),
    ].map((declare) => {
        try {
            declare();

            return undefined;
        } catch (error) {
            return error instanceof Error ? error.message : error;
        }
    });

    expect(refused).toEqual([
        "member 'body' is invalid: a text has no column",
        "member 'bytes' is invalid: a binary is stored apart from its JSON form",
        "member 'count' is invalid: a bigint is stored apart from its JSON form",
        "a struct needs a required member",
        "a variant needs a kind",
        "member 'kind' is invalid: a variant stores its kind there",
        "kind 'bound-note' is invalid: must be a camelCase identifier",
        "member 'Width' is invalid: must be a camelCase identifier",
    ]);
});

test("merge struct and variant patches on update", async () => {
    // draw a box at a place and size
    await using objects = await TestObjectStore.open({
        packages: [canvasPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const canvas = objects.as(users.alice).client(canvasPackage);
    const { scope } = objects;
    const box = await canvas.shape.create({
        scope,
        position: { x: 10, y: 20 },
        form: { kind: "box", geo: "rectangle" },
        size: { width: 100, height: 50 },
    });
    const line = await canvas.shape.create({
        scope,
        position: { x: 0, y: 0 },
        form: { kind: "path", points: [1, 2], end: { kind: "free", point: { x: 5, y: 5 } } },
    });

    // patch one member of each field
    await canvas.shape.update({ scope, id: box.id, position: { y: 30 } });
    await canvas.shape.update({ scope, id: box.id, size: { height: 60 } });
    await canvas.shape.update({ scope, id: line.id, form: { points: [3, 4] } });
    const patched = await canvas.shape.get({ scope, id: box.id });
    const redrawn = await canvas.shape.get({ scope, id: line.id });

    // clear its optional size
    await canvas.shape.update({ scope, id: box.id, size: null });
    const cleared = await canvas.shape.get({ scope, id: box.id });

    // expect the other members unchanged
    expect({
        patched: { position: patched.position, size: patched.size },
        redrawn: redrawn.form,
        cleared: cleared.size,
    }).toEqual({
        patched: { position: { x: 10, y: 30 }, size: { width: 100, height: 60 } },
        redrawn: { kind: "path", points: [3, 4], end: { kind: "free", point: { x: 5, y: 5 } } },
        cleared: null,
    });
});

test("check a variant patch in its setter", async () => {
    // patch the form by one member, then by an unknown member
    const call = present(shape.setter("form").call, "the setter's call");
    const place = new Place().with(selected(shape), () => [
        shape.policy.reference("device-1", "shape-1"),
    ]);
    const runner = {
        context: {
            subject: principal.user.reference(Scope.universe.id, users.alice),
            scope: "device-1",
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        },
        typeOf: () => shape,
        read: async () => [{ id: "shape-1" }],
    };
    const patched = await call.calls(call.resolve([place], { form: { points: [3, 4] } }), runner);
    const refused = await call.calls(call.resolve([place], { form: { radius: 1 } }), runner).then(
        () => "taken",
        (error: unknown) => String(error),
    );

    expect({ patched, refused }).toEqual({
        patched: [{ scope: "device-1", input: { id: "shape-1", form: { points: [3, 4] } } }],
        refused: `FamilyError: invalid input: form: it takes an object whose "kind" is one of "box", "path", "embed", "group", not an object with "radius"`,
    });
});

test("take a nested variant's patch of another kind", () => {
    // patch an arrow whose start switches from bound to free, its end bound as writes give it
    const end = field.variant({
        free: { title: t`Free`, members: { x: field.number() } },
        bound: { title: t`Bound`, members: { target: field.reference(shape).local() } },
    });
    const form = field.variant({
        arrow: { title: t`Arrow`, members: { start: end, end } },
        dot: { title: t`Dot`, members: { radius: field.number() } },
    });
    const parsed = present(form.patch, "the form's patch").safeParse({
        kind: "arrow",
        start: { kind: "free", x: 1 },
        end: {
            kind: "bound",
            target: { scope: "device-1", id: "shape-01996ab0-0000-7000-8000-000000000001" },
        },
    });

    expect(parsed.success ? "taken" : parsed.error.issues).toEqual("taken");
});

test("diff a variant by its members, and another kind whole", () => {
    // draw a path that ends free, one that ends on a note, and a box
    const { form } = shape.fields;
    const free = { kind: "path", points: [1, 2], end: { kind: "free", point: { x: 5, y: 5 } } };
    const moved = { ...free, end: { kind: "free", point: { x: 5, y: 9 } } };
    const bound = { ...free, end: { kind: "bound", note: "note-1", anchor: { x: 0, y: 1 } } };
    const box = { kind: "box", geo: "ellipse" };
    const changes = [moved, bound, box].map((after) => ({ after, patch: form.diff(free, after) }));

    // patch the moved point alone, and rebuild each form from its patch
    expect({
        patches: changes.map(({ patch }) => patch),
        rebuilt: changes.map(({ patch }) => form.merge(free, patch)),
    }).toEqual({
        patches: [{ end: { point: { y: 9 } } }, { end: bound.end }, box],
        rebuilt: [moved, bound, box],
    });
});
