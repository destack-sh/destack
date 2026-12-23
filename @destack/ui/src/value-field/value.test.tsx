import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    ActionInput,
    defineObject,
    field,
    Glyph,
    Icon,
    numbered,
    presentable,
    tagging,
    timed,
    type ValueType,
} from "@destack/object";
import { JsonValue, schema, toJsonSchema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ActionHost, ActionRegistry } from "@destack/view";
import { render } from "@destack/view/test";
import { ObjectFieldValue, Value } from "./value.tsx";

/** A point of two numbers. */
const POINT = field.struct({ x: field.number(), y: field.number() });

/** A shape's form: a box of a geometry and a size, or a group. */
const FORM = field.variant({
    box: {
        title: "Box",
        members: { geo: field.enum(["rectangle", "ellipse"]), size: POINT },
    },
    group: { title: "Group", members: {} },
});

test("draw each value kind", () => {
    // draw one value of each kind besides references, which draw as chips
    const choices = [{ value: 1, title: "Urgent", color: "red" as const }];
    const machine = { initial: "open", final: ["done"], transitions: {} };
    const texts = ActionInput.ofSchema(
        "tags",
        JsonValue.of(toJsonSchema(schema.array(schema.string()))),
        "optional",
    ).type;
    const values: readonly { type: ValueType; value: JsonValue | undefined }[] = [
        { type: { kind: "text", form: "plain" }, value: undefined },
        { type: { kind: "text", form: "plain" }, value: "Ship it" },
        { type: { kind: "number" }, value: 1200.5 },
        { type: { kind: "boolean" }, value: false },
        { type: { kind: "choice", choices, machine: undefined }, value: 1 },
        {
            type: { kind: "choice", choices: [{ value: "done", title: "Done" }], machine },
            value: "done",
        },
        { type: texts, value: ["SLA", "uptime"] },
        { type: { kind: "json", schema: {} }, value: { count: 1 } },
        { type: POINT.valueType, value: { x: 0, y: 2.5 } },
        { type: FORM.valueType, value: { kind: "box", geo: "ellipse", size: { x: 4, y: 3 } } },
        { type: FORM.valueType, value: { kind: "group" } },
    ];
    const drawn = values.map(
        ({ type, value }) =>
            render(() => <Value type={type} value={value} />).container.textContent,
    );

    expect(drawn).toEqual([
        "–",
        "Ship it",
        "1,200.5",
        "–",
        "Urgent",
        "Done",
        "SLAuptime",
        "count: 1",
        "x: 0, y: 2.5",
        "Box · geo: ellipse, size: (x: 4, y: 3)",
        "Group",
    ]);
});

test("draw an icon as its glyph", () => {
    // draw a glyph and an icon's glyph as an image named by the icon, never as JSON
    const types = [field.json(Glyph).valueType, field.json(Icon).valueType];
    const drawn = types.map((type) => {
        const { container } = render(() => <Value type={type} value={{ icon: "brain-off" }} />);

        return [
            container.textContent,
            container.querySelector('[role="img"]')?.getAttribute("aria-label"),
        ];
    });

    expect(drawn).toEqual([
        ["", "brain-off"],
        ["", "brain-off"],
    ]);
});

/** Notes, which their writers tag. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
    },
    (method) => ({ create: method.create() }),
);

test("draw an object's tags", () => {
    // draw two tags beside one the person cannot read, in whole rows, then an object without tags
    const scope = "space-01996ab0-0000-7000-8000-000000000009";
    const tags = [
        { id: "tag-01996ab0-0000-7000-8000-000000000001", scope, name: "Policy", color: "blue" },
        { id: "tag-01996ab0-0000-7000-8000-000000000002", scope, name: "Draft", color: null },
        null,
    ];
    const rows = [tags.map((tag, index) => ({ id: `tagging-${String(index)}`, scope, tag })), []];
    const drawn = rows.map((taggings) => {
        const { container } = render(() => (
            <ObjectFieldValue object={note} row={{ taggings }} name="taggings" properties={{}} />
        ));

        return [
            container.textContent,
            container.querySelectorAll('[data-slot="object-tag"]').length,
        ];
    });

    expect(drawn).toEqual([
        ["PolicyDraft", 2],
        ["–", 0],
    ]);
});

/** A bill, whose number reads after a prefix. */
const bill = defineObject(
    {
        name: "bill",
        plural: "bills",
        title: t`${plural(argument("count"), { one: "bill", other: "bills" })}`,
        scope: [principal.space],
        fields: {},
        traits: [numbered({ prefix: "#" })],
    },
    (method) => ({ create: method.create() }),
);

test("draw a number as the identifier people use", () => {
    // draw a numbered bill, then one waiting for its number
    const drawn = [{ number: 1042 }, { number: null }].map(
        (row) =>
            render(() => <ObjectFieldValue object={bill} row={row} name="number" properties={{}} />)
                .container.textContent,
    );

    expect(drawn).toEqual(["#1042", "–"]);
});

/** A disk, whose use warns and then tells of a problem. */
const disk = defineObject(
    {
        name: "disk",
        plural: "disks",
        title: t`${plural(argument("count"), { one: "disk", other: "disks" })}`,
        scope: [principal.space],
        fields: { used: field.integer().labeled(t`used`) },
        traits: [
            presentable({
                properties: [
                    {
                        field: "used",
                        tone: { danger: { used: { gte: 95 } }, warning: { used: { gte: 80 } } },
                    },
                ],
            }),
        ],
    },
    (method) => ({ create: method.create() }),
);

test("draw a value in the tone its object meets", () => {
    // attach a person, whom the conditions read
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: Scope.universe.id,
            person: principal.user.reference(
                Scope.universe.id,
                "user-01996ab0-0000-7000-8000-000000000001",
            ),
            installation: "installation-1",
        },
        attaching.signal,
    );

    // draw an ordinary use, then one that warns and one that tells of a problem
    const drawn = [50, 80, 95].map((used) => {
        const { container } = render(
            () => <ObjectFieldValue object={disk} row={{ used }} name="used" properties={{}} />,
            { actions },
        );

        return [
            container.textContent,
            container.querySelector("[data-tone]")?.getAttribute("data-tone"),
        ];
    });

    expect(drawn).toEqual([
        ["50", undefined],
        ["80", "warning"],
        ["95", "danger"],
    ]);
});

/** Visits over whole days. */
const visit = defineObject({
    name: "visit",
    plural: "visits",
    title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
    scope: [principal.space],
    fields: {
        when: field.variant({
            days: { title: "All day", members: { startsOn: field.date(), endsOn: field.date() } },
        }),
    },
    traits: [timed({ in: "when", kinds: { days: { start: "startsOn", end: "endsOn" } } })],
});

test("draw a period as its time", () => {
    const when = { kind: "days", startsOn: "2026-12-23", endsOn: "2026-12-23" };
    const { container } = render(() => (
        <ObjectFieldValue object={visit} row={{ when }} name="when" properties={{}} />
    ));

    expect(container.textContent).toEqual("Wed, Dec 23");
});
