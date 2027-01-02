import { argument, Localization, plural, t } from "@destack/locale";
import { schema, JsonValue, PlainTime, toJsonSchema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { defineObject, definePlaceKey, field, nested, TextList } from "../index.ts";
import { Scope } from "@destack/sync";
import { RICH_TEXT, TextType } from "../sequence/rich.ts";
import { ActionInput } from "./input.ts";
import { Color, Gradient } from "@destack/style";

test("read default values", () => {
    // declare a default on a field and on a schema, and none on another
    const inputs = [
        ActionInput.of(
            "size",
            field.enum({ sm: { title: t`Small` }, md: { title: t`Medium` } }).default("md"),
        ),
        ActionInput.of("ratio", schema.number().default(0.5)),
        ActionInput.of("count", field.integer()),
    ];
    const back = inputs.map((input) => ActionInput.from(input.describe()));

    // keep each default through a description and back
    expect([inputs, back].map((each) => each.map((input) => input.default))).toEqual([
        ["md", 0.5, undefined],
        ["md", 0.5, undefined],
    ]);
});

test("ask for shown inputs alone, hidden ones kept through a description", () => {
    // hide a required field's input from people, and show another
    const inputs = [
        ActionInput.of("points", field.json(schema.array(schema.number())).hidden()),
        ActionInput.of("width", field.number()),
    ];
    const back = inputs.map((input) => ActionInput.from(input.describe()));

    // ask for the width alone, before and after a description
    expect(
        [inputs, back].map((each) => each.map((input) => [input.isHidden, input.isAsked])),
    ).toEqual([
        [
            [true, false],
            [false, true],
        ],
        [
            [true, false],
            [false, true],
        ],
    ]);
});

test("read an enum as choices and a union as JSON", () => {
    const union = schema.union([schema.literal("system"), schema.number()]);

    expect([
        ActionInput.of("size", schema.enum(["small", "large"])).type,
        ActionInput.of("contrast", union).type,
    ]).toEqual([
        { kind: "choice", choices: [{ value: "small" }, { value: "large" }] },
        { kind: "json", schema: JsonValue.object(toJsonSchema(union)) },
    ]);
});

test("take an integer field's choices, and tell what it takes otherwise", () => {
    // read an estimate in points
    const estimate = ActionInput.of(
        "estimate",
        field.integer({ 1: { title: t`1 point` }, 2: { title: t`2 points` } }).optional(),
    );

    // take its numbers, and refuse others and their text
    expect({
        takes: [1, 2, 4, "2"].map((value) => estimate.accepts(value)),
        expected: estimate.expected(),
    }).toEqual({ takes: [true, true, false, false], expected: "one of 1, 2" });
});

test("read a JSON Schema's text and number choices", () => {
    const inputs = [
        ActionInput.ofSchema("size", { type: "string", enum: ["sm", "md"] }, "optional"),
        ActionInput.ofSchema("priority", { type: "integer", enum: [0, 1] }, "optional"),
    ];

    expect(inputs.map((input) => input.type)).toEqual([
        { kind: "choice", choices: [{ value: "sm" }, { value: "md" }], machine: undefined },
        { kind: "choice", choices: [{ value: 0 }, { value: 1 }], machine: undefined },
    ]);
});

test("read what a list's items take", () => {
    // read choices, a named time and a registered list, and read items of lists only
    const channels = ActionInput.of("channels", schema.array(schema.enum(["push", "email"])));
    const times = ActionInput.of("times", schema.array(PlainTime));
    const aliases = field.json(TextList).actionInput("aliases");
    const ratio = ActionInput.of("ratio", schema.number());
    const inputs = [channels, times, aliases, ratio];

    expect(inputs.map((input) => ActionInput.item(input.type))).toEqual([
        { kind: "choice", choices: [{ value: "push" }, { value: "email" }], machine: undefined },
        {
            kind: "json",
            schema: {
                $ref: "#/$defs/schema.plainTime",
                $defs: JsonValue.object(toJsonSchema(schema.array(PlainTime)))["$defs"],
            },
        },
        { kind: "text", form: "plain" },
        undefined,
    ]);
});

test("read an unnamed object as a struct and a tagged union as a variant", () => {
    // declare an anchor, an end told apart by its type, an untagged union, and a named gradient
    const anchor = schema.object({ x: schema.number(), y: schema.number().exactOptional() });
    const end = schema.discriminatedUnion("type", [
        schema.object({ type: schema.literal("free"), point: anchor }),
        schema.object({ type: schema.literal("none") }),
    ]);
    const schemas = [
        anchor,
        end,
        schema.union([schema.string(), schema.number()]),
        Gradient.schema,
    ];

    // read members by presence and kind, nested objects as JSON to read in turn
    expect(
        schemas.map((each) => outline(ActionInput.structure(ActionInput.of("value", each).type))),
    ).toEqual([
        {
            kind: "struct",
            members: [
                ["x", "required", "number"],
                ["y", "optional", "number"],
            ],
        },
        {
            kind: "variant",
            tag: "type",
            kinds: [
                ["free", [["point", "required", "json"]]],
                ["none", []],
            ],
        },
        undefined,
        undefined,
    ]);
});

test("tell the members and kinds a struct and a variant take", () => {
    // read an anchor as a struct and an end as a variant tagged by its type
    const anchor = schema.object({ x: schema.number(), y: schema.number().exactOptional() });
    const end = schema.discriminatedUnion("type", [
        schema.object({ type: schema.literal("free"), point: anchor }),
        schema.object({ type: schema.literal("none") }),
    ]);
    const expected = [anchor, end].map((each) => {
        const input = ActionInput.of("value", each);
        const type = ActionInput.structure(input.type) ?? input.type;

        const { name, label, presence } = input;

        return new ActionInput({ name, label, presence, type }).expected();
    });

    expect(expected).toEqual([
        'an object with "x", "y"',
        'an object whose "type" is one of "free", "none"',
    ]);
});

/** Colors in order, at least two of them. */
const PAIR = schema.array(Color.schema).min(2);

/** A gradient from blue to gold. */
const BLUE_TO_GOLD = {
    shape: { kind: "linear", angle: 90 },
    stops: [
        { color: "#241d9a", position: 0 },
        { color: "#ffc53d", position: 1 },
    ],
    space: "oklab",
    hue: "shorter",
};

test("roundtrip JSON fields", () => {
    const inputs = {
        accent: field.json(Color.schema),
        pair: field.json(PAIR),
        ramp: field.json(Gradient.schema),
    };

    // each input carries its schema, its name for a color or a gradient, and reads the same back
    expect(
        Object.entries(inputs).map(([name, each]) => {
            const input = ActionInput.of(name, each);
            const back = ActionInput.from(input.describe());

            return [name, input.type, back.type];
        }),
    ).toEqual([
        ["accent", described(Color.schema), described(Color.schema)],
        ["pair", described(PAIR), described(PAIR)],
        ["ramp", described(Gradient.schema), described(Gradient.schema)],
    ]);
});

test("validate JSON input", () => {
    const accent = ActionInput.of("accent", field.json(Color.schema));
    const pair = ActionInput.of("pair", field.json(PAIR));
    const ramp = ActionInput.of("ramp", field.json(Gradient.schema)).describe();
    const back = ActionInput.from(ramp);

    expect({
        accent: ["#f76b15", "orange", 3].map((value) => accent.accepts(value)),
        pair: [["#fff", "#000"], ["#fff"]].map((value) => pair.accepts(value)),
        ramp: [BLUE_TO_GOLD, { ...BLUE_TO_GOLD, stops: [] }].map((value) => back.accepts(value)),
    }).toEqual({
        accent: [true, false, false],
        pair: [true, false],
        ramp: [true, false],
    });
});

/** Describe what a JSON input of a schema takes. */
function described(definition: schema.Schema): {
    readonly kind: "json";
    readonly schema: JsonValue;
} {
    return { kind: "json", schema: JsonValue.object(toJsonSchema(definition)) };
}

/** Outline a struct's or a variant's members by name, presence and kind. */
function outline(type: ReturnType<typeof ActionInput.structure>) {
    return type === undefined
        ? undefined
        : type.kind === "struct"
          ? { kind: type.kind, members: type.members.map(member) }
          : {
                kind: type.kind,
                tag: type.tag,
                kinds: type.kinds.map((each) => [each.value, each.members.map(member)]),
            };
}

/** Outline a member by its name, presence and kind. */
function member(input: ActionInput) {
    return [input.name, input.presence, input.type.kind];
}

test("take rich text as spans", () => {
    const body = field.text(RICH_TEXT).actionInput("body");

    expect([[{ text: "Late" }], [], "Late", 3].map((value) => body.accepts(value))).toEqual([
        true,
        true,
        false,
        false,
    ]);
});

test("keep the marks and nodes of a text through a description", () => {
    // declare a text of any kind, one of bold paragraphs, and a line
    const { bold, paragraph } = TextType;
    const inputs = [RICH_TEXT, [bold, paragraph], []].map((types) =>
        ActionInput.of("body", field.text(types)),
    );
    const back = inputs.map((input) => ActionInput.from(input.describe()));

    expect(back.map((input) => input.type)).toEqual(inputs.map((input) => input.type));
});

test("take null where an input clears a value", () => {
    // nest outlines optionally, and steps always
    const title = t`${plural(argument("count"), { one: "item", other: "items" })}`;
    const outlines = defineObject({
        name: "outline",
        plural: "outlines",
        title,
        scope: Scope.universe.id,
        fields: {},
        traits: [
            nested({ in: "self", optional: true, delete: "cascade", add: "write", move: "write" }),
        ],
    });
    const step = defineObject({
        name: "step",
        plural: "steps",
        title,
        scope: Scope.universe.id,
        fields: {},
        traits: [nested({ in: "self", delete: "cascade", add: "write", move: "write" })],
    });
    const parents = [outlines, step].map((type) =>
        type.action("move").inputs.find((each) => each.name === "parent"),
    );

    // read optional fields and nullable schemas as nullable
    const inputs = [
        ...parents,
        ActionInput.of("due", field.date().optional()),
        ActionInput.of("due", field.date()),
        ActionInput.ofSchema("note", { anyOf: [{ type: "string" }, { type: "null" }] }, "optional"),
        ActionInput.ofSchema("count", { type: ["integer", "null"] }, "optional"),
        ActionInput.ofSchema("count", { type: "integer" }, "optional"),
        ActionInput.of("path", schema.string().nullable()),
        ActionInput.of(
            "path",
            definePlaceKey({ name: "path", schema: schema.string().nullable() }),
        ),
    ];
    const back = inputs.map((input) => input && ActionInput.from(input.describe()));

    // take null only where nullable, also after a description
    expect(
        [inputs, back].map((each) =>
            each.map((input) => [input?.type.kind, input?.isNullable, input?.accepts(null)]),
        ),
    ).toEqual(
        Array.from({ length: 2 }, () => [
            ["object", true, true],
            ["object", false, false],
            ["date", true, true],
            ["date", false, false],
            ["text", true, true],
            ["number", true, true],
            ["number", false, false],
            ["text", true, true],
            ["text", true, true],
        ]),
    );
});

test("ask for a nullable value until null is given", () => {
    // take null where the input is nullable
    const path = ActionInput.of("path", schema.string().nullable());
    const size = ActionInput.of("size", schema.string().default("md"));
    const filled = [undefined, null, "a"].map((value) => [path.filled(value), size.filled(value)]);
    expect(filled).toEqual([
        [undefined, "md"],
        [null, "md"],
        ["a", "a"],
    ]);
});

test("read the choice of no value", () => {
    // take the input's own title, else None, and nothing where the input requires a value
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const due = field.date().optional();
    const inputs = [
        ActionInput.of("due", due.labeledNone(t`No due date`)),
        ActionInput.of("due", due),
        ActionInput.of("due", field.date()),
    ];
    const back = inputs.map((input) => ActionInput.from(input.describe()));

    expect(
        [inputs, back].map((each) =>
            each.map((input) => input.noneChoice(localization)?.title ?? null),
        ),
    ).toEqual(Array.from({ length: 2 }, () => ["No due date", "None", null]));
});
