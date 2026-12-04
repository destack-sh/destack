import { expect, expectTypeOf, test } from "@destack/test";
import { type KeyPress, Shortcut, type ShortcutText } from "./shortcut.ts";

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
        Shortcut.matches("mod+k", press("k", { metaKey: true }), true),
        Shortcut.matches("mod+k", press("k", { ctrlKey: true }), true),
        Shortcut.matches("mod+k", press("k", { ctrlKey: true }), false),
        Shortcut.matches("alt+space", press(" ", { altKey: true }), true),
        Shortcut.matches("mod+shift+k", press("K", { metaKey: true, shiftKey: true }), true),
        Shortcut.matches("mod+k", press("k", { metaKey: true, shiftKey: true }), true),
        Shortcut.matches("alt+d", press("∂", { altKey: true }, "KeyD"), true),
        Shortcut.matches("alt+q", press("a", { altKey: true }, "KeyQ"), false),
        Shortcut.safeParse("mod+shift+k").success,
        Shortcut.safeParse("hyper+k").success,
    ]).toEqual([true, false, true, true, true, false, true, false, true, false]);
});

test("write shortcuts by platform", () => {
    expect([
        Shortcut.format("mod+k", true),
        Shortcut.format("mod+k", false),
        Shortcut.format("alt+shift+d", true),
        Shortcut.format("alt+shift+d", false),
        Shortcut.format("mod+enter", true),
        Shortcut.format("up", false),
    ]).toEqual(["⌘K", "Ctrl+K", "⌥⇧D", "Alt+Shift+D", "⌘↵", "↑"]);
});

test("label keys by platform", () => {
    expect([
        Shortcut.labels("mod+shift+k", true),
        Shortcut.labels("mod+shift+k", false),
        Shortcut.format("mod+enter", false),
        Shortcut.format("alt+space", true),
        Shortcut.format("alt+space", false),
        Shortcut.isCommand("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)"),
        Shortcut.isCommand("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"),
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
        shortcuts.filter((each) => Shortcut.matches(each, event, true)),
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
        Shortcut.matches("mod+/", press("/", { metaKey: true }, "Slash"), true),
        Shortcut.matches("mod+/", press("/", { metaKey: true, shiftKey: true }, "Digit7"), true),
        Shortcut.matches(
            "mod+\\",
            press("\\", { metaKey: true, altKey: true, shiftKey: true }, "Digit7"),
            true,
        ),
        Shortcut.matches("[", press("[", { ctrlKey: true, altKey: true }, "Digit8"), false),
        Shortcut.matches("[", press("[", { altKey: true }, "Digit5"), true),
        Shortcut.matches("?", press("?", { shiftKey: true }, "Minus"), true),
        Shortcut.matches("mod+/", press("?", { metaKey: true, shiftKey: true }, "Slash"), true),
        Shortcut.matches("mod+/", press("7", { metaKey: true }, "Digit7"), true),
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
        Shortcut.format("mod+plus", true),
        Shortcut.format("mod+plus", false),
        Shortcut.aria("mod+plus", false),
        Shortcut.aria("space", false),
        Shortcut.safeParse("mod+plus").success,
        Shortcut.safeParse("mod+shift+plus").success,
        Shortcut.safeParse("shift+mod+plus").success,
    ]).toEqual(["⌘+", "Ctrl++", "Control+Plus", "Space", true, false, false]);
});

test("roundtrip stroke sequences", () => {
    expect({
        strokes: Shortcut.strokes("mod+k mod+s"),
        formats: [Shortcut.format("g m", true), Shortcut.format("mod+k mod+s", false)],
        aria: [Shortcut.aria("mod+k", false), Shortcut.aria("g m", false)],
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
    const matched = [true, false].map((isCommand) =>
        strokes.filter((stroke) =>
            Shortcut.matches(stroke, Shortcut.press(stroke, isCommand), isCommand),
        ),
    );

    // expect each stroke to match its own press, and the presses events report
    expect({
        matched,
        presses: ["shift+d", "mod+k", "enter", "mod+shift+up"].map((stroke) =>
            Shortcut.press(stroke, false),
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
