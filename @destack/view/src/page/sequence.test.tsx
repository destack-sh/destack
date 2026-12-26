import { Keyboard, type KeyPress } from "@destack/locale";
import { PackageId } from "@destack/package";
import { expect, test } from "@destack/test";
import { flush } from "solid-js";
import type { Keybinding } from "@destack/object";
import { ShortcutSequence } from "./sequence.ts";

/** The package declaring the bound actions. */
const TASKS = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");

/** A keyboard whose `mod` is Command. */
const COMMAND = new Keyboard({ isCommand: true });

/** The shortcuts of a page: one that goes on to two, and one alone. */
const BINDINGS: readonly Keybinding[] = [
    bind("g m", "mine"),
    bind("g i", "inbox"),
    bind("m", "mark"),
    bind("mod+k mod+s", "keys"),
];

/** Bind a shortcut to an action of a name. */
function bind(key: string, name: string): Keybinding {
    return { action: { packageId: TASKS, name }, key: [key], mac: [key], input: {}, focus: "page" };
}

/** Name the action a press runs, if any. */
function ran(pressed: { readonly bindings: readonly Keybinding[]; readonly isTaken: boolean }) {
    return { action: pressed.bindings[0]?.action.name, isTaken: pressed.isTaken };
}

/** Press a key at a time, with the command key held where asked. */
function press(key: string, timeStamp = 0, metaKey = false): KeyPress & { timeStamp: number } {
    const modifiers = { altKey: false, ctrlKey: false, shiftKey: false, metaKey };

    return { key, code: `Key${key.toUpperCase()}`, timeStamp, ...modifiers };
}

test("run a shortcut by strokes", () => {
    const sequence = new ShortcutSequence();
    const first = ran(sequence.press(press("g"), BINDINGS, COMMAND));
    flush();
    const typed = sequence.typed();
    const next = sequence.next();
    const second = ran(sequence.press(press("m", 100), BINDINGS, COMMAND));
    flush();

    expect({
        first,
        typed,
        next: next.map(({ action }) => action.name),
        second,
        left: [sequence.typed(), sequence.next()],
        alone: ran(sequence.press(press("m", 200), BINDINGS, COMMAND)),
    }).toEqual({
        first: { action: undefined, isTaken: true },
        typed: "g",
        next: ["mine", "inbox"],
        second: { action: "mine", isTaken: true },
        left: [undefined, []],
        alone: { action: "mark", isTaken: true },
    });
});

test("hold modifiers between strokes", () => {
    const sequence = new ShortcutSequence();
    const pressed = [
        ran(sequence.press(press("k", 0, true), BINDINGS, COMMAND)),
        ran(sequence.press(press("Meta", 10, true), BINDINGS, COMMAND)),
        ran(sequence.press(press("x", 20), BINDINGS, COMMAND)),
        ran(sequence.press(press("s", 30, true), BINDINGS, COMMAND)),
    ];

    expect([pressed, sequence.isTyping()]).toEqual([
        [
            { action: undefined, isTaken: true },
            { action: undefined, isTaken: false },
            { action: undefined, isTaken: false },
            { action: "keys", isTaken: true },
        ],
        false,
    ]);
});

test("forget late strokes", () => {
    const sequence = new ShortcutSequence();
    ran(sequence.press(press("g"), BINDINGS, COMMAND));

    expect(ran(sequence.press(press("m", 2501), BINDINGS, COMMAND))).toEqual({
        action: "mark",
        isTaken: true,
    });
});

test("prefer longer shortcuts", () => {
    const sequence = new ShortcutSequence();
    const bindings = [...BINDINGS, bind("g", "go")];

    expect([
        ran(sequence.press(press("g"), bindings, COMMAND)),
        ran(sequence.press(press("i", 10), bindings, COMMAND)),
    ]).toEqual([
        { action: undefined, isTaken: true },
        { action: "inbox", isTaken: true },
    ]);
});

test("complete each shortcut on one key", () => {
    const sequence = new ShortcutSequence();
    const bindings = [bind("u", "read"), bind("u", "unread")];
    const pressed = sequence.press(press("u"), bindings, COMMAND);

    expect(pressed).toEqual({ bindings, isTaken: true });
});
