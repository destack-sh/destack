import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { expect, test } from "@destack/test";
import { Cover, field, Glyph, RICH_TEXT } from "@destack/object";
import { schema } from "@destack/schema";
import { Mention } from "@destack/object/markdown";
import { ObjectReference, Subject } from "@destack/sync";
import { TestCli } from "../test/cli.ts";
import { Cell } from "./cell.ts";

/** A referenced task. */
const TASK = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-00000000000c",
    type: "task",
    scope: "space-home",
    id: "task-01996ab0-0000-7000-8000-000000000001",
});

/** A shape's form: a box of a geometry at a point, or a group. */
const FORM = field.variant({
    box: {
        title: "Box",
        members: {
            geo: field.enum({
                rectangle: { title: "Rectangle" },
                ellipse: { title: "Ellipse" },
            }),
            at: field.struct({ x: field.number(), y: field.number() }),
        },
    },
    group: { title: "Group", members: {} },
});

/** Draw on an unpainted surface, a terminal's or a program's. */
function surfaceOf(isTerminal: boolean) {
    return {
        isTerminal,
        style: (_format: unknown, text: string) => text,
        tone: (_tone: unknown, text: string) => text,
        swatch: (_hue: unknown, text: string) => text,
        timeZone: "UTC",
        locale: "en",
        localization: Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
    };
}

/** Write a reference on an unpainted surface, a terminal's or a program's. */
function written(isTerminal: boolean): string {
    return Cell.of({ kind: "object", types: "any" }, TASK, surfaceOf(isTerminal), 0).text;
}

test("write a reference by its object's id", () => {
    // write the id for a person and for a program alike
    expect([written(true), written(false)]).toEqual([TASK.id, TASK.id]);
});

test("write a principal set by its principal's id", () => {
    // write the space whose managers approve, as an approval's approver reads
    const managers = { ...TASK, relation: "manage" };
    const text = Cell.of({ kind: "person" }, managers, surfaceOf(true), 0).text;

    expect(text).toEqual(TASK.id);
});

test("write a variant's kind before its members", () => {
    // write a box with its point, and a group by its kind alone, then a box whole for a program
    const box = { kind: "box", geo: "ellipse", at: { x: 0, y: 2.5 } };

    expect([
        Cell.of(FORM.valueType, box, surfaceOf(true), 0).text,
        Cell.of(FORM.valueType, { kind: "group" }, surfaceOf(true), 0).text,
        Cell.of(FORM.valueType, box, surfaceOf(false), 0).text,
    ]).toEqual(["Box · Geo: Ellipse, At: (X: 0, Y: 2.5)", "Group", JSON.stringify(box)]);
});

test("write a glyph and a list by their items", () => {
    // write an icon by its name, an emoji as itself, and a list of numbers item by item
    const glyph = field.json(Glyph).valueType;
    const numbers = field.json(schema.array(schema.number())).valueType;

    expect([
        Cell.of(glyph, { icon: "brain-off" }, surfaceOf(true), 0).text,
        Cell.of(glyph, { emoji: "🧠" }, surfaceOf(true), 0).text,
        Cell.of(numbers, [1200, 3.5], surfaceOf(true), 0).text,
    ]).toEqual(["brain-off", "🧠", "1,200, 3.5"]);
});

test("write rich text as the Markdown a text flag reads", () => {
    // write a heading and a paragraph with bold text and a mention on one line, for a person and a program
    const body = field.text(RICH_TEXT).valueType;
    const subject = Subject.object(TASK);
    const spans = [
        { node: { type: "heading", value: { level: 2, isToggle: false }, depth: 0 } },
        { text: "Seeds" },
        { node: { type: "paragraph", value: null, depth: 0 } },
        { text: "Ask " },
        { text: "soon", marks: { bold: true } },
        { text: " " },
        { node: { type: "mention", value: subject } },
    ];
    const markdown = `## Seeds  Ask **soon** ${Mention.markdown(subject, TASK.id)}`;

    expect([
        Cell.of(body, spans, surfaceOf(true), 0).text,
        Cell.of(body, spans, surfaceOf(false), 0).text,
    ]).toEqual([markdown, markdown]);
});

test("write a file on one line", () => {
    // write a cover on both surfaces
    const cover = field.json(Cover).optional().valueType;
    const file = {
        parts: [],
        size: 135,
        name: "cover.png",
        type: "image/png",
        image: { width: 64, height: 32 },
        signature: "",
    };
    const line = "cover.png · image/png · 64×32 · 135 bytes";

    expect([
        Cell.of(cover, { file, focus: 0.5 }, surfaceOf(true), 0).text,
        Cell.of(cover, { file, focus: 0.5 }, surfaceOf(false), 0).text,
        Cell.of(cover, undefined, surfaceOf(true), 0).text,
        Cell.of(cover, undefined, surfaceOf(false), 0).text,
    ]).toEqual([line, line, "", "-"]);
});

test("write links to objects by their labels", () => {
    // read a title with a link for a person at a terminal
    const title = `${Mention.link(TASK, "Launch plan")} is due`;
    const type = field.string().valueType;

    expect(Cell.of(type, title, surfaceOf(true), 0).text).toBe("Launch plan is due");
});

test("write a moment by its day and minute", () => {
    // write a near day as a word, and another year with its number
    const terminal = TestCli.terminal();
    const now = Date.UTC(2026, 11, 29, 15);
    const moments = [
        Date.UTC(2026, 11, 29, 14, 5),
        Date.UTC(2026, 11, 28, 18),
        Date.UTC(2026, 11, 20, 9),
        Date.UTC(2025, 2, 1, 23, 59),
    ];
    expect(moments.map((each) => Cell.moment(each, terminal, now))).toEqual([
        "today 14:05",
        "yesterday 18:00",
        "December 20 09:00",
        "March 1, 2025 23:59",
    ]);
});
