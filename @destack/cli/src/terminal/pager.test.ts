import { through } from "@destack/access";
import { TerminalSize } from "@destack/environment";
import { space } from "@destack/account/object";
import { argument, type KeyPress, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    presentable,
    type ObjectDisplay,
    type ObjectType,
    type Layout,
    RelationGraph,
} from "@destack/object";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { Frame } from "./frame.ts";
import { Pager, type PagerAnswer, type PagerStep } from "./pager.ts";

/** Tickets moving from todo through started to done, titled, edited and deleted. */
const ticket = defineObject(
    {
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: space,
        fields: {
            /** The ticket's title. */
            title: field.string().labeled(t`title`),
            /** Where the ticket stands. */
            state: field.state({
                initial: "todo",
                final: ["done"],
                transitions: {
                    start: { from: ["todo"], to: "started", permission: "write" },
                    finish: { from: ["started"], to: "done", permission: "write" },
                },
            }),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [
            presentable({
                title: "title",
            }),
        ],
    },
    (method) => ({
        edit: method.update({ fields: ["title"] }),
        delete: method.delete(),
    }),
);

/** Shapes on a board, each at a point as a box of a geometry or a group. */
const shape = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: space,
        fields: {
            /** The shape's name. */
            title: field.string().labeled(t`title`),
            /** Where the shape sits. */
            at: field
                .struct({ x: field.number().labeled(t`x`), y: field.number().labeled(t`y`) })
                .optional()
                .labeled(t`at`),
            /** The shape's form, a box of a geometry or a group. */
            form: field
                .variant({
                    box: {
                        title: t`Box`,
                        members: { geo: field.enum(["rectangle", "ellipse"]).labeled(t`geo`) },
                    },
                    group: { title: t`Group`, members: {} },
                })
                .optional()
                .labeled(t`form`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [presentable({ title: "title" })],
    },
    (method) => ({ place: method.update({ fields: ["at", "form"] }) }),
);

/** Two tickets: one to do, one started. */
const ROWS = [
    { id: "ticket-1", title: "Write the notes", state: "todo", color: null },
    { id: "ticket-2", title: "Ship the beta", state: "started", color: null },
];

/** The moment the pager draws at. */
const NOW = Date.UTC(2026, 10, 19, 12);

/** Press a sequence of keys, a name such as Enter or a character each, returning the last step. */
function pressed(keys: readonly string[], type: ObjectType = ticket): PagerAnswer {
    // draw the tickets as a table, and press each key in order
    const frame = new Frame(
        TestCli.terminal(TerminalSize.VT100),
        {
            subject: undefined,
            scope: "space-1",
            installation: undefined,
            moment: { now: NOW, timeZone: "UTC" },
        },
        new Map(),
        new RelationGraph([ticket]),
        {},
    );
    const page = frame.page(ROWS, layoutOf({ kind: "table" }), type);
    let answered: PagerAnswer = {
        pager: Pager.start(type, []),
        step: { kind: "draw" },
    };
    for (const key of keys) {
        const event: KeyPress = {
            key,
            code: key,
            altKey: false,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
        };
        answered = answered.pager.press(event, page, type.layout, frame, TerminalSize.VT100.rows);
    }

    return answered;
}

/** Read a step as the method its action calls, its targets and its input, else its kind. */
function ran(step: PagerStep): unknown {
    return step.kind === "run"
        ? {
              method: step.action.call?.method,
              targets: step.targets.map((row) => row["id"]),
              input: step.input,
          }
        : step.kind;
}

test("transition edit and delete", () => {
    expect({
        start: ran(pressed(["s", "Enter"]).step),
        finish: ran(pressed(["ArrowDown", "s", "Enter"]).step),
        edit: ran(pressed(["e", "N", "e", "w", "Enter"]).step),
        refused: ran(pressed([":", "d", "e", "l", "Enter", "n", "o", "Enter"]).step),
        deleted: ran(pressed([":", "d", "e", "l", "Enter", "y", "e", "s", "Enter"]).step),
    }).toEqual({
        start: { method: "start", targets: ["ticket-1"], input: {} },
        finish: { method: "finish", targets: ["ticket-2"], input: {} },
        edit: { method: "edit", targets: ["ticket-1"], input: { title: "New" } },
        refused: "draw",
        deleted: { method: "delete", targets: ["ticket-1"], input: {} },
    });
});

test("act filter and switch", () => {
    expect({
        both: ran(
            pressed([" ", "ArrowDown", " ", ":", "d", "e", "l", "Enter", "y", "e", "s", "Enter"])
                .step,
        ),
        filter: pressed(["/", "s", "h", "Enter"]).pager.filter,
        layout: pressed(["v"]).step,
        quit: ran(pressed(["q"]).step),
    }).toEqual({
        both: { method: "delete", targets: ["ticket-1", "ticket-2"], input: {} },
        filter: "sh",
        layout: { kind: "layout", layout: ticket.layouts[1] },
        quit: "quit",
    });
});

/** Write a layout of a display, grouped by a field when given. */
function layoutOf(display: ObjectDisplay, groupBy?: string): Layout {
    return {
        name: display.kind,
        title: t`View`,
        display,
        ...(groupBy === undefined ? {} : { groupBy: [groupBy], hasEmptyGroups: true }),
    };
}

test("ask a struct's members and a variant's kind before its members", () => {
    // set a shape's point, then its form as an ellipse box, then as a group
    const at = ["e", "Enter", "1", "Enter", "2", "Enter"];
    const form = ["e", "ArrowDown", "Enter"];
    const box = [...form, "b", "o", "x", "Enter", "e", "l", "l", "i", "p", "s", "e", "Enter"];
    const group = [...form, "g", "r", "o", "u", "p", "Enter"];

    expect({
        at: ran(pressed(at, shape).step),
        box: ran(pressed(box, shape).step),
        group: ran(pressed(group, shape).step),
    }).toEqual({
        at: { method: "place", targets: ["ticket-1"], input: { at: { x: 1, y: 2 } } },
        box: {
            method: "place",
            targets: ["ticket-1"],
            input: { form: { kind: "box", geo: "ellipse" } },
        },
        group: { method: "place", targets: ["ticket-1"], input: { form: { kind: "group" } } },
    });
});
