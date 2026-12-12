import { expect, expectTypeOf, test } from "@destack/test";
import { Keyboard } from "./keyboard.ts";
import type { KeyPress } from "./press.ts";
import { Shortcut, type ShortcutText } from "./shortcut.ts";

/** A keyboard whose `mod` is Command. */
const command = new Keyboard({ isCommand: true });

/** A keyboard whose `mod` is Control. */
const control = new Keyboard({ isCommand: false });

/** Press a key with some modifiers held. */
function press(
    key: string,
    modifiers: Partial<Record<"altKey" | "ctrlKey" | "metaKey" | "shiftKey", boolean>>,
    code = `Key${key.toUpperCase()}`,
): KeyPress {
    return {
        key,
        code,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        ...modifiers,
    };
}

test("match shortcuts by platform", () => {
    expect([
        command.matches("mod+k", press("k", { metaKey: true })),
        command.matches("mod+k", press("k", { ctrlKey: true })),
        control.matches("mod+k", press("k", { ctrlKey: true })),
        command.matches("alt+space", press(" ", { altKey: true })),
        command.matches("mod+shift+k", press("K", { metaKey: true, shiftKey: true })),
        command.matches("mod+k", press("k", { metaKey: true, shiftKey: true })),
        command.matches("alt+d", press("∂", { altKey: true }, "KeyD")),
        control.matches("alt+q", press("a", { altKey: true }, "KeyQ")),
        Shortcut.safeParse("mod+shift+k").success,
        Shortcut.safeParse("hyper+k").success,
    ]).toEqual([true, false, true, true, true, false, true, false, true, false]);
});

test("write shortcuts by platform", () => {
    expect([
        command.format("mod+k"),
        control.format("mod+k"),
        command.format("alt+shift+d"),
        control.format("alt+shift+d"),
        command.format("mod+enter"),
        control.format("up"),
    ]).toEqual(["⌘K", "Ctrl+K", "⌥⇧D", "Alt+Shift+D", "⌘↵", "↑"]);
});

test("label keys by platform", () => {
    expect([
        command.labels("mod+shift+k"),
        control.labels("mod+shift+k"),
        control.format("mod+enter"),
        command.format("alt+space"),
        control.format("alt+space"),
        Keyboard.of("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)").isCommand,
        Keyboard.of("Mozilla/5.0 (Windows NT 10.0; Win64; x64)").isCommand,
    ]).toEqual([
        ["⌘", "⇧", "K"],
        ["Ctrl", "Shift", "K"],
        "Ctrl+Enter",
        "⌥Space",
        "Alt+Space",
        true,
        false,
    ]);
});

test("match one shortcut", () => {
    const presses = {
        backspace: press("Backspace", {}, "Backspace"),
        delete: press("Delete", {}, "Delete"),
        equals: press("=", {}, "Equal"),
        plus: press("+", {}, "BracketRight"),
        shiftedPlus: press("+", { shiftKey: true }, "Equal"),
    };
    const shortcuts = ["backspace", "delete", "=", "plus"];
    const matched = Object.entries(presses).map(([name, event]) => [
        name,
        shortcuts.filter((each) => command.matches(each, event)),
    ]);

    expect(Object.fromEntries(matched)).toEqual({
        backspace: ["backspace"],
        delete: ["delete"],
        equals: ["="],
        plus: ["plus"],
        shiftedPlus: ["plus"],
    });
});

test("match symbols by the character typed on any layout", () => {
    // german keys: / is Shift+7, \\ is Option+Shift+7 on Macs, [ is AltGr+8 on Windows, ? is Shift+ß
    expect([
        command.matches("mod+/", press("/", { metaKey: true }, "Slash")),
        command.matches("mod+/", press("/", { metaKey: true, shiftKey: true }, "Digit7")),
        command.matches(
            "mod+\\",
            press("\\", { metaKey: true, altKey: true, shiftKey: true }, "Digit7"),
        ),
        control.matches("[", press("[", { ctrlKey: true, altKey: true }, "Digit8")),
        command.matches("[", press("[", { altKey: true }, "Digit5")),
        command.matches("?", press("?", { shiftKey: true }, "Minus")),
        command.matches("mod+/", press("?", { metaKey: true, shiftKey: true }, "Slash")),
        command.matches("mod+/", press("7", { metaKey: true }, "Digit7")),
    ]).toEqual([true, true, true, true, true, true, false, false]);
});

