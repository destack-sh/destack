import { principal } from "@destack/access";
import { eq } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { ObjectTypeReference, Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ActionInput, defineObject, definePackage, field, shareable } from "../index.ts";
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
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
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
        title: t`${plural(argument("count"), { one: "Shape", other: "Shapes" })}`,
        scope: [principal.space],
        fields: {
            position: point,
            form: field.variant({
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
            }),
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

/** Shapes beside the platform's own types. */
const canvasPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), note, shape],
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
    const back = [position, form].map((input) => ActionInput.from(input.describe(), typeOf));

    // take members of their kinds, the kind's own members, and the required ones
    expect({
        described: back.map((input) => input.describe()),
        position: [{ x: 1, y: 2 }, { x: 1 }, { x: "1", y: 2 }].map((each) => position.takes(each)),
        form: [
            { kind: "box", geo: "ellipse" },
            { kind: "box" },
            { kind: "group" },
            { kind: "line" },
            { kind: "embed", object: note.policy.reference("space-1", "note-1") },
        ].map((each) => form.takes(each)),
    }).toEqual({
        described: [position.describe(), form.describe()],
        position: [true, false, false],
        form: [true, false, true, false, true],
    });
});

test("refer to the types within structs and variants", () => {
    // reach the note through the bound end of a path and through an embed
    expect({
        referenced: shape.referenced.map((type) => type.name),
        references: shape.references().map(({ name, target }) => [name, target.name]),
    }).toEqual({
        referenced: ["note", "note"],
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

/** Find a shape's or a note's type by its reference. */
function typeOf(reference: ObjectTypeReference) {
    const key = ObjectTypeReference.key(reference);

    return present(
        [note, shape].find((each) => ObjectTypeReference.key(each.typeReference) === key),
        "a type",
    );
}