test("refuse shift and alt before a symbol", () => {
    expect([
        Shortcut.safeParse("mod+?").success,
        Shortcut.safeParse("mod+|").success,
        Shortcut.safeParse("shift+=").success,
        Shortcut.safeParse("mod+shift+\\").success,
        Shortcut.safeParse("alt+[").success,
        Shortcut.safeParse("mod+shift+k").success,
    ]).toEqual([true, true, false, false, false, true]);
    expectTypeOf<ShortcutText<"mod+?">>().toEqualTypeOf<"mod+?">();
    expectTypeOf<ShortcutText<"shift+=">>().toEqualTypeOf<never>();
    expectTypeOf<ShortcutText<"mod+alt+[">>().toEqualTypeOf<never>();
});

test("write plus as a key", () => {
    expect([
        command.format("mod+plus"),
        control.format("mod+plus"),
        control.aria("mod+plus"),
        control.aria("space"),
        Shortcut.safeParse("mod+plus").success,
        Shortcut.safeParse("mod+shift+plus").success,
        Shortcut.safeParse("shift+mod+plus").success,
    ]).toEqual(["⌘+", "Ctrl++", "Control+Plus", "Space", true, false, false]);
});

test("roundtrip stroke sequences", () => {
    expect({
        strokes: Shortcut.strokes("mod+k mod+s"),
        formats: [command.format("g m"), control.format("mod+k mod+s")],
        aria: [control.aria("mod+k"), control.aria("g m")],
        parsed: ["g m", "mod+k mod+s", "g  m", "g hyper+m", " g"].map(
            (each) => Shortcut.safeParse(each).success,
        ),
    }).toEqual({
        strokes: ["mod+k", "mod+s"],
        formats: ["G M", "Ctrl+K Ctrl+S"],
        aria: ["Control+K", undefined],
        parsed: [true, true, false, false, false],
    });
});

test("check literal strokes", () => {
    expectTypeOf<ShortcutText<"g m">>().toEqualTypeOf<"g m">();
    expectTypeOf<ShortcutText<"mod+k mod+s">>().toEqualTypeOf<"mod+k mod+s">();
    expectTypeOf<ShortcutText<"g hyper+m">>().toEqualTypeOf<never>();
    expectTypeOf<ShortcutText<"g  m">>().toEqualTypeOf<never>();
});

test("read the strokes of presses back", () => {
    // press strokes of letters, digits, named keys, arrows, space and symbols on both platforms
    const strokes = [
        "d",
        "shift+d",
        "mod+k",
        "ctrl+k",
        "alt+3",
        "enter",
        "mod+shift+up",
        "space",
        "|",
        "mod+plus",
        "escape",
    ];
    const read = [command, control].map((keyboard) =>
        strokes.map((stroke) => keyboard.stroke(keyboard.press(stroke))),
    );

    // expect each press to read back as its stroke, and a modifier alone as none
    expect({
        read,
        modifier: command.stroke(press("Shift", { shiftKey: true }, "ShiftLeft")),
    }).toEqual({
        read: [strokes, strokes.map((stroke) => (stroke === "ctrl+k" ? "mod+k" : stroke))],
        modifier: undefined,
    });
});

test("press what strokes match", () => {
    // press a letter, a digit, a named key, an arrow, space and symbols on both platforms
    const strokes = [
        "d",
        "shift+d",
        "mod+k",
        "alt+3",
        "enter",
        "mod+shift+up",
        "space",
        "|",
        "mod+plus",
    ];
    const matched = [command, control].map((keyboard) =>
        strokes.filter((stroke) => keyboard.matches(stroke, keyboard.press(stroke))),
    );

    // expect each stroke to match its own press, and the presses events report
    expect({
        matched,
        presses: ["shift+d", "mod+k", "enter", "mod+shift+up"].map((stroke) =>
            control.press(stroke),
        ),
    }).toEqual({
        matched: [strokes, strokes],
        presses: [
            {
                key: "D",
                code: "KeyD",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: true,
            },
            {
                key: "k",
                code: "KeyK",
                altKey: false,
                ctrlKey: true,
                metaKey: false,
                shiftKey: false,
            },
            {
                key: "Enter",
                code: "Enter",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
            },
            {
                key: "ArrowUp",
                code: "ArrowUp",
                altKey: false,
                ctrlKey: true,
                metaKey: false,
                shiftKey: true,
            },
        ],
    });
});
